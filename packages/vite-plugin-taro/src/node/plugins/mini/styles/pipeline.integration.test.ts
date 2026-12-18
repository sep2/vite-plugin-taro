import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { type BindingHmrUpdate, type DevEngine, dev } from 'rolldown/experimental'
import { createServer, normalizePath } from 'vite'
import { createMiniStyleEntries } from '../../../tests/create-mini-style-entries.ts'
import { projectTempDir } from '../../../tests/project-temp-dir.ts'
import { saveWatchedSource } from '../../../tests/save-watched-source.ts'
import { createMiniViteClientPlugin } from '../dev/create-mini-vite-client-plugin.ts'
import { createFactoryGraphPlugin } from '../dev/factory-graph.ts'
import { writeDevelopmentFile } from '../dev/hmr-files.ts'
import { requireBundledDev } from '../dev/mini-dev-options.ts'
import type { MiniContract } from '../mini-contract.ts'
import { createMiniStyleFixturePlugin as createMiniStylePlugin } from './test/create-mini-style-fixture-plugin.ts'

const contract = {
    styles: { ext: '.wxss' }
} satisfies Pick<MiniContract, 'styles'>
const globalWxssFileName = 'assets/global.wxss'

function assertGlobalStylesheet(css: string, applicationCss: string): void {
    assert.equal((css.match(/\.h5-span/g) ?? []).length, 1)
    assert.match(css, /\.h5-span,\.h5-a\{display:inline\}/)
    assert.ok(css.endsWith(applicationCss))
}

test('minifies App/Page CSS, clears removed Page styles, and suppresses identical rewrites', async () => {
    const root = await realpath(await mkdtemp(path.join(projectTempDir, 'vpt-style-plugin-')))
    const appId = normalizePath(path.join(root, 'app.js'))
    const cssId = normalizePath(path.join(root, 'app.css'))
    const extraCssId = normalizePath(path.join(root, 'extra.css'))
    const pageId = normalizePath(path.join(root, 'page.js'))
    const pageCssId = normalizePath(path.join(root, 'page.css'))
    const outDir = path.join(root, 'dist')
    const initialSource = "import './app.css'\nexport const value = 'initial'\n"
    await Promise.all([
        writeFile(appId, initialSource),
        writeFile(cssId, '.app { color: red; }\n'),
        writeFile(extraCssId, '.extra { color: gold; padding: 12.5rpx; }\n'),
        writeFile(pageId, "import './page.css'\nexport const value = 'page'\n"),
        writeFile(pageCssId, '.page { padding: 1px; }\n')
    ])

    // These mutable journals retain DevEngine's non-awaited lifecycle results for test synchronization.
    const hmrResults: unknown[] = []
    const outputResults: unknown[] = []
    // This mutable journal records only complete physical style generations after their atomic writes finish.
    const publishedStyles: string[] = []
    // This mutable edge serializes physical publication exactly like the production host action reducer.
    let publicationWork = Promise.resolve()
    // DevEngine callbacks run only after assignment and advance the same published frontier as the production host.
    let engine: DevEngine
    const entries = createMiniStyleEntries(appId, [pageId], '.wxss')
    const styles = createMiniStylePlugin(contract, entries)
    // Count only graph reads made by the style service, independent of Rolldown's own module lookups.
    let styleGraphReads = 0
    styles.renderStart = function () {
        return styles.bindEntries(
            {
                resolve: (id) => this.resolve(id),
                getModuleInfo: (id) => {
                    styleGraphReads++
                    return this.getModuleInfo(id)
                }
            },
            entries
        )
    }
    // This one-shot mutable fault proves a failed atomic writer does not advance the plugin's published stylesheet frontier.
    let writeFailure: Error | undefined
    const writeStyle = async (fileName: string, wxss: string): Promise<void> => {
        if (writeFailure) {
            const error = writeFailure
            writeFailure = undefined
            throw error
        }
        await writeDevelopmentFile(outDir, fileName, wxss)
        publishedStyles.push(wxss)
    }
    const factories = createFactoryGraphPlugin()
    const publish = (result: unknown, results: unknown[], update?: BindingHmrUpdate): void => {
        publicationWork = publicationWork.then(async () => {
            try {
                const packets =
                    update?.type === 'Changed' ? await factories.graph.render(engine, update.gen, update.staleIds) : []
                await styles.finalizeUpdate(packets, writeStyle)
                results.push(result)
            } catch (error) {
                results.push(error)
            }
        })
    }
    const server = await createServer({
        root: root,
        configFile: false,
        logLevel: 'silent',
        appType: 'custom',
        experimental: { bundledDev: true },
        plugins: [
            createMiniViteClientPlugin(),
            styles,
            {
                name: 'test:rewrite-color',
                config() {
                    return {
                        css: {
                            postcss: {
                                plugins: [
                                    {
                                        postcssPlugin: 'test:rewrite-color-postcss',
                                        Declaration(declaration) {
                                            if (declaration.prop === 'color' && declaration.value === 'red') {
                                                declaration.value = '#123456'
                                            }
                                            if (declaration.prop === 'color' && declaration.value === 'blue') {
                                                declaration.value = '#654321'
                                            }
                                        }
                                    }
                                ]
                            }
                        }
                    }
                }
            }
        ],
        build: {
            outDir: outDir,
            // The same minification policy applies to initial development output, full rebuilds, and HMR publications.
            cssMinify: true,
            rolldownOptions: { input: { app: appId, page: pageId } }
        }
    })
    const bundledDev = requireBundledDev(server.environments.client.bundledDev)
    const rolldownOptions = await bundledDev.getRolldownOptions()
    const output = rolldownOptions.output
    if (!output || Array.isArray(output)) {
        throw new Error('Expected one bundled development output')
    }
    engine = await dev({ ...rolldownOptions, plugins: [rolldownOptions.plugins, factories.plugin] }, output, {
        rebuildStrategy: 'never',
        watch: {
            skipWrite: true,
            watcher: { useDebounce: false, usePolling: true, pollInterval: 20, compareContentsForPolling: true }
        },
        onHmrUpdates(result) {
            if (result instanceof Error) {
                hmrResults.push(result)
                return
            }
            publish(result, hmrResults, result.update)
        },
        onOutput(result) {
            if (result instanceof Error) {
                outputResults.push(result)
                return
            }
            publish(result, outputResults)
        }
    })

    try {
        await engine.run()
        await engine.ensureCurrentBuildFinish()
        await waitForEventCount(outputResults, 1)
        const globalWxssPath = path.join(outDir, globalWxssFileName)
        assertGlobalStylesheet(await readFile(globalWxssPath, 'utf8'), '.app{color:#123456}')
        const pageWxssPath = path.join(outDir, 'pages/page-0/index.wxss')
        assert.equal(await readFile(pageWxssPath, 'utf8'), '.page{padding:1rpx}')

        const colorResultCount = hmrResults.length
        const colorStyleCount = publishedStyles.length
        await saveWatchedSource(cssId, '.app { color: blue; }\n')
        await waitForPublishedStyle(
            publishedStyles,
            colorStyleCount,
            (wxss) => wxss.endsWith('.app{color:#654321}'),
            hmrResults
        )
        await waitForEventCount(hmrResults, colorResultCount + 1)
        assertGlobalStylesheet(await readFile(globalWxssPath, 'utf8'), '.app{color:#654321}')

        const additionResultCount = hmrResults.length
        const additionStyleCount = publishedStyles.length
        await saveWatchedSource(appId, "import './app.css'\nimport './extra.css'\nexport const value = 'added'\n")
        await waitForPublishedStyle(
            publishedStyles,
            additionStyleCount,
            (wxss) => /\.extra\{color:gold;padding:12\.5rpx\}/.test(wxss),
            hmrResults
        )
        await waitForEventCount(hmrResults, additionResultCount + 1)
        assert.match(await readFile(globalWxssPath, 'utf8'), /\.extra\{color:gold;padding:12\.5rpx\}/)

        const rpxResultCount = hmrResults.length
        const rpxStyleCount = publishedStyles.length
        await saveWatchedSource(extraCssId, '.extra { color: gold; padding: 24.25rpx; }\n')
        await waitForPublishedStyle(
            publishedStyles,
            rpxStyleCount,
            (wxss) => /\.extra\{color:gold;padding:24\.25rpx\}/.test(wxss),
            hmrResults
        )
        await waitForEventCount(hmrResults, rpxResultCount + 1)
        const updatedRpx = await readFile(globalWxssPath, 'utf8')
        assert.match(updatedRpx, /\.extra\{color:gold;padding:24\.25rpx\}/)
        assert.doesNotMatch(updatedRpx, /12\.5rpx/)

        const reorderResultCount = hmrResults.length
        const reorderStyleCount = publishedStyles.length
        await saveWatchedSource(appId, "import './extra.css'\nimport './app.css'\nexport const value = 'reordered'\n")
        await waitForPublishedStyle(
            publishedStyles,
            reorderStyleCount,
            (css) => /\.extra\{.*\.app\{/.test(css),
            hmrResults
        )
        await waitForEventCount(hmrResults, reorderResultCount + 1)
        assert.match(await readFile(globalWxssPath, 'utf8'), /\.extra\{.*\.app\{/)

        const removalResultCount = hmrResults.length
        const removalStyleCount = publishedStyles.length
        await saveWatchedSource(appId, initialSource)
        await waitForPublishedStyle(publishedStyles, removalStyleCount, (wxss) => !/\.extra\{/.test(wxss), hmrResults)
        await waitForEventCount(hmrResults, removalResultCount + 1)
        assert.doesNotMatch(await readFile(globalWxssPath, 'utf8'), /\.extra\{/)

        const unchangedInode = (await stat(globalWxssPath)).ino
        assert.ok(styleGraphReads > 0)
        const readsBeforeEdit = styleGraphReads
        const priorResultCount = hmrResults.length
        await saveWatchedSource(appId, "import './app.css'\nexport const value = 'unrelated'\n")
        await waitForEventCount(hmrResults, priorResultCount + 1)
        assert.equal(styleGraphReads, readsBeforeEdit, 'JS-only edits must skip the style graph')
        assert.equal((await stat(globalWxssPath)).ino, unchangedInode)

        const formattingResultCount = hmrResults.length
        await saveWatchedSource(cssId, '.app{color:blue}')
        await waitForEventCount(hmrResults, formattingResultCount + 1)
        assert.equal((await stat(globalWxssPath)).ino, unchangedInode)

        const pageResultCount = hmrResults.length
        const pageStyleCount = publishedStyles.length
        await saveWatchedSource(pageCssId, '.page { padding: 2px; }\n')
        await waitForPublishedStyle(publishedStyles, pageStyleCount, (css) => css === '.page{padding:2rpx}', hmrResults)
        await waitForEventCount(hmrResults, pageResultCount + 1)
        assert.equal(await readFile(pageWxssPath, 'utf8'), '.page{padding:2rpx}')
        assert.equal((await stat(globalWxssPath)).ino, unchangedInode, 'Page CSS must not rewrite App CSS')

        const pageRemovalResultCount = hmrResults.length
        const pageRemovalStyleCount = publishedStyles.length
        await saveWatchedSource(pageId, "export const value = 'removed'\n")
        await waitForPublishedStyle(publishedStyles, pageRemovalStyleCount, (css) => css === '', hmrResults)
        await waitForEventCount(hmrResults, pageRemovalResultCount + 1)
        assert.equal(await readFile(pageWxssPath, 'utf8'), '')
        assert.equal((await stat(globalWxssPath)).ino, unchangedInode)

        const emptyPageInode = (await stat(pageWxssPath)).ino
        const emptyPageResultCount = hmrResults.length
        await saveWatchedSource(pageId, "export const value = 'still-empty'\n")
        await waitForEventCount(hmrResults, emptyPageResultCount + 1)
        assert.equal((await stat(pageWxssPath)).ino, emptyPageInode)

        engine.triggerFullBuild()
        await waitForEventCount(outputResults, 2)
        assertGlobalStylesheet(await readFile(globalWxssPath, 'utf8'), '.app{color:#654321}')
        assert.equal(await readFile(pageWxssPath, 'utf8'), '')

        const durableWxss = await readFile(globalWxssPath, 'utf8')
        const failedResultCount = hmrResults.length
        writeFailure = new Error('simulated atomic WXSS write failure')
        await saveWatchedSource(cssId, '.app { color: black; }\n')
        await waitForRawEventCount(hmrResults, failedResultCount + 1)

        assert.match(String(hmrResults[failedResultCount]), /simulated atomic WXSS write failure/)
        assert.equal(await readFile(globalWxssPath, 'utf8'), durableWxss)

        await styles.finalizeUpdate([], writeStyle)
        assertGlobalStylesheet(await readFile(globalWxssPath, 'utf8'), '.app{color:#000}')
    } finally {
        await engine.close()
        await publicationWork
        await server.close()
        await rm(root, { recursive: true })
    }
})

test('respects cssMinify:false while rendering Tailwind CSS and matching patch factories', async () => {
    const root = await realpath(await mkdtemp(path.join(projectTempDir, 'vpt-tailwind-style-hmr-')))
    const sourceDir = path.join(root, 'src')
    const appId = normalizePath(path.join(sourceDir, 'app.js'))
    const cssId = normalizePath(path.join(root, 'app.css'))
    const themeId = normalizePath(path.join(root, 'theme.css'))
    const outDir = path.join(root, 'dist')
    // @source "./" also scans dist, including the WXSS and its atomic .txt sibling; this triggered Windows rename EPERM.
    // Scan application sources only, as in the demos where src and dist are separate.
    await mkdir(sourceDir)
    await Promise.all([
        writeFile(appId, renderTailwindApplication('mt-2 bg-brand')),
        writeFile(cssId, '@import "tailwindcss";\n@import "./theme.css";\n@source "./src";\n'),
        writeFile(themeId, '@theme { --color-brand: red; }\n')
    ])

    // These mutable journals synchronize callbacks and retain each complete prepared transaction.
    const hmrResults: unknown[] = []
    const outputResults: unknown[] = []
    // This mutable journal records only complete physical style generations after their atomic writes finish.
    const publishedStyles: string[] = []
    // This mutable Promise serializes non-awaited callbacks exactly like the production host action reducer.
    let hmrWork = Promise.resolve()
    // DevEngine callbacks run only after assignment and commit every finalized payload before the next source edit.
    let engine: DevEngine
    const styles = createMiniStylePlugin(contract, createMiniStyleEntries(appId, [], '.wxss'))
    const writeStyle = async (fileName: string, wxss: string): Promise<void> => {
        await writeDevelopmentFile(outDir, fileName, wxss)
        publishedStyles.push(wxss)
    }
    const server = await createServer({
        root: root,
        configFile: false,
        logLevel: 'silent',
        appType: 'custom',
        experimental: { bundledDev: true },
        plugins: [createMiniViteClientPlugin(), styles],
        // Native CSS helpers must also resolve when Vite prefixes browser imports with a non-root base.
        base: '/native/',
        build: {
            outDir: outDir,
            cssCodeSplit: false,
            cssMinify: false,
            rolldownOptions: { input: appId }
        }
    })
    const bundledDev = requireBundledDev(server.environments.client.bundledDev)
    const rolldownOptions = await bundledDev.getRolldownOptions()
    const output = rolldownOptions.output
    if (!output || Array.isArray(output)) {
        throw new Error('Expected one bundled development output')
    }
    const factories = createFactoryGraphPlugin()
    engine = await dev({ ...rolldownOptions, plugins: [rolldownOptions.plugins, factories.plugin] }, output, {
        rebuildStrategy: 'never',
        watch: {
            // This suite inspects patch factories in memory; only writeStyle needs to materialize the native stylesheet.
            skipWrite: true,
            watcher: { useDebounce: false, usePolling: true, pollInterval: 20, compareContentsForPolling: true }
        },
        onHmrUpdates(result) {
            if (result instanceof Error) {
                hmrResults.push(result)
                return
            }
            hmrWork = hmrWork.then(async () => {
                try {
                    const { update } = result
                    const patches =
                        update.type === 'Changed'
                            ? await factories.graph.render(engine, update.gen, update.staleIds)
                            : []
                    const finalized = await styles.finalizeUpdate(patches, writeStyle)
                    hmrResults.push({ codes: finalized.map((patch) => patch.code) })
                } catch (error) {
                    hmrResults.push(error)
                }
            })
        },
        onOutput(result) {
            if (result instanceof Error) {
                outputResults.push(result)
                return
            }
            void styles
                .finalizeUpdate([], writeStyle)
                .then(() => outputResults.push(result))
                .catch((error: unknown) => outputResults.push(error))
        }
    })

    try {
        await engine.run()
        await engine.ensureCurrentBuildFinish()
        await waitForEventCount(outputResults, 1)
        const globalWxssPath = path.join(outDir, globalWxssFileName)
        const initialWxss = await readFile(globalWxssPath, 'utf8')
        assert.match(initialWxss, /\.mt-2\b/)
        assert.match(initialWxss, /--color-brand:\s*red/)
        assert.match(initialWxss, /display: inline;/)

        const additionStart = hmrResults.length
        await saveWatchedSource(appId, renderTailwindApplication('mt-2 py-5.5'))
        const added = await waitForFinalizedHmr(hmrResults, additionStart, (result) =>
            /py-5_d5/.test(result.codes.join('\n'))
        )
        const addedCode = added.codes.join('\n')
        assert.match(await readFile(globalWxssPath, 'utf8'), /\.py-5_d5\b/)
        assert.match(addedCode, /py-5_d5/)
        assert.match(addedCode, /registerFactory\([^\n]*app\.css/)
        assert.match(addedCode, /\b(?:const|let|var)\s+__vite__css[\w$]*\s*=\s*"";/)
        assert.match(addedCode, /\.updateStyle\b/)
        assert.doesNotMatch(addedCode, /@vite\/client|bundledDevClient\.mjs|vite\/dist\/client/)
        assert.doesNotMatch(addedCode, /py-5\.5/)

        const removalStart = hmrResults.length
        await saveWatchedSource(appId, renderTailwindApplication('mt-2 mr-4.5'))
        const removed = await waitForFinalizedHmr(hmrResults, removalStart, (result) =>
            /mr-4_d5/.test(result.codes.join('\n'))
        )
        const wxss = await readFile(globalWxssPath, 'utf8')
        assert.doesNotMatch(wxss, /\.py-5_d5\b/)
        assert.match(wxss, /\.mr-4_d5\b/)
        assert.match(removed.codes.join('\n'), /mr-4_d5/)

        const dependencyStart = hmrResults.length
        const dependencyStyleCount = publishedStyles.length
        await saveWatchedSource(themeId, '@theme { --color-brand: blue; }\n')
        await waitForPublishedStyle(
            publishedStyles,
            dependencyStyleCount,
            (wxss) => /--color-brand:\s*blue/.test(wxss),
            hmrResults
        )
        await waitForEventCount(hmrResults, dependencyStart + 1)
        const themedWxss = await readFile(globalWxssPath, 'utf8')
        assert.match(themedWxss, /--color-brand:\s*blue/)
        assert.doesNotMatch(themedWxss, /--color-brand:\s*red/)

        const plainCssStart = hmrResults.length
        const plainStyleCount = publishedStyles.length
        await saveWatchedSource(cssId, '.plain-root { color: green; padding: 18.25rpx; }\n')
        await waitForPublishedStyle(
            publishedStyles,
            plainStyleCount,
            (wxss) => /\.plain-root/.test(wxss) && !/\.mt-2\b/.test(wxss),
            hmrResults
        )
        await waitForEventCount(hmrResults, plainCssStart + 1)
        const plainWxss = await readFile(globalWxssPath, 'utf8')
        assert.match(plainWxss, /\.plain-root \{ color: green; padding: 18\.25rpx; \}/)
        assert.doesNotMatch(plainWxss, /\.mt-2\b/)
        assert.match(plainWxss, /display: inline;/)
        const outputFiles = (await readdir(outDir, { recursive: true, withFileTypes: true }))
            .filter((entry) => entry.isFile())
            .map((entry) => normalizePath(path.relative(outDir, path.join(entry.parentPath, entry.name))))
        assert.deepEqual(outputFiles, [globalWxssFileName], 'Unobserved JavaScript and source maps must stay in memory')
    } finally {
        await engine.close()
        await hmrWork
        await server.close()
        await rm(root, { recursive: true })
    }
})

function renderTailwindApplication(classes: string): string {
    return `import '../app.css'\nexport const props = { className: '${classes}' }\n`
}

function requireFinalizedHmr(value: unknown): Readonly<{ codes: readonly string[] }> {
    if (!value || typeof value !== 'object' || !('codes' in value) || !Array.isArray(value.codes)) {
        throw new Error('Expected finalized HMR code')
    }
    return { codes: value.codes.filter((code): code is string => typeof code === 'string') }
}

async function waitForFinalizedHmr(
    events: readonly unknown[],
    startIndex: number,
    matches: (result: ReturnType<typeof requireFinalizedHmr>) => boolean
): Promise<ReturnType<typeof requireFinalizedHmr>> {
    const startedAt = Date.now()
    while (Date.now() - startedAt <= 10_000) {
        for (const event of events.slice(startIndex)) {
            if (event instanceof Error) throw event
            const finalized = requireFinalizedHmr(event)
            if (matches(finalized)) return finalized
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('Timed out waiting for finalized HMR styles')
}

async function waitForPublishedStyle(
    styles: readonly string[],
    startIndex: number,
    matches: (wxss: string) => boolean,
    events: readonly unknown[]
): Promise<void> {
    const startedAt = Date.now()
    while (Date.now() - startedAt <= 10_000) {
        const error = events.find((event) => event instanceof Error)
        if (error instanceof Error) throw error
        if (styles.slice(startIndex).some(matches)) return
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
    throw new Error('Timed out waiting for a published WXSS generation')
}

async function waitForRawEventCount(events: readonly unknown[], expectedCount: number): Promise<void> {
    const startedAt = Date.now()
    while (events.length < expectedCount) {
        if (Date.now() - startedAt > 10_000) {
            throw new Error(`Timed out waiting for raw DevEngine event ${expectedCount}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
}

async function waitForEventCount(events: readonly unknown[], expectedCount: number): Promise<void> {
    const startedAt = Date.now()
    while (events.length < expectedCount) {
        if (Date.now() - startedAt > 10_000) {
            throw new Error(`Timed out waiting for DevEngine event ${expectedCount}`)
        }
        await new Promise((resolve) => setTimeout(resolve, 10))
    }
    const result = events[expectedCount - 1]
    if (result instanceof Error) {
        throw result
    }
}
