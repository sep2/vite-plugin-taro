import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { normalizePath, type PluginOption, transformWithOxc } from 'vite'
import { cleanOutputFiles } from '../../../utils/clean-output-files.ts'
import { esTarget } from '../../../utils/constant.ts'
import { isClientEnvironment } from '../../../utils/is-client-environment.ts'
import { memoize } from '../../../utils/memoize.ts'
import { createExactModuleIdFilter } from '../../../utils/modules.ts'
import { appComponentId } from '../../client/constant.ts'
import type { MiniContract } from '../mini-contract.ts'
import { miniAppCapsuleId, miniPageCapsuleId, pageComponentId, rolldownRuntimeId } from '../module/module.ts'
import { replaceExactlyOnce } from '../skeleton/skeleton-utils.ts'
import type { MiniStyleService } from '../styles/create-mini-style-service.ts'
import { appStyleName, globalStyleName } from '../styles/mini-style-names.ts'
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
    // Clean once per server: recovery builds may reuse unchanged files without re-emitting them.
    let initialOutputPending = true
    // Only the current compiler context can resolve module metadata discovered by lazy compilation.
    let project: FactoryProject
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
                    // The former startup cleanup removed live Page files before the replacement build. On fast restarts,
                    // DevTools could reload the App yet stop observing subsequent Page patches; do not unlink here.
                    host = await createMiniDevHost({
                        server: server,
                        contract: contract,
                        styles: styles,
                        hmrMode: hmrMode,
                        getProject: () => project
                    })
                }
            },

            generateBundle: {
                order: 'post',
                async handler(_, bundle) {
                    // The host publishes the App stylesheet once the complete project is ready.
                    if (hmrMode.rebuildStrategy === 'never') {
                        project = { contract, pages, getModuleInfo: (id) => this.getModuleInfo(id) }
                    }
                    removeDevelopmentAppStyle(bundle, appStyleName(contract.styles.ext))

                    await emitMiniPublicAssets(this)
                }
            },

            writeBundle: {
                order: 'post',
                handler(_, bundle) {
                    if (!initialOutputPending || hmrMode.rebuildStrategy === 'never') {
                        return
                    }
                    // These files are owned by DevTools or the host, not necessarily emitted in Rolldown's bundle.
                    const hostFiles = [
                        contract.output.projectConfigFilename,
                        contract.output.projectPrivateConfigFilename,
                        appStyleName(contract.styles.ext),
                        globalStyleName(contract.styles.ext),
                        ...pages.map((page) => page.styleName)
                    ]

                    // Remove obsolete files only after the new output has been written, retaining project settings and
                    // host-published files. Until then (or if startup fails), the previous output remains available.
                    const { root, build } = this.environment.config
                    cleanOutputFiles(path.resolve(root, build.outDir), [...Object.keys(bundle), ...hostFiles])
                    initialOutputPending = false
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

/**
 * Transfers development ownership of the App stylesheet from complete output to the dev host.
 *
 * The ordinary output hook emits the static production wrapper during every complete build. In development, the existing
 * physical wrapper instead contains the previous complete-build marker. If the static asset remained in this bundle, the
 * DevEngine would:
 *
 * 1. replace the versioned wrapper with static production bytes while JavaScript and HMR metadata are still being finalized;
 * 2. let the native tool observe that root-style change and reload the App against the previous patch identity, or before a
 *    rebuild-mode transaction has completed;
 * 3. let the host replace the wrapper again with the new marker, causing a second App reload.
 *
 * Deleting the in-memory bundle entry avoids both premature writes. Startup cleanup retains DevTools project configuration
 * but removes the prior physical App stylesheet; recovery builds do not clean. The host publishes the stylesheet once afterward.
 * Patch modes first reset delivery and publish matching `hmr/info.js`; rebuild mode has no patch state and writes a fresh marker
 * directly. Incremental HMR never enters this complete-output hook and changes only the imported global stylesheet; rewriting
 * the App root would reload the runtime while a JavaScript patch is awaiting acknowledgement. The serve-only plugin leaves
 * production output unchanged.
 */
export function removeDevelopmentAppStyle(bundle: Record<string, unknown>, appStyleFileName: string): void {
    delete bundle[appStyleFileName]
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
