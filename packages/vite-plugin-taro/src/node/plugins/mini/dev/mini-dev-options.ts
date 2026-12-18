import path from 'node:path'
import type { OutputOptions, Plugin, RolldownOptions } from 'rolldown'
import type { DevEngine } from 'rolldown/experimental'
import type { ViteDevServer } from 'vite'
import { memoize } from '../../../utils/memoize.ts'
import { createExactModuleIdFilter } from '../../../utils/modules.ts'
import { build, rolldownRuntimePath, viteReporterPlugin } from '../../../utils/vite-rolldown.ts'
import { relativePhysicalChunkReference } from '../module/chunk-path.ts'
import { rolldownRuntimeId, vptGlobalOutputPath } from '../module/module.ts'
import { disableBrowserPatchImport } from './disable-browser-patch-import.ts'
import type { MiniHmrMode } from './hmr-mode.ts'
import { replaceViteTransformPlugin } from './replace-vite-transform-plugin.ts'

export type BundledDev = {
    _devEngine?: DevEngine
    getRolldownOptions(): Promise<RolldownOptions>
    listen(): Promise<void>
}

// Vite exposes the bundled environment publicly but keeps its engine and options hooks internal.
function isBundledDev(value: unknown): value is BundledDev {
    return (
        typeof value === 'object' &&
        value !== null &&
        'getRolldownOptions' in value &&
        typeof value.getRolldownOptions === 'function' &&
        'listen' in value &&
        typeof value.listen === 'function'
    )
}

export function requireBundledDev(value: unknown): BundledDev {
    if (!isBundledDev(value)) {
        throw new Error('Vite did not create the Mini Program bundled-development environment.')
    }
    return value
}

/**
 * Applies physical Mini Program output and runtime conventions through Rolldown's public options hook.
 * Build completion deliberately remains outside this options adapter: DevEngine onOutput is the single lifecycle authority.
 */
export function createMiniDevOptionsPlugin({ server, hmrMode }: { server: ViteDevServer; hmrMode: MiniHmrMode }) {
    return {
        name: 'vpt:mini-dev-options',
        /*
         * Each DevEngine applies this hook to its own Vite-resolved options before binding the native graph. Keeping adaptation
         * in Rolldown's lifecycle leaves Vite's options factory intact and avoids a second engine with duplicate watchers or graphs.
         */
        async options(rolldownOptions: RolldownOptions): Promise<RolldownOptions> {
            const output = ensureSingleOutput(rolldownOptions)

            const configuredOutput = server.config.build.rolldownOptions.output
            if (Array.isArray(configuredOutput)) {
                throw new Error('Mini Program development supports one configured Rolldown output.')
            }
            const configured = configuredOutput ?? {}

            /*
             * DevEngine receives this mutable output object separately before options hooks run, and nested Vite plugins may retain it.
             * Mutating that single object preserves their references while applying the shared output configuration and native runtime format.
             * Naming is inherited unchanged; mutating configuredOutput itself would leak development-only fields into Vite config.
             */
            Object.assign(output, configured, {
                // These banners create physical CommonJS edges only after graph analysis. Patch modes initialize their App runtime;
                // DevTools additionally prepends Page delivery edges, while rebuild needs neither. Host-only metadata stays outside
                // the application chunk graph and therefore cannot affect placement or generate transport chunks of its own.
                banner: hmrMode.entryBanner,
                // Native tools discover literal dependencies after minification. Install the base before any capsule executes.
                footer: (chunk: Parameters<MiniHmrMode['entryBanner']>[0] & { moduleIds: string[] }) => {
                    if (hmrMode.rebuildStrategy === 'always' || !chunk.moduleIds.includes(rolldownRuntimeId)) {
                        return ''
                    }
                    const ref = (id: string) => JSON.stringify(relativePhysicalChunkReference(chunk.fileName, id))
                    return `require(${ref('hmr/base.js')})(require(${ref(vptGlobalOutputPath)}).vptGlobal.__rolldown_runtime__);`
                },
                // Keep ESM until the shared Mini renderChunk pipeline classifies each final chunk and converts capsules to
                // System.register data or native/amphibious entries to CommonJS. Choosing CommonJS here would erase that boundary.
                format: 'es',
                // Bundled development emits complete physical output repeatedly. Minifying bounds disk transfer and native-tool
                // compile work; source-level HMR diagnostics still come from Vite/Rolldown before this final output pass.
                minify: true,
                // Fast Refresh recognizes components returned by higher-order functions by their original names.
                keepNames: true,
                // Native tools execute physical project files and HMR applies module factories rather than browser source maps. Disabling
                // maps avoids extra output files and prevents Vite's Oxc sourcemap transform from touching generated host code.
                sourcemap: false
            })

            /*
             * experimental belongs to this transaction-local Rolldown options generation. Materialize it only when absent, then
             * replace devMode with a new object so user fields survive without mutating a possibly shared configured sub-object.
             */
            rolldownOptions.experimental ??= {}
            const existingDevMode = rolldownOptions.experimental.devMode
            rolldownOptions.experimental.devMode = {
                // Retain configured devMode fields while the Mini runtime and graph strategy below win.
                ...(typeof existingDevMode === 'object' ? existingDevMode : {}),
                // Bundle the selected adapter and pass the shared provider into its lexical globalThis wrapper at startup.
                // This needs neither the application's virtual binding nor its HMR registry. Patch adapters initialize delivery
                // and reports; rebuild omits delivery edges.
                implement: await bundleRuntimeSource(hmrMode.runtimeFile),
                // Factory roots enter the compiler only through renderPatch. Rebuild emits ordinary complete chunks.
                lazy: hmrMode.rebuildStrategy === 'never'
            }

            /*
             * The plugin list is mutable configuration consumed once by this engine generation. Replace the top-level reference with
             * an ordered composite rather than pushing into Vite's potentially shared nested array; the reporter observes final output
             * without mutating Vite's retained input list.
             */
            rolldownOptions.plugins = [
                await replaceViteTransformPlugin(rolldownOptions.plugins, server.environments.client.config),
                createViteReporter(server)
            ]

            return rolldownOptions
        }
    } satisfies Plugin
}

/** Returns the configured output after rejecting states unsupported by the physical Mini Program engine. */
export function requireSingleOutput(rolldownOptions: RolldownOptions): OutputOptions {
    if (!rolldownOptions.output || Array.isArray(rolldownOptions.output)) {
        throw new Error('Mini Program development requires exactly one Rolldown output.')
    }

    return rolldownOptions.output
}

/** Creates the one missing output object while rejecting a configured output array. */
function ensureSingleOutput(rolldownOptions: RolldownOptions): OutputOptions {
    if (Array.isArray(rolldownOptions.output)) {
        throw new Error('Mini Program development requires one configured Rolldown output.')
    }
    // Rolldown needs the created object attached to input options by identity; returning a detached fallback would be ignored.
    rolldownOptions.output ??= {}
    return rolldownOptions.output
}

function createViteReporter(server: ViteDevServer) {
    const { build, logger, logLevel, root } = server.config

    return viteReporterPlugin({
        assetsDir: path.join(build.assetsDir, '/'),
        chunkLimit: 2000,
        isLib: Boolean(build.lib),
        isTty: Boolean(process.stdout.isTTY && !process.env.CI),
        // The callback's presence enables native progress output; a silent logger alone cannot suppress it.
        logInfo: (logLevel ?? 'info') === 'info' ? (message) => logger.info(message) : undefined,
        reportCompressedSize: false,
        root,
        warnLargeChunks: false
    })
}

/*
 * memoize owns one mutable Promise per runtime entry. Options hooks run for each engine, and separate Vite servers may select
 * different targets or modes in one process. Sharing each in-flight/result Promise prevents duplicate
 * nested builds without leaking mutable Rolldown output objects between engines.
 */
const bundleRuntimeSource = memoize(async function bundleRuntimeSource(runtimeFile: string): Promise<string> {
    // Keep this build ordinary: a lexical parameter below supplies the shared global to every bundled runtime module.
    const result = await build({
        input: runtimeFile,
        resolve: { alias: { 'rolldown/experimental/runtime': rolldownRuntimePath } },
        plugins: [
            {
                name: 'vpt:disable-browser-patch-import',
                transform: {
                    filter: { id: createExactModuleIdFilter(rolldownRuntimePath) },
                    handler: disableBrowserPatchImport
                }
            }
        ],
        output: {
            format: 'iife',
            // The combined physical runtime owns final minification, so minifying this embedded source would duplicate work.
            minify: false,
            sourcemap: false
        },
        // write: false keeps this nested helper build from creating a second dist directory in the application project.
        write: false
    })

    // The lexical global prevents self-injection. Assign the completed instance to the chunk-local cell added at render time,
    // before Rolldown's graph prelude and any co-located modules use it. No host-global runtime binding is required.
    return `import { vptGlobal } from "${vptGlobalOutputPath}";\n__rolldown_runtime__ = (function (globalThis) {\n${result.output[0].code}\nreturn globalThis.__rolldown_runtime__;\n})(vptGlobal);`
})
