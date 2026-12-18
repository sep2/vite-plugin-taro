import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizePath, type PluginOption, type Rolldown, transformWithOxc } from 'vite'
import { esTarget } from '../../../utils/constant.ts'
import { isClientEnvironment } from '../../../utils/is-client-environment.ts'
import { memoize } from '../../../utils/memoize.ts'
import { createExactModuleIdFilter } from '../../../utils/modules.ts'
import { appComponentId } from '../../client/constant.ts'
import type { MiniContract } from '../mini-contract.ts'
import { miniAppCapsuleId, miniPageCapsuleId, pageComponentId, rolldownRuntimeId } from '../module/module.ts'
import { replaceExactlyOnce } from '../skeleton/skeleton-utils.ts'
import type { MiniStyleService } from '../styles/create-mini-style-service.ts'
import { createMiniViteClientPlugin } from './create-mini-vite-client-plugin.ts'
import { createMiniDevHost, type MiniDevHost } from './dev-host.ts'
import type { FactoryProject } from './factory-output.ts'
import { createMiniHmrMode } from './hmr-mode.ts'
import { hmrEndpointPath } from './hmr-protocol.ts'
import { createMiniReactRefreshTransforms } from './react-refresh.ts'

/**
 * Adds the serve-only bundled-development plugin set for a Mini Program target: the shared dev adapter, selected HMR mode, and React
 * Refresh adaptation transforms.
 *
 * The shared style pipeline already owns the resolver's ordered App/Page cascade policy, so the host does not reconstruct it
 * from unrelated Rolldown shell and bootstrap entries.
 */
export function createMiniDevelopmentPlugin(
    contract: MiniContract,
    styles: Pick<MiniStyleService, 'finalizeUpdate' | 'getStyleBytes'>,
    pages: FactoryProject['pages']
): PluginOption[] {
    // Resolve once so plugins, delivery, entry banners, and runtime bundling cannot disagree about the active mechanism.
    const hmrMode = createMiniHmrMode(contract.options.hmr, contract.runtime)

    // configureServer and closeBundle share the host for this server's lifetime.
    let host: MiniDevHost | null = null
    // Each complete render supplies the context for modules discovered during lazy compilation.
    let context: Rolldown.PluginContext
    return [
        {
            name: 'vpt:mini-dev',
            apply: 'serve',
            // The physical Mini Program DevEngine is a client build. Environment scoping gives its host exactly one
            // generate/close lifecycle instead of admitting hooks from Vite's unrelated SSR environment.
            applyToEnvironment: isClientEnvironment,

            config() {
                return {
                    // React's development-only Suspense diagnostics call this browser API without guards.
                    define: { 'performance.now': 'Date.now' },
                    build: {
                        // Vite's default cleanup removes watched directories, which can detach DevTools' native watcher.
                        // Serve mode retains those directories; production and build.watch have separate output policies.
                        emptyOutDir: false,
                        // Disable maps in resolved environment config as well as final output so Oxc and Babel skip producing
                        // intermediate maps that Rolldown would discard.
                        sourcemap: false
                    },
                    experimental: {
                        // Ask Vite to resolve its bundled-development graph and expose the private adapter instance. The Mini
                        // configureServer hook replaces only its startup method with the directly writing DevEngine.
                        bundledDev: true
                    },
                    server: {
                        // Patch source and reports share Vite's existing socket; rebuild mode does not connect to it.
                        ws: { path: hmrEndpointPath }
                    }
                }
            },

            configureServer: {
                // Install after Vite and user plugins have finished configuring the environment, but before server.listen()
                // asks bundledDev to create its hard-coded skip-write DevEngine.
                order: 'post',
                async handler(server) {
                    host = await createMiniDevHost({
                        server,
                        styles,
                        hmrMode,
                        project: { contract, pages, getModuleInfo: (id) => context.getModuleInfo(id) }
                    })
                }
            },

            generateBundle: {
                order: 'post',
                handler() {
                    context = this
                    return emitMiniPublicAssets(this)
                }
            },

            closeBundle(error) {
                // A failed generation runs closeBundle before onOutput. Keep its host alive to deliver the error and recover.
                if (!error) {
                    return host?.close()
                }
            }
        },
        hmrMode.rebuildStrategy === 'never' && {
            name: 'vpt:factory-entries',
            apply: 'serve',
            transform: {
                order: 'pre',
                filter: { id: [miniAppCapsuleId, miniPageCapsuleId].map(createExactModuleIdFilter) },
                async handler(source, capsuleId) {
                    const app = capsuleId === miniAppCapsuleId
                    const name = app ? 'AppComponent' : 'PageComponent'
                    const specifier = app ? appComponentId : pageComponentId
                    const target = await this.resolve(specifier, capsuleId)
                    if (!target) {
                        throw new Error(`Failed to resolve ${name} imported by ${capsuleId}`)
                    }
                    const id = normalizePath(path.relative(this.environment.config.root, target.id))
                    const quoted = `'${specifier.replace('\0', '\\0')}'`
                    // Only the edge is lazy. Native configuration is synchronous, after the package has registered.
                    const framework = app ? 'import "react/jsx-dev-runtime";import "/@vite/client";' : ''
                    const entry = `${framework}export const seed=()=>import(${quoted});const ${name}=__rolldown_runtime__.initModule(${JSON.stringify(id)}).default;`
                    const code = replaceExactlyOnce(source, `import ${name} from ${quoted}`, entry, name)
                    return { code: app ? code : `${code}\nimport.meta.hot.accept();`, map: null }
                }
            }
        },
        {
            name: 'vpt:mini-runtime-lowering',
            apply: 'serve',
            transform: {
                order: 'post',
                // The dev-mode transform assembles the runtime chunk (Rolldown's base runtime
                // plus our injected implement) as this module's transform output, which
                // bypasses the build's es2018 lowering. Real-device engines and native upload
                // parsers predate class fields and nullish operators, so the assembled
                // runtime is lowered here — the only module that needs it. The exact id
                // filter needs no code scan and is constructed from the same authoritative Rolldown runtime ID.
                filter: { id: createExactModuleIdFilter(rolldownRuntimeId) },
                handler(code) {
                    // The `setPublicClassFields` assumption emits plain `this.x = ...`
                    // assignments instead of external helpers, whose references the later
                    // minifier would mangle.
                    return fixRolldownRuntime(code)
                }
            }
        },
        createMiniViteClientPlugin(),
        ...hmrMode.plugins,
        ...createMiniReactRefreshTransforms()
    ]
}

/** The Mini DevEngine writes Rolldown output directly, bypassing Vite's normal build-time publicDir copy. */
async function emitMiniPublicAssets(context: {
    environment: { config: { publicDir: string; build: { copyPublicDir: boolean } } }
    emitFile: (asset: { type: 'asset'; fileName: string; source: Uint8Array }) => string
}): Promise<void> {
    const { publicDir, build } = context.environment.config
    if (!build.copyPublicDir || !publicDir || !existsSync(publicDir)) {
        return
    }

    for (const entry of await readdir(publicDir, { recursive: true, withFileTypes: true })) {
        if (!entry.isFile()) {
            continue
        }
        const file = path.join(entry.parentPath, entry.name)
        context.emitFile({
            type: 'asset',
            fileName: normalizePath(path.relative(publicDir, file)),
            source: await readFile(file)
        })
    }
}

/*
 * memoize owns a mutable one-entry-by-input cache. The assembled runtime source is byte-identical across complete generations
 * because both the Rolldown base and injected implementation are immutable for the server lifetime. Reusing its lowered result
 * avoids repeating the only large Oxc transform on every rebuild; keying by source still invalidates correctly if a future Vite
 * generation changes the runtime, unlike a module-global cached string detached from its actual input.
 */
const fixRolldownRuntime = memoize((code: string) => {
    return transformWithOxc(code, rolldownRuntimeId, {
        lang: 'js',
        target: esTarget,
        sourcemap: false,
        assumptions: { setPublicClassFields: true }
    })
})
