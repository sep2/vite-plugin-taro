import { type BuildOptions, isCSSRequest, type Plugin, type Rolldown } from 'vite'
import { wrapPluginTransform } from '../../../utils/vite.ts'
import type { MiniContract } from '../mini-contract.ts'
import { createMiniStyleService, type MiniStyleService } from './create-mini-style-service.ts'
import { pageStyleBytesKey } from './page-style-bytes.ts'

/** Vite lifecycle adapter that publishes valid native CSS before patches, retaining last-good styles on CSS errors. */
export type MiniStylePlugin = Plugin & Pick<MiniStyleService, 'bindEntries' | 'finalizeUpdate' | 'getStyleBytes'>

/** Vite CSS request modes that do not represent graph-owned application stylesheets. */
const ignoredStyleQueries = ['direct', 'inline', 'inline-css', 'raw', 'style-attr', 'transform-only', 'url'] as const

/**
 * Registers Vite hooks and delegates compilation and publication to one configured style service.
 *
 * Configuration captures native output policy before reserving Vite's CSS output as an intermediate carrier.
 * configResolved constructs the service and wraps Vite's successful CSS boundary, preserving hook metadata and context.
 * The Mini renderStart hook supplies its completed entries and graph context; watch hooks supply invalidation events.
 * generateBundle commits complete conversion results.
 * The development host uses finalizeUpdate to publish native styles before delivering patch factories.
 *
 * See createMiniStyleService for pipeline invariants, ownership, compilation phases, retained state, and the cost model.
 */
export function createMiniStylePlugin(
    contract: Pick<MiniContract, 'styles'> & Partial<Pick<MiniContract, 'options'>>
): MiniStylePlugin {
    // Late config captures the requested switch before disabling Vite's intermediate pass; configResolved supplies the
    // resolved JS-minification default. The same policy stays fixed throughout builds and HMR.
    let cssMinify: BuildOptions['cssMinify']
    // Late config captures native splitting once before reserving Vite's CSS output for an unsplit intermediate carrier.
    let cssCodeSplit: boolean
    // configResolved selects whether the host or generateBundle publishes styles for this build.
    let factoryMode: boolean
    // Chunk placement and generateBundle share one conversion when named Pages need a size budget.
    let budgetedStyles: Awaited<ReturnType<MiniStyleService['prepareBuild']>> | undefined
    // configResolved constructs the service with complete policy; subsequent hooks and host updates use this instance.
    let service: MiniStyleService

    return {
        name: 'vpt:mini-styles',
        config: {
            // Observe user and ordinary plugin configuration before reserving CSS output policy for native styles.
            order: 'post',
            handler(config) {
                cssMinify = config.build?.cssMinify
                // Mini Programs default to split styles independently of Vite's intermediate browser carrier.
                cssCodeSplit = config.build?.cssCodeSplit ?? true
                return { build: { cssMinify: false, cssCodeSplit: false } }
            }
        },
        /** Resolves the output policy and installs the private Vite integration that observes fully processed module CSS. */
        configResolved(config) {
            factoryMode =
                config.command === 'serve' && contract.options !== undefined && contract.options.hmr?.mode !== 'rebuild'
            service = createMiniStyleService(contract, {
                root: config.root,
                cssMinify: cssMinify ?? Boolean(config.build.minify),
                cssCodeSplit,
                logger: config.logger
            })
            // `vite:css-post` is the boundary after all public CSS processing and before browser-module serialization.
            const cssPostPlugin = config.plugins.find((plugin) => plugin.name === 'vite:css-post')!
            wrapPluginTransform(cssPostPlugin, (transform) => {
                return async function (css, id, options) {
                    // Run Vite first so a failed CSS transform never replaces the last successful retained artifact.
                    const result = await transform.call(this, css, id, options)
                    // Only physical application styles enter native graph projection; virtual request modes keep Vite semantics.
                    if (isApplicationStyle(id)) {
                        service.captureCss(css, id)
                    }
                    return result
                }
            })
        },
        transform: {
            // Ordinary CSS must still clear retained state when Tailwind imports are removed.
            filter: { id: /\.(css|less|sass|scss|styl|stylus|pcss|postcss|sss)(?:$|\?)/ },
            // Tailwind must expand before Vite's normal CSS pipeline produces the final module CSS captured above.
            order: 'pre',
            /** Compiles only Tailwind roots and registers every input needed for Rolldown-driven invalidation. */
            async handler(code, id) {
                // Query variants such as `?raw` are values, not application stylesheets, and must remain untouched.
                if (!isApplicationStyle(id)) {
                    return
                }
                const result = await service.compileStyle(code, id)
                if (result) {
                    result.watchFiles.forEach((file) => {
                        this.addWatchFile(file)
                    })
                    // Vite receives browser CSS and remains the sole owner of PostCSS, preprocessors, and CSS Modules.
                    return { code: result.code, map: null }
                }
            }
        },
        /** Invalidates compiler state before Rolldown transforms roots selected through their watched dependencies. */
        hotUpdate(update) {
            service.invalidate(update.file, update.type)
        },
        /** Marks roots whose compiler inputs changed for non-HMR Rolldown watch lifecycles. */
        watchChange(id, { event }) {
            service.invalidate(id, event)
        },
        generateBundle: {
            // Vite must finish chunking and CSS extraction before VPT finalizes the complete native output transaction.
            order: 'post',
            /** Converts every JavaScript chunk and the reachable CSS projection with one authoritative class set. */
            async handler(_, bundle) {
                if (factoryMode) {
                    // The host projects styles after compiling the application's factory graph.
                    removeStyleAssets(bundle)
                    return
                }
                // Step 1: preserve bundle order so finalized code can be assigned back by index without a second lookup map.
                const chunks = Object.values(bundle).filter((output) => output.type === 'chunk')
                // Step 2: finish all fallible CSS and JavaScript conversion before mutating any bundle output.
                const artifacts = chunks.map((chunk) => ({ code: chunk.code, filename: chunk.fileName }))
                const prepared = budgetedStyles ?? (await service.prepareBuild())
                budgetedStyles = undefined
                const finalized = prepared.finish(artifacts)

                // Step 3: class rewrites happen after filename hashing. Only unchanged chunks retain their cache guarantee.
                chunks.forEach((chunk, index) => {
                    const code = finalized.javaScript[index]!
                    if (code !== artifacts[index]!.code) {
                        chunk.code = code
                        chunk.immutable = false
                    }
                    chunk.map = null
                })

                // Step 4: remove Vite's browser CSS carrier; VPT owns the physical App/Page stylesheets.
                removeStyleAssets(bundle)

                // Step 5: emit the App base and all Page companions, even when a Page has no local CSS.
                for (const stylesheet of finalized.stylesheets) {
                    this.emitFile({ type: 'asset', ...stylesheet })
                }
            }
        },
        /** Releases build-only style captures after the final bundle has consumed them. */
        closeBundle() {
            if (this.environment.config.command === 'build') {
                service.clearStyles()
            }
        },
        /** Releases style captures and development publication frontiers when the owning watcher terminates. */
        closeWatcher() {
            service.dispose()
        },
        /** Bind the live graph for both pipelines. Only chunk placement needs sizes before renderChunk. */
        async bindEntries(context, entries) {
            await service.bindEntries(context, entries)
            if (factoryMode || !cssCodeSplit) {
                return
            }
            const packagePages = entries.pageEntries.filter((page) => page.option.subpackage)
            budgetedStyles = packagePages.length ? await service.prepareBuild() : undefined
            if (budgetedStyles) {
                for (const page of packagePages) {
                    const shell = (await context.resolve(page.shellId))!
                    // A CSS-only edit can change the companion size even when Rolldown reuses the shell.
                    context.getModuleInfo(shell.id)!.meta[pageStyleBytesKey] = budgetedStyles.getPageStyleBytes(
                        page.styleName
                    )
                }
            }
        },
        getStyleBytes: (fileName) => service.getStyleBytes(fileName),
        /** Publishes valid native CSS before JavaScript; CSS failures log errors and retain the last valid styles. */
        finalizeUpdate: (artifacts, writeStylesheet) => service.finalizeUpdate(artifacts, writeStylesheet)
    }
}

/** Returns whether a Vite request is a physical CSS module contributing to the native application stylesheet. */
function isApplicationStyle(id: string): boolean {
    // Step 1: use Vite's predicate so every supported preprocessor extension follows the same path.
    if (!isCSSRequest(id)) {
        return false
    }

    // Step 2: a query-free CSS request is always a physical application stylesheet.
    const queryStart = id.indexOf('?')
    if (queryStart < 0) {
        return true
    }

    // Step 3: reject Vite request modes whose values must not enter the global CSS projection.
    const fragmentStart = id.indexOf('#', queryStart)
    const query = id.slice(queryStart + 1, fragmentStart < 0 ? undefined : fragmentStart)
    const parameters = new URLSearchParams(query)
    return ignoredStyleQueries.every((parameter) => !parameters.has(parameter))
}

function removeStyleAssets(bundle: Rolldown.OutputBundle) {
    for (const [name, file] of Object.entries(bundle)) {
        if (isStyleAsset(file)) {
            delete bundle[name]
        }
    }
}

/** Identifies Vite's browser stylesheet carrier, which VPT replaces after all final CSS has been captured. */
function isStyleAsset(output: Rolldown.OutputBundle[string]): output is Rolldown.OutputAsset {
    return output.type === 'asset' && /\.(?:acss|css|ttss|wxss)$/.test(output.fileName)
}
