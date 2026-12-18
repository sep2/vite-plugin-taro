import assert from 'node:assert/strict'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { stripVTControlCharacters } from 'node:util'
import Sval from 'sval'
import { createLogger, createServer, type Logger, normalizePath, type Plugin, type ViteDevServer } from 'vite'
import type { VptOptions } from '../../../../options.ts'
import { createNativeDevRuntime } from '../../../tests/create-native-dev-runtime.ts'
import { createTestProject } from '../../../tests/create-test-project.ts'
import { saveWatchedSource } from '../../../tests/save-watched-source.ts'
import { sendRuntimeReport } from '../../../tests/send-runtime-report.ts'
import { waitForInterpreterPatch } from '../../../tests/wait-for-interpreter-patch.ts'
import { resolveVptRuntime } from '../../../utils/packages.ts'
import vpt from '../../../vpt.ts'
import { createWxMiniContract } from '../../wx/plugins.ts'
import { miniAppCapsuleId, miniPageCapsuleId } from '../module/module.ts'
import { pageStyleBytesKey } from '../styles/page-style-bytes.ts'
import { createMiniStylePlugin } from '../styles/plugins.ts'
import { createMiniDevHost } from './dev-host.ts'
import { hmrInfoFileName } from './hmr-files.ts'
import type { HmrInfo, RuntimeReport } from './hmr-protocol.ts'
import { type BundledDev, requireBundledDev } from './mini-dev-options.ts'
import { createDevtoolsHmrMode, devtoolsPatchesFileName } from './modes/devtools/devtools-hmr-mode.ts'

// Instrumented DevEngine rebuilds can exceed the previous 10-second polling limit under the full coverage suite.
// Observations still require the actual published file, rather than sleeping for a fixed settle period.
const maximumWaitAttempts = 1_200
const stableReadCount = 10
const waitIntervalMilliseconds = 25
const pageCapsuleFileName = 'pages/home/index-capsule.js'

const runtimeFile = resolveVptRuntime('wx/dev/devtools-runtime')

type DevFixture = Readonly<{
    close: () => Promise<void>
    restart: () => Promise<void>
    sendReport: (info: HmrInfo, report: RuntimeReport) => Promise<void>
    outDir: string
    infoPath: string
    appStylePath: string
    bundledDev: BundledDev
    pagePath: string
    patchesPath: string
    readJavaScript: () => Promise<readonly string[]>
    server: ViteDevServer
}>

function createOptions(): VptOptions {
    return {
        target: 'wx',
        app: 'src/app.tsx',
        pages: [
            {
                path: 'pages/home/index'
            }
        ],
        appJson: {},
        projectConfigJson: {
            appid: 'dev-fixture'
        }
    }
}

function createInterpreterOptions(): VptOptions {
    return {
        ...createOptions(),
        hmr: { mode: 'interpreter' }
    }
}

function createRebuildOptions(): VptOptions {
    return {
        ...createOptions(),
        hmr: { mode: 'rebuild' }
    }
}

function renderPage(marker: string): string {
    return `
        import { View } from '@tarojs/components'
        import { suffix } from './suffix'

        export default function Home() {
            return <View>{${JSON.stringify(marker)} + suffix}</View>
        }
    `
}

async function startDevFixture(
    logger: Logger,
    host: string,
    options: VptOptions,
    bundleOutput: 'memory' | 'capsule' | 'disk',
    publicAsset?: { fileName: string; source: string },
    initialSources?: Readonly<Record<string, string>>,
    cssCodeSplit?: boolean,
    watchPageFromCapsule?: boolean,
    fixturePlugin?: Plugin
): Promise<DevFixture> {
    const persistedBundleFiles = bundleOutput === 'capsule' ? [pageCapsuleFileName] : []
    const root = await createTestProject('dev-host-')
    const outDir = path.join(root, 'dist')
    const oldDirectory = path.join(outDir, 'obsolete/nested')
    await mkdir(oldDirectory, { recursive: true })
    const directoryInode = (await stat(oldDirectory)).ino
    const oldFile = path.join(oldDirectory, 'old.js')
    await writeFile(oldFile, 'previous dev session')
    const oldAppStyle = path.join(outDir, 'app.wxss')
    const oldPageShell = path.join(outDir, 'pages/home/index.js')
    const oldPatchFile = path.join(outDir, devtoolsPatchesFileName)
    await mkdir(path.dirname(oldPageShell), { recursive: true })
    await mkdir(path.dirname(oldPatchFile), { recursive: true })
    await writeFile(oldAppStyle, 'previous App stylesheet')
    await writeFile(oldPageShell, 'previous Page shell')
    await writeFile(oldPatchFile, 'previous patch dependency')
    const projectConfigPath = path.join(outDir, 'project.config.json')
    const projectPrivateConfigPath = path.join(outDir, 'project.private.config.json')
    await writeFile(projectConfigPath, 'previous project config')
    await writeFile(projectPrivateConfigPath, 'previous private config')
    const pagePath = path.join(root, 'src/pages/home/index.tsx')
    await mkdir(path.dirname(pagePath), { recursive: true })
    await writeFile(
        path.join(root, 'src/app.tsx'),
        `
            import type { PropsWithChildren } from 'react'

            export default function App({ children }: PropsWithChildren) {
                return children
            }
        `
    )
    await writeFile(path.join(path.dirname(pagePath), 'suffix.ts'), 'export const suffix = "";\n')
    await writeFile(pagePath, renderPage('initial page marker'))
    for (const [fileName, source] of Object.entries(initialSources ?? {})) {
        const filePath = path.join(root, fileName)
        await mkdir(path.dirname(filePath), { recursive: true })
        await writeFile(filePath, source)
    }
    if (publicAsset) {
        const assetPath = path.join(root, 'public', publicAsset.fileName)
        await mkdir(path.dirname(assetPath), { recursive: true })
        await writeFile(assetPath, publicAsset.source)
    }

    // Each complete build replaces this fixture-local snapshot; HMR assertions do not need physical runtime bundles.
    let javaScriptOutput: readonly string[] = []
    const createFixtureServer = () =>
        createServer({
            root,
            configFile: false,
            logLevel: 'silent',
            customLogger: logger,
            plugins: [
                vpt(options),
                fixturePlugin,
                {
                    name: 'test:page-capsule-dependency',
                    transform: {
                        order: 'post',
                        handler(_code, id) {
                            if (watchPageFromCapsule && id.startsWith(`${miniPageCapsuleId}?`)) {
                                this.addWatchFile(pagePath)
                            }
                        }
                    }
                },
                {
                    name: 'test:capsule-layout',
                    configureServer(server) {
                        // Capture before Mini's post-ordered host installation, then check again after every configure hook.
                        const bundledDev = requireBundledDev(server.environments.client.bundledDev)
                        const original = bundledDev.getRolldownOptions
                        return () => {
                            assert.equal(
                                bundledDev.getRolldownOptions,
                                original,
                                'Vite must retain its options factory'
                            )
                        }
                    },
                    generateBundle: {
                        order: 'post',
                        handler(_output, bundle) {
                            assert.equal(bundle['app.wxss'], undefined, 'Only the host publishes the App build marker')
                            const app = bundle['app-capsule.js']
                            const page = bundle[pageCapsuleFileName]
                            assert.ok(app?.type === 'chunk' && page?.type === 'chunk')
                            const appImplementation = Object.values(bundle).find(
                                (file) => file.type === 'chunk' && file.moduleIds.includes(miniAppCapsuleId)
                            )
                            assert.ok(appImplementation?.type === 'chunk')
                            assert.equal(app.facadeModuleId, miniAppCapsuleId)
                            assert.ok(app === appImplementation || app.imports.includes(appImplementation.fileName))
                            const eager = options.hmr?.mode === 'rebuild'
                            assert.equal(
                                appImplementation.moduleIds.includes(normalizePath(path.join(root, 'src/app.tsx'))),
                                eager
                            )
                            assert.equal(page.moduleIds.includes(normalizePath(pagePath)), eager)
                            assert.ok(page.moduleIds.includes(`${miniPageCapsuleId}?route=pages%2Fhome%2Findex`))
                            if (!eager) {
                                assert.match(page.code, /initModule\([`"']src\/pages\/home\/index\.tsx[`"']/)
                            }
                            assert.ok(bundle['app.js'])
                            assert.ok(bundle['pages/home/index.js'])
                            javaScriptOutput = Object.values(bundle).flatMap((item) =>
                                item.type === 'chunk' ? [item.code] : []
                            )
                            if (bundleOutput !== 'disk') {
                                // Only the directory-preservation case needs a complete physical project. Capsule cases keep
                                // their real write/read assertions without also rewriting unrelated vendor and template files.
                                for (const fileName of Object.keys(bundle)) {
                                    if (!persistedBundleFiles.includes(fileName)) {
                                        delete bundle[fileName]
                                    }
                                }
                            }
                        }
                    }
                }
            ],
            build: {
                outDir,
                cssCodeSplit
            },
            // Vite retries occupied ports when fixtures start concurrently.
            server: { host }
        })

    // Restarts replace the server with fresh plugin instances, just like restarting the Vite process from its config file.
    let server = await createFixtureServer()
    try {
        assert.equal(await readFile(oldAppStyle, 'utf8'), 'previous App stylesheet')
        assert.equal(await readFile(oldPageShell, 'utf8'), 'previous Page shell')
        assert.equal(await readFile(oldPatchFile, 'utf8'), 'previous patch dependency')
        assert.equal(await readFile(oldFile, 'utf8'), 'previous dev session')
        assert.equal(await readFile(projectConfigPath, 'utf8'), 'previous project config')
        assert.equal(await readFile(projectPrivateConfigPath, 'utf8'), 'previous private config')
        assert.equal((await stat(oldDirectory)).ino, directoryInode, 'Startup must preserve watched directories')
        await server.listen()
        // listen() binds before its metadata transaction finishes; the App marker is the completed baseline boundary.
        await waitForFile(oldAppStyle, (source) => source.includes('vpt-build:'), maximumWaitAttempts)
        assert.equal(await readExistingFile(oldFile), undefined, 'Initial output must remove obsolete files')
        assert.equal((await stat(oldDirectory)).ino, directoryInode)
        assert.equal(await readFile(projectPrivateConfigPath, 'utf8'), 'previous private config')
    } catch (error) {
        await server.close()
        await rm(root, { force: true, recursive: true })
        throw error
    }

    return {
        get server() {
            return server
        },
        outDir,
        get bundledDev() {
            return requireBundledDev(server.environments.client.bundledDev)
        },
        restart: async () => {
            await server.close()
            server = await createFixtureServer()
            await server.listen()
        },
        async sendReport(info, report) {
            const socket = await openHmrSocket(info)
            try {
                await sendRuntimeReport(server, socket, report)
            } finally {
                socket.close()
            }
        },
        pagePath,
        appStylePath: path.join(outDir, 'app.wxss'),
        infoPath: path.join(outDir, hmrInfoFileName),
        patchesPath: path.join(outDir, devtoolsPatchesFileName),
        readJavaScript: async () => [...javaScriptOutput, ...(await readJavaScriptOutput(outDir))],
        close: async () => {
            try {
                await server.close()
                if (bundleOutput !== 'disk' && options.hmr?.mode === 'rebuild') {
                    // Check after shutdown drains atomic writes. Even recovery builds must respect the selected file set.
                    const allowedFiles = new Set([
                        'app.wxss',
                        'assets/global.wxss',
                        ...options.pages!.map((page) => `${page.path}.wxss`),
                        'project.config.json',
                        'project.private.config.json',
                        hmrInfoFileName,
                        devtoolsPatchesFileName,
                        ...persistedBundleFiles
                    ])
                    const files = (await readdir(outDir, { recursive: true, withFileTypes: true }))
                        .filter((entry) => entry.isFile())
                        .map((entry) => normalizePath(path.relative(outDir, path.join(entry.parentPath, entry.name))))
                    assert.deepEqual(
                        files.filter((fileName) => !allowedFiles.has(fileName)),
                        [],
                        'Only explicitly selected bundle files, host styles and HMR metadata may reach disk'
                    )
                }
            } finally {
                await rm(root, { force: true, recursive: true })
            }
        }
    }
}

async function readExistingFile(fileName: string): Promise<string | undefined> {
    try {
        return await readFile(fileName, 'utf8')
    } catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') {
            return undefined
        }
        throw error
    }
}

async function waitForFile(
    fileName: string,
    predicate: (source: string) => boolean,
    attemptsRemaining: number
): Promise<string> {
    const source = await readExistingFile(fileName)
    if (source !== undefined && predicate(source)) {
        return source
    }
    if (attemptsRemaining === 0) {
        assert.fail(`Timed out waiting for ${fileName}`)
    }
    await delay(waitIntervalMilliseconds)
    return waitForFile(fileName, predicate, attemptsRemaining - 1)
}

async function readJavaScriptOutput(directory: string): Promise<readonly string[]> {
    const entries = await readdir(directory, { withFileTypes: true })
    const sources = await Promise.all(
        entries.map(async (entry): Promise<readonly string[]> => {
            const entryPath = path.join(directory, entry.name)
            if (entry.isDirectory()) {
                return readJavaScriptOutput(entryPath)
            }
            if (entry.isFile() && path.extname(entry.name) === '.js') {
                return [await readFile(entryPath, 'utf8')]
            }
            return []
        })
    )
    return sources.flat()
}

async function waitForJavaScriptOutput(fixture: DevFixture, marker: string, attemptsRemaining: number): Promise<void> {
    const sources = await fixture.readJavaScript()
    if (sources.some((source) => source.includes(marker))) {
        return
    }
    if (attemptsRemaining === 0) {
        assert.fail(`Timed out waiting for JavaScript output containing ${marker}`)
    }
    await delay(waitIntervalMilliseconds)
    return waitForJavaScriptOutput(fixture, marker, attemptsRemaining - 1)
}

async function waitForStableFile(
    fileName: string,
    previousSource: string,
    stableReadsRemaining: number,
    attemptsRemaining: number
): Promise<string> {
    if (attemptsRemaining === 0) {
        assert.fail(`Timed out waiting for stable output: ${fileName}`)
    }
    await delay(waitIntervalMilliseconds)
    const source = await readExistingFile(fileName)
    if (source === undefined || source !== previousSource) {
        return waitForStableFile(fileName, source ?? previousSource, stableReadCount, attemptsRemaining - 1)
    }
    if (stableReadsRemaining === 1) {
        return source
    }
    return waitForStableFile(fileName, source, stableReadsRemaining - 1, attemptsRemaining - 1)
}

async function waitForCondition(predicate: () => boolean, attemptsRemaining: number): Promise<void> {
    if (predicate()) {
        return
    }
    if (attemptsRemaining === 0) {
        assert.fail('Timed out waiting for development host state')
    }
    await delay(waitIntervalMilliseconds)
    return waitForCondition(predicate, attemptsRemaining - 1)
}

function patchSequences(source: string): number[] {
    return Array.from(source.matchAll(/\{seq: (\d+), changedIds:/g), ([, seq]) => Number(seq))
}

function patchSequence(source: string) {
    return patchSequences(source).at(-1)
}

function patchFrontier(source: string, applied: number): number {
    const seq = patchSequence(source)
    assert.equal(seq, applied + 1)
    return seq
}

function parseHmrInfo(source: string): HmrInfo {
    const prefix = 'module.exports = Object.freeze('
    const suffix = ');\n'
    assert.ok(source.startsWith(prefix) && source.endsWith(suffix))
    return JSON.parse(source.slice(prefix.length, -suffix.length)) as HmrInfo
}

async function openHmrSocket(info: HmrInfo): Promise<WebSocket> {
    const socket = new WebSocket(info.endpoint, ['vite-hmr'])
    const opened = Promise.withResolvers<void>()
    socket.addEventListener('open', () => opened.resolve(), { once: true })
    socket.addEventListener('error', () => opened.reject(new Error('Interpreter WebSocket failed to open.')), {
        once: true
    })
    await opened.promise
    return socket
}

test('rejects a server without Vite bundled development ownership', async (context) => {
    const contract = createWxMiniContract(createOptions())
    const server = await createServer({
        configFile: false,
        logLevel: 'silent',
        // Ownership validation needs no watcher or dependency cache in the real workspace.
        optimizeDeps: { noDiscovery: true, include: [] },
        server: { watch: null }
    })
    context.after(() => server.close())

    await assert.rejects(
        () =>
            createMiniDevHost({
                server,
                project: { contract, pages: [], getModuleInfo: () => assert.fail('No projection without a compiler') },
                styles: createMiniStylePlugin(contract),
                hmrMode: createDevtoolsHmrMode(runtimeFile)
            }),
        /Vite did not create the Mini Program bundled-development environment/
    )
})

for (const hook of ['buildStart', 'generateBundle'] as const) {
    test(`rejects startup and preserves the previous output on ${hook} failure`, { timeout: 20_000 }, async () => {
        const root = await createTestProject('output-failure-')
        const pagePath = path.join(root, 'src/pages/home/index.tsx')
        await mkdir(path.dirname(pagePath), { recursive: true })
        await writeFile(path.join(root, 'src/app.tsx'), 'export default function App() { return null }\n')
        await writeFile(path.join(path.dirname(pagePath), 'suffix.ts'), 'export const suffix = "";\n')
        await writeFile(pagePath, renderPage('initial output failure'))
        const oldOutput = path.join(root, 'dist/old.js')
        const projectConfig = path.join(root, 'dist/project.config.json')
        const projectPrivateConfig = path.join(root, 'dist/project.private.config.json')
        await mkdir(path.dirname(oldOutput), { recursive: true })
        await writeFile(oldOutput, 'previous successful output')
        await writeFile(projectConfig, 'previous project config')
        await writeFile(projectPrivateConfig, 'previous private config')
        const failure = new Error('expected startup failure')
        const failOutput: Plugin = {
            name: 'test:fail-startup',
            [hook]() {
                throw failure
            }
        }
        // This mutable journal proves the reducer logs the same output failure observed by startup.
        const errors: string[] = []
        const logger = createLogger('silent')
        logger.error = (message) => {
            errors.push(message)
        }
        const server = await createServer({
            root,
            configFile: false,
            logLevel: 'silent',
            customLogger: logger,
            plugins: [failOutput, vpt(createOptions())],
            build: { outDir: path.join(root, 'dist') },
            server: { host: '127.0.0.1' }
        })

        try {
            await assert.rejects(() => server.listen(), /expected startup failure/)
            assert.match(errors.join('\n'), /wx dev build failed/)
            assert.equal(await readFile(oldOutput, 'utf8'), 'previous successful output')
            assert.equal(await readFile(projectConfig, 'utf8'), 'previous project config')
            assert.equal(await readFile(projectPrivateConfig, 'utf8'), 'previous private config')
        } finally {
            await server.close()
            await rm(root, { force: true, recursive: true })
        }
    })
}

test('rejects startup when an application factory cannot be compiled', async () => {
    await assert.rejects(
        startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk', undefined, {
            'src/pages/home/index.tsx': "import './missing-feature';export default function Home(){return null}"
        }),
        /missing-feature/
    )
})

test('a missed native file event is recovered by the next save without replacing the App', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk', undefined, {
        'src/pages/home/index.tsx': `import { suffix } from './suffix';export default function Home(){return 'initial:'+suffix}`
    })
    context.after(fixture.close)
    const info = parseHmrInfo(await readFile(fixture.infoPath, 'utf8'))
    const runtime = createNativeDevRuntime(fixture.outDir, info)
    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { buildId: info.buildId, kind: 'startup' })
    runtime.load('app.js')

    // The Page observes only the second file. Its edited dependency was published by the first save.
    await saveWatchedSource(
        path.join(path.dirname(fixture.pagePath), 'suffix.ts'),
        "export const suffix = 'first edit'"
    )
    await waitForFile(fixture.patchesPath, (source) => source.includes('first edit'), maximumWaitAttempts)
    await saveWatchedSource(
        fixture.pagePath,
        `import { suffix } from './suffix';export default function Home(){return 'second edit:'+suffix}`
    )
    const batch = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('second edit'),
        maximumWaitAttempts
    )
    assert.deepEqual(patchSequences(batch), [1, 2])
    runtime.applyPatch(batch)
    const applied = { buildId: info.buildId, kind: 'applied' as const, seq: 2 }
    assert.deepEqual(runtime.reports.at(-1), applied)
    await sendRuntimeReport(fixture.server, socket, applied)
    runtime.load('pages/home/index.js')
    assert.equal(
        runtime.run("__rolldown_runtime__.loadExports('src/pages/home/index.tsx').default()"),
        'second edit:first edit'
    )
    assert.equal(parseHmrInfo(await readFile(fixture.infoPath, 'utf8')).buildId, info.buildId)
})

test('emits ES2018 chunks and patches for dependencies with colliding class names', async (context) => {
    const streamSource = "export class ReadableStream { get value() { return 'initial stream' } }"
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'memory', undefined, {
        'src/pages/home/stream-one.ts': streamSource,
        'src/pages/home/stream-two.ts': "export class ReadableStream { get value() { return 'other stream' } }",
        'src/pages/home/suffix.ts': `
                import { ReadableStream } from './stream-one'
                import { ReadableStream as Other } from './stream-two'
                export const suffix = new ReadableStream().value + new Other().value
            `
    })
    context.after(fixture.close)
    const parser = new Sval({ ecmaVer: 2018, sourceType: 'script' })
    const sources = await fixture.readJavaScript()
    assert.ok(sources.some((source) => source.includes('initial stream')))
    assert.ok(sources.some((source) => source.includes('other stream')))
    for (const source of sources) {
        parser.parse(source)
    }
    const info = await readFile(fixture.infoPath, 'utf8')
    const appStyle = await readFile(fixture.appStylePath, 'utf8')

    await saveWatchedSource(
        path.join(path.dirname(fixture.pagePath), 'stream-one.ts'),
        streamSource.replace('initial stream', 'updated stream')
    )
    const patch = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('updated stream'),
        maximumWaitAttempts
    )
    parser.parse(patch)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), info)
    assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle)
})

test('patches a bundled utility without rewriting its Page capsule or rotating the App', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'capsule')
    context.after(fixture.close)
    const infoSource = await waitForFile(fixture.infoPath, (source) => source.includes('buildId'), maximumWaitAttempts)
    const info = parseHmrInfo(infoSource)
    const appStyle = await waitForFile(
        fixture.appStylePath,
        (source) => source.includes(info.buildId),
        maximumWaitAttempts
    )
    const capsulePath = path.join(fixture.outDir, pageCapsuleFileName)
    const originalCapsule = await readFile(capsulePath, 'utf8')
    await saveWatchedSource(
        path.join(path.dirname(fixture.pagePath), 'suffix.ts'),
        'export const suffix = "utility edit";\n'
    )
    await waitForFile(fixture.patchesPath, (source) => source.includes('utility edit'), maximumWaitAttempts)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), infoSource)
    assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle)
    assert.equal(await readFile(capsulePath, 'utf8'), originalCapsule)
})

for (const cssCodeSplit of [true, false]) {
    test(`publishes styles before patches and clears removed imports with cssCodeSplit=${cssCodeSplit}`, async (context) => {
        const fixture = await startDevFixture(
            createLogger('silent'),
            '127.0.0.1',
            createOptions(),
            'memory',
            undefined,
            undefined,
            cssCodeSplit
        )
        context.after(fixture.close)
        const infoSource = await readFile(fixture.infoPath, 'utf8')
        const appStyle = await readFile(fixture.appStylePath, 'utf8')
        const globalPath = path.join(fixture.outDir, 'assets/global.wxss')
        const initialGlobalCss = await readFile(globalPath, 'utf8')
        const stylePath = path.join(path.dirname(fixture.pagePath), 'index.css')
        const pagePath = path.join(fixture.outDir, 'pages/home/index.wxss')
        const outputPath = cssCodeSplit ? pagePath : globalPath
        const unchangedPath = cssCodeSplit ? globalPath : pagePath
        const unchangedInode = (await stat(unchangedPath)).ino
        assert.equal(await readFile(pagePath, 'utf8'), '')

        await writeFile(stylePath, '.page-local { padding: 4px; }')
        await saveWatchedSource(fixture.pagePath, `import './index.css';\n${renderPage('page CSS added')}`)
        await waitForFile(fixture.patchesPath, (source) => source.includes('page CSS added'), maximumWaitAttempts)
        const css = await readFile(outputPath, 'utf8')
        assert.match(css, /\.page-local\s*\{\s*padding:\s*4rpx/)
        assert.equal(css.includes('.h5-span'), !cssCodeSplit)
        assert.equal((await stat(unchangedPath)).ino, unchangedInode)

        await saveWatchedSource(fixture.pagePath, renderPage('page CSS removed'))
        await waitForFile(fixture.patchesPath, (source) => source.includes('page CSS removed'), maximumWaitAttempts)
        assert.equal(await readFile(pagePath, 'utf8'), '')
        assert.equal(await readFile(globalPath, 'utf8'), initialGlobalCss)
        assert.equal((await stat(unchangedPath)).ino, unchangedInode)
        assert.equal(await readFile(fixture.infoPath, 'utf8'), infoSource)
        assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle)
    })
}

// https://github.com/sep2/vite-plugin-taro/issues/32
for (const viaParent of [false, true]) {
    const name = viaParent
        ? 'a dynamically imported static parent uses its latest cold dependency'
        : 'first native lazy import uses edits acknowledged before its physical chunk loaded'
    test(name, async (context) => {
        const lazyModuleId = 'src/pages/home/lazy-feature.ts'
        const renderLazy = (marker: string) => `
        globalThis.effects.push(${JSON.stringify(marker)})
        export default function LazyFeature() { return ${JSON.stringify(marker)} }
        if (import.meta.hot) { import.meta.hot.accept() }
    `
        const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk', undefined, {
            'src/pages/home/index.tsx': `${renderPage('lazy import fixture')}\nexport const loadLazyEntry = () => import('./lazy-entry')`,
            'src/pages/home/lazy-entry.ts': viaParent
                ? `export const loadLazy = () => import('./parent')`
                : `export const loadLazy = () => import('./lazy-feature')`,
            'src/pages/home/parent.ts': "export {default} from './lazy-feature'",
            [lazyModuleId]: renderLazy('initial lazy generation')
        })
        context.after(fixture.close)
        const infoSource = await readFile(fixture.infoPath, 'utf8')
        const info = parseHmrInfo(infoSource)
        const appStyle = await readFile(fixture.appStylePath, 'utf8')
        const runtime = createNativeDevRuntime(fixture.outDir, info)
        runtime.run('globalThis.effects=[]')
        const socket = await openHmrSocket(info)
        context.after(() => socket.close())
        await sendRuntimeReport(fixture.server, socket, { kind: 'startup', buildId: info.buildId })
        // Both edges use import() compiled from actual Page sources.
        runtime.load('app.js')
        runtime.load('pages/home/index.js')
        const entry: unknown = await runtime.run(
            `__rolldown_runtime__.loadExports('src/pages/home/index.tsx').loadLazyEntry()`
        )
        assert.ok(entry && typeof entry === 'object' && 'loadLazy' in entry && typeof entry.loadLazy === 'function')
        const lazyPath = path.join(path.dirname(fixture.pagePath), 'lazy-feature.ts')
        assert.equal(runtime.run(`globalThis.__rolldown_runtime__.isExecuted(${JSON.stringify(lazyModuleId)})`), false)

        // Both edits are installed and acknowledged while the lazy chunk is still cold; replaying only the first is also stale.
        for (const marker of ['intermediate lazy generation', 'latest lazy generation']) {
            await saveWatchedSource(lazyPath, renderLazy(marker))
            const patches = await waitForFile(
                fixture.patchesPath,
                (source) => source.includes(marker),
                maximumWaitAttempts
            )
            const seq = patchSequence(patches)
            assert.ok(seq)
            const previousReportCount = runtime.reports.length
            runtime.applyPatch(patches)
            assert.equal(runtime.reports.length, previousReportCount + 1)
            assert.deepEqual(runtime.reports.at(-1), { buildId: info.buildId, kind: 'applied', seq })
            assert.equal(
                runtime.run(`globalThis.__rolldown_runtime__.isExecuted(${JSON.stringify(lazyModuleId)})`),
                false
            )
            await sendRuntimeReport(fixture.server, socket, { buildId: info.buildId, kind: 'applied', seq })
        }

        assert.equal(runtime.run('effects.length'), 0)
        const namespace: unknown = await entry.loadLazy()
        assert.ok(
            namespace &&
                typeof namespace === 'object' &&
                'default' in namespace &&
                typeof namespace.default === 'function'
        )
        assert.equal(
            namespace.default(),
            'latest lazy generation',
            'First lazy import must not resurrect the original disk exports'
        )
        assert.strictEqual(await entry.loadLazy(), namespace, 'Repeated imports must reuse the current lazy namespace')
        assert.equal(runtime.run('JSON.stringify(effects)'), JSON.stringify(['latest lazy generation']))
        assert.doesNotMatch(JSON.stringify(runtime.reports), /"kind":"rebuild"/)
        assert.equal(await readFile(fixture.infoPath, 'utf8'), infoSource)
        assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle)
    })
}

for (const mode of ['devtools', 'interpreter'] as const) {
    test(`${mode} renders Taro components imported by a Page factory`, async (context) => {
        const fixture = await startDevFixture(
            createLogger('silent'),
            '127.0.0.1',
            { ...createOptions(), hmr: { mode } },
            'disk',
            undefined,
            {
                'src/pages/home/index.tsx': `
                    import { Swiper, SwiperItem, Switch, Picker } from '@tarojs/components'
                    export default function Home() {
                        return <Swiper><SwiperItem><Picker /><Switch /></SwiperItem></Swiper>
                    }
                `
            }
        )
        context.after(fixture.close)
        const template = await readFile(path.join(fixture.outDir, 'base.wxml'), 'utf8')
        for (const tag of ['swiper', 'swiper-item', 'picker', 'switch']) {
            assert.ok(template.includes(`<${tag} `), `Missing native template for ${tag}`)
        }
    })
}

test('budgets named Page styles from the application factories after shell output', async (context) => {
    const fixture = await startDevFixture(
        createLogger('silent'),
        '127.0.0.1',
        {
            ...createOptions(),
            pages: [{ path: 'pages/home/index' }, { path: 'pages/detail/index', subpackage: 'extra' }]
        },
        'disk',
        undefined,
        {
            'src/pages/detail/index.tsx': "import './detail.css'; export default function Detail() { return null }",
            'src/pages/detail/detail.css': '.detail { padding: 13px }'
        },
        true,
        undefined,
        {
            name: 'test:factory-page-style-budget',
            generateBundle: {
                order: 'post',
                handler(_, bundle) {
                    const shell = bundle['extra/pages/detail/index.js']
                    assert.ok(shell?.type === 'chunk' && shell.facadeModuleId)
                    const info = this.getModuleInfo(shell.facadeModuleId)
                    assert.ok(info)
                    assert.equal(info.meta[pageStyleBytesKey], undefined)
                }
            }
        }
    )
    context.after(fixture.close)
    const css = await readFile(path.join(fixture.outDir, 'extra/pages/detail/index.wxss'), 'utf8')
    assert.match(css, /padding:\s*13rpx/)
})

for (const root of ['', 'extra']) {
    test(`places native components in the ${root || 'main'} factory package`, async (context) => {
        const home = { path: 'pages/home/index' }
        const page = root ? 'pages/detail/index' : home.path
        const pages = root ? [home, { path: page, subpackage: root }] : [home]
        const fixture = await startDevFixture(
            createLogger('silent'),
            '127.0.0.1',
            { ...createOptions(), pages },
            'disk',
            undefined,
            {
                [`src/${page}.tsx`]: `
                import { Counter } from '../../counter'
                export default function Page() { return <Counter value={1}/> }
            `,
                'src/counter.ts': `
                import { defineNativeComponent } from 'virtual:taro/native'
                export const Counter = defineNativeComponent<{value:number}>(() => import('./native-counter/index.js'))
            `,
                'src/native-counter/index.js': 'Component({})'
            }
        )
        context.after(fixture.close)
        const file = path.join(fixture.outDir, root, 'components/native-counter/index.js')
        assert.equal(await readFile(file, 'utf8'), 'Component({})')
    })
}

test('a late native Page archive cannot overwrite an acknowledged static dependency', async (context) => {
    const page = 'src/pages/detail/index.tsx'
    const helper = 'src/pages/detail/helper.ts'
    const source = (marker: string) => `globalThis.effects.push('${marker}');export const value='${marker}'`
    const fixture = await startDevFixture(
        createLogger('silent'),
        '127.0.0.1',
        {
            ...createOptions(),
            pages: [{ path: 'pages/home/index' }, { path: 'pages/detail/index', subpackage: 'extra' }]
        },
        'disk',
        undefined,
        {
            [page]: `import {value} from './helper';export default function Detail(){return value}`,
            [helper]: source('initial')
        }
    )
    context.after(fixture.close)
    const info = parseHmrInfo(await readFile(fixture.infoPath, 'utf8'))
    const runtime = createNativeDevRuntime(fixture.outDir, info)
    runtime.run('globalThis.effects=[]')
    runtime.load('app.js')
    const base = await readFile(path.join(fixture.outDir, 'hmr/base.js'), 'utf8')
    const extra = await readFile(path.join(fixture.outDir, 'extra/common/vpt-factories.js'), 'utf8')
    for (const id of [page, helper]) {
        assert.ok(extra.includes(`registerFactory("${id}"`))
        assert.ok(!base.includes(`registerFactory("${id}"`))
    }
    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { buildId: info.buildId, kind: 'startup' })
    for (const [index, marker] of ['middle', 'latest'].entries()) {
        await saveWatchedSource(path.resolve(fixture.outDir, '..', helper), source(marker))
        const patches = await waitForFile(
            fixture.patchesPath,
            (s) => s.includes(`push("${marker}")`) || s.includes(`push('${marker}')`),
            maximumWaitAttempts
        )
        runtime.applyPatch(patches)
        const receipt = { buildId: info.buildId, kind: 'applied' as const, seq: index + 1 }
        assert.deepEqual(runtime.reports.at(-1), receipt)
        await sendRuntimeReport(fixture.server, socket, receipt)
    }
    assert.equal(runtime.run('effects.length'), 0)
    runtime.load('extra/pages/detail/index.js')
    assert.equal(runtime.run(`__rolldown_runtime__.loadExports("${page}").default()`), 'latest')
    assert.equal(runtime.run('JSON.stringify(effects)'), JSON.stringify(['latest']))
})

test('shares eager CommonJS and ESM exports with the asynchronously loaded factory archive', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk', undefined, {
        'src/pages/home/index.tsx': `
            export {default as shared} from './shared.cjs'
            export const load = () => import('./feature')
            export const meta=import.meta.url
            export default function Home(){return null}
        `,
        'src/pages/home/shared.cjs': `globalThis.calls++; module.exports={label:'shared'}`,
        'src/pages/home/feature.ts': `
            import shared from './shared.cjs'
            export default shared
            export const named=shared.label
            export const top=this
            export const meta=import.meta.url
            import.meta.hot.accept()
        `
    })
    context.after(fixture.close)
    const runtime = createNativeDevRuntime(fixture.outDir, parseHmrInfo(await readFile(fixture.infoPath, 'utf8')))
    runtime.run('globalThis.calls=0')
    runtime.load('app.js')
    runtime.load('pages/home/index.js')
    runtime.run("const home=__rolldown_runtime__.loadExports('src/pages/home/index.tsx')")
    const feature = await runtime.run('home.load()')
    assert.ok(feature && typeof feature === 'object')
    assert.equal(runtime.run('calls'), 1)
    assert.strictEqual(await runtime.run('home.load()'), feature)
    assert.strictEqual(Reflect.get(feature, 'default'), runtime.run('home.shared'))
    assert.equal(Reflect.get(feature, 'named'), 'shared')
    assert.equal(Reflect.get(feature, 'top'), undefined)
    assert.equal(Reflect.get(feature, 'meta'), 'src/pages/home/feature.ts')
    assert.equal(runtime.run('home.meta'), 'src/pages/home/index.tsx')
    await saveWatchedSource(
        path.join(path.dirname(fixture.pagePath), 'new-feature.ts'),
        'export const meta=import.meta.url'
    )
    await saveWatchedSource(
        path.join(path.dirname(fixture.pagePath), 'feature.ts'),
        `export {meta} from './new-feature';import.meta.hot.accept()`
    )
    const patch = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('new-feature.ts'),
        maximumWaitAttempts
    )
    runtime.applyPatch(patch)
    assert.equal(JSON.stringify(runtime.reports).includes('"kind":"rebuild"'), false)
    assert.equal(
        runtime.run(`__rolldown_runtime__.loadExports("src/pages/home/feature.ts").meta`),
        'src/pages/home/new-feature.ts'
    )
})

test('applies native HMR once to an executed lazy module and reports a failed patch', async (context) => {
    const lazyModuleId = 'src/pages/home/lazy-feature.ts'
    const renderLazy = (marker: string) => `
        globalThis.__lazyExecutions += 1
        export default function LazyFeature() { return ${JSON.stringify(marker)} }
        if (import.meta.hot) {
            import.meta.hot.accept((next) => { globalThis.__lazyAccepted.push(next.default()) })
        }
    `
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk', undefined, {
        'src/pages/home/index.tsx': `${renderPage('warm lazy fixture')}\nexport const loadLazyEntry = () => import('./lazy-entry')`,
        'src/pages/home/lazy-entry.ts': `export const loadLazy = () => import('./lazy-feature')`,
        [lazyModuleId]: renderLazy('warm generation 0')
    })
    context.after(fixture.close)
    const infoSource = await readFile(fixture.infoPath, 'utf8')
    const info = parseHmrInfo(infoSource)
    const appStyle = await readFile(fixture.appStylePath, 'utf8')
    const runtime = createNativeDevRuntime(fixture.outDir, info)
    const lazyPath = path.join(path.dirname(fixture.pagePath), 'lazy-feature.ts')
    // These VM-local journals distinguish module execution from accept callbacks and detect duplicate patch application.
    runtime.run('globalThis.__lazyExecutions = 0; globalThis.__lazyAccepted = []')
    const entry: unknown = await runtime.run(`__rolldown_runtime__.requestLazy('src/pages/home/lazy-entry.ts')`)
    assert.ok(entry && typeof entry === 'object' && 'loadLazy' in entry && typeof entry.loadLazy === 'function')
    const namespace: unknown = await entry.loadLazy()
    assert.ok(
        namespace && typeof namespace === 'object' && 'default' in namespace && typeof namespace.default === 'function'
    )
    assert.equal(namespace.default.name, 'LazyFeature')
    assert.equal(namespace.default(), 'warm generation 0')
    assert.strictEqual(await entry.loadLazy(), namespace, 'Repeated initial imports must reuse the native namespace')
    assert.equal(runtime.run('globalThis.__lazyExecutions'), 1)
    assert.equal(runtime.run(`globalThis.__rolldown_runtime__.isExecuted(${JSON.stringify(lazyModuleId)})`), true)

    const markers = ['warm generation 1', 'warm generation 2']
    // The runtime advances through the actual published range for each save.
    let applied = 0
    for (const [index, marker] of markers.entries()) {
        await saveWatchedSource(lazyPath, renderLazy(marker))
        const patches = await waitForFile(fixture.patchesPath, (source) => source.includes(marker), maximumWaitAttempts)
        const seq = patchFrontier(patches, applied)
        applied = seq
        runtime.applyPatch(patches)
        assert.deepEqual(runtime.reports.at(-1), { buildId: info.buildId, kind: 'applied', seq })
        assert.equal(
            runtime.run(`globalThis.__rolldown_runtime__.loadExports(${JSON.stringify(lazyModuleId)}).default()`),
            marker
        )
        assert.equal(
            runtime.run(`globalThis.__rolldown_runtime__.loadExports(${JSON.stringify(lazyModuleId)}).default.name`),
            'LazyFeature'
        )
        assert.equal(runtime.run('globalThis.__lazyExecutions'), index + 2)
        assert.equal(
            runtime.run('JSON.stringify(globalThis.__lazyAccepted)'),
            JSON.stringify(markers.slice(0, index + 1))
        )

        // A second Page evaluating the same physical file must neither acknowledge nor apply it twice.
        const receipts = runtime.reports.length
        runtime.applyPatch(patches)
        assert.equal(runtime.reports.length, receipts)
        assert.deepEqual(runtime.reports.at(-1), { buildId: info.buildId, kind: 'applied', seq })
        assert.equal(runtime.run('globalThis.__lazyExecutions'), index + 2)
        assert.equal(
            runtime.run('JSON.stringify(globalThis.__lazyAccepted)'),
            JSON.stringify(markers.slice(0, index + 1))
        )
        await fixture.sendReport(info, { buildId: info.buildId, kind: 'applied', seq })
    }
    assert.doesNotMatch(JSON.stringify(runtime.reports), /"kind":"rebuild"/)

    // A failing native installer must report recovery and close its socket instead of acknowledging a partial patch.
    const warning = context.mock.method(console, 'warn', () => {})
    runtime.applyPatch(`module.exports = {
        buildId: ${JSON.stringify(info.buildId)},
        patches: [{seq: ${applied + 1}, changedIds: [], factory() { throw new Error('fixture patch failed') }}]
    }`)
    assert.deepEqual(runtime.reports.at(-1), {
        buildId: info.buildId,
        kind: 'rebuild',
        reason: 'fixture patch failed'
    })
    assert.equal(warning.mock.callCount(), 1)
    assert.match(String(warning.mock.calls[0]!.arguments[1]), /fixture patch failed/)
    const reportCount = runtime.reports.length
    runtime.applyPatch(
        `module.exports = { buildId: ${JSON.stringify(info.buildId)}, patches: [{seq: ${applied + 1}, changedIds: [], factory() {}}] }`
    )
    assert.equal(runtime.reports.length, reportCount, 'Failed installation must leave the socket closed')
    assert.equal(runtime.run('globalThis.__lazyExecutions'), 3)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), infoSource)
    assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle)
})

test('publishes Page edits without waiting for ACK and retires only the acknowledged prefix', async (context) => {
    const renderStyledPage = (marker: string) => `import './index.css'\n${renderPage(marker)}`
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'memory', undefined, {
        'src/pages/home/index.tsx': renderStyledPage('styled generation 0'),
        'src/pages/home/index.css': '.page-local { padding: 8px; }'
    })
    context.after(fixture.close)
    const outputPath = path.join(fixture.outDir, 'pages/home/index.wxss')
    const originalCss = await readFile(outputPath, 'utf8')
    assert.match(originalCss, /padding:\s*8rpx/)
    const info = parseHmrInfo(await readFile(fixture.infoPath, 'utf8'))
    const { buildId } = info
    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { kind: 'startup', buildId })

    async function save(generation: number) {
        const marker = `styled generation ${generation}`
        await saveWatchedSource(fixture.pagePath, renderStyledPage(marker))
        return waitForFile(fixture.patchesPath, (source) => source.includes(marker), maximumWaitAttempts)
    }

    assert.deepEqual(patchSequences(await save(1)), [1])
    await sendRuntimeReport(fixture.server, socket, { kind: 'applied', buildId: 'stale', seq: 1 })
    await sendRuntimeReport(fixture.server, socket, { kind: 'applied', buildId, seq: 2 })
    assert.deepEqual(patchSequences(await save(2)), [1, 2])
    await sendRuntimeReport(fixture.server, socket, { kind: 'applied', buildId, seq: 1 })
    const latest = await save(3)
    assert.deepEqual(patchSequences(latest), [2, 3])
    assert.doesNotMatch(latest, /styled generation 1/)
    assert.match(latest, /styled generation 2/)
    assert.equal(await readFile(outputPath, 'utf8'), originalCss)
})

test('keeps last valid Page CSS and publishes contiguous JavaScript patches through native conversion repair', async (context) => {
    // Record diagnostics to verify native CSS errors are reported without rejecting the host publication.
    const errors: string[] = []
    const logger = createLogger('silent')
    logger.error = (message) => {
        errors.push(message)
    }
    const fixture = await startDevFixture(logger, '127.0.0.1', createOptions(), 'memory', undefined, {
        'src/pages/home/index.tsx': `import './index.css'\n${renderPage('CSS repair generation 0')}`,
        'src/pages/home/index.css': '.page-local { padding: 24px; }'
    })
    context.after(fixture.close)
    const infoSource = await readFile(fixture.infoPath, 'utf8')
    const appStyle = await readFile(fixture.appStylePath, 'utf8')
    const stylePath = path.join(path.dirname(fixture.pagePath), 'index.css')
    const outputPath = path.join(fixture.outDir, 'pages/home/index.wxss')

    async function nextFrontier(after: number): Promise<number> {
        const patches = await waitForFile(
            fixture.patchesPath,
            (source) => (patchSequence(source) ?? 0) > after,
            maximumWaitAttempts
        )
        return patchFrontier(patches, after)
    }

    await saveWatchedSource(stylePath, '.page-local { padding: 28px; }')
    const lastValidCss = await waitForFile(outputPath, (source) => /padding:\s*28rpx/.test(source), maximumWaitAttempts)
    const validSeq = await nextFrontier(0)

    await saveWatchedSource(stylePath, '.page-local { padding: 36px; {')
    await waitForCondition(
        () =>
            errors.some((message) =>
                /Native CSS update failed.*pages\/home\/index\.wxss[\s\S]*Unclosed block/.test(message)
            ),
        maximumWaitAttempts
    )
    const invalidSeq = await nextFrontier(validSeq)
    assert.equal(
        await readFile(outputPath, 'utf8'),
        lastValidCss,
        'Failed conversion must retain the last valid stylesheet without publishing failed CSS'
    )
    assert.equal(await readFile(fixture.infoPath, 'utf8'), infoSource)
    assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle)

    await saveWatchedSource(fixture.pagePath, `import './index.css'\n${renderPage('CSS repair generation 1')}`)
    const javaScriptPatches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('CSS repair generation 1'),
        maximumWaitAttempts
    )
    assert.equal(await readFile(outputPath, 'utf8'), lastValidCss)
    const javaScriptSeq = patchFrontier(javaScriptPatches, invalidSeq)
    assert.ok(javaScriptSeq > invalidSeq)

    await saveWatchedSource(stylePath, '.page-local { padding: 36px; }')
    await waitForFile(outputPath, (source) => /padding:\s*36rpx/.test(source), maximumWaitAttempts)
    await nextFrontier(javaScriptSeq)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), infoSource, 'Repair must not rotate the App build identity')
    assert.equal(await readFile(fixture.appStylePath, 'utf8'), appStyle, 'Repair must not force an App reload')
    assert.ok(errors.every((message) => !message.includes('HMR publish failed')))
})

test('compiles complete saves and publishes React Refresh with custom filters', async (context) => {
    // Record the source seen by Rolldown, including any scans before the final patch.
    const scanned: string[] = []
    const observePage: Plugin = {
        name: 'test:observe-page-reads',
        enforce: 'pre',
        transform: {
            order: 'pre',
            handler(source, id) {
                if (id.endsWith('/src/pages/home/index.tsx')) {
                    scanned.push(source)
                }
            }
        }
    }
    const fixture = await startDevFixture(
        createLogger('silent'),
        '127.0.0.1',
        {
            ...createOptions(),
            react: {
                include: /\/pages\/.*\.tsx$/,
                exclude: [/\/node_modules\//, /\.worker\.tsx$/]
            }
        },
        'memory',
        undefined,
        undefined,
        undefined,
        undefined,
        observePage
    )
    context.after(fixture.close)

    assert.equal(scanned.length, 1)
    const info = parseHmrInfo(await readFile(fixture.infoPath, 'utf8'))
    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { kind: 'startup', buildId: info.buildId })
    for (const marker of ['a longer source generation', 'short save', 'the final page generation']) {
        const previousScans: number = scanned.length
        const saved = renderPage(marker)
        await saveWatchedSource(fixture.pagePath, saved)
        const publishedPatches = await waitForFile(
            fixture.patchesPath,
            (source) => source.includes(marker),
            maximumWaitAttempts
        )
        // One save can produce multiple watch notifications. Each must see complete source, and the packet
        // must contain exactly one implementation of the edited module.
        assert.deepEqual(new Set(scanned.slice(previousScans)), new Set([saved]))
        assert.deepEqual(
            [...publishedPatches.matchAll(/registerFactory\("([^"]+)"/g)].map((match) => match[1]),
            ['src/pages/home/index.tsx']
        )
        assert.match(publishedPatches, /\$RefreshReg\$/)
        assert.doesNotMatch(publishedPatches, /window\.\$RefreshReg\$/)
        await sendRuntimeReport(fixture.server, socket, {
            kind: 'applied',
            buildId: info.buildId,
            seq: patchSequence(publishedPatches)!
        })
    }
})

test('publishes and acknowledges wx factory updates without replacing the App runtime', async (context) => {
    const fixture = await startDevFixture(createLogger('error'), '127.0.0.1', createOptions(), 'memory', undefined, {
        'src/pages/home/index.tsx': renderPage('hot generation 0')
    })
    context.after(fixture.close)

    const initialInfoSource = await waitForFile(
        fixture.infoPath,
        (source) => source.includes('buildId'),
        maximumWaitAttempts
    )
    const info = parseHmrInfo(initialInfoSource)
    const initialAppStyle = await waitForFile(
        fixture.appStylePath,
        (source) => source.includes(info.buildId),
        maximumWaitAttempts
    )

    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { kind: 'startup', buildId: info.buildId })
    await saveWatchedSource(fixture.pagePath, renderPage('hot generation 1'))
    const firstPublishedPatches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('hot generation 1'),
        maximumWaitAttempts
    )
    const firstPatches = await waitForStableFile(
        fixture.patchesPath,
        firstPublishedPatches,
        stableReadCount,
        maximumWaitAttempts
    )
    const seq = patchFrontier(firstPatches, 0)

    await sendRuntimeReport(fixture.server, socket, { kind: 'applied', buildId: info.buildId, seq })

    await saveWatchedSource(fixture.pagePath, renderPage('hot generation 2'))
    const secondPatches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('hot generation 2'),
        maximumWaitAttempts
    )

    assert.doesNotMatch(secondPatches, /hot generation 1/)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), initialInfoSource)
    assert.equal(await readFile(fixture.appStylePath, 'utf8'), initialAppStyle)
})

test('the Mini DevEngine emits public assets with their stable paths on startup and restart', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk', {
        fileName: 'icons/home.png',
        source: 'tab icon'
    })
    context.after(fixture.close)
    const icon = path.join(fixture.outDir, 'icons/home.png')
    assert.equal(await readFile(icon, 'utf8'), 'tab icon')

    await fixture.restart()
    assert.equal(await readFile(icon, 'utf8'), 'tab icon')
})

test('a Vite restart removes obsolete files and publishes a new baseline before subsequent patches', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk')
    context.after(fixture.close)
    const initial = await waitForFile(fixture.infoPath, (source) => source.includes('buildId'), maximumWaitAttempts)
    const sentinel = path.join(fixture.outDir, 'obsolete/nested/old.js')
    await writeFile(sentinel, 'obsolete file from the previous session')
    await fixture.restart()
    const next = parseHmrInfo(await waitForFile(fixture.infoPath, (source) => source !== initial, maximumWaitAttempts))
    assert.equal(await readExistingFile(sentinel), undefined)
    await waitForFile(fixture.appStylePath, (source) => source.includes(next.buildId), maximumWaitAttempts)
    await saveWatchedSource(fixture.pagePath, renderPage('edit after server restart'))
    const patches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('edit after server restart'),
        maximumWaitAttempts
    )
    assert.match(patches, /\{seq: 1,/)
    assert.equal(parseHmrInfo(await readFile(fixture.infoPath, 'utf8')).buildId, next.buildId)
})

test('startup after one published patch rebuilds from current sources', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'memory')
    context.after(fixture.close)
    const info = parseHmrInfo(
        await waitForFile(fixture.infoPath, (source) => source.includes('buildId'), maximumWaitAttempts)
    )
    await saveWatchedSource(fixture.pagePath, renderPage('applied before OPEN'))
    await waitForFile(fixture.patchesPath, (source) => source.includes('applied before OPEN'), maximumWaitAttempts)
    // A new App starts from disk even when the previous delivery is still waiting for its receipt.
    await fixture.sendReport(info, { buildId: info.buildId, kind: 'startup' })
    const freshInfo = parseHmrInfo(
        await waitForFile(
            fixture.infoPath,
            (source) => parseHmrInfo(source).buildId !== info.buildId,
            maximumWaitAttempts
        )
    )
    await waitForFile(fixture.appStylePath, (source) => source.includes(freshInfo.buildId), maximumWaitAttempts)
    await waitForJavaScriptOutput(fixture, 'applied before OPEN', maximumWaitAttempts)
    assert.doesNotMatch(await readFile(fixture.patchesPath, 'utf8'), /\{seq:/)

    // Baseline-only startup and delayed startup from the previous build must not cause a rebuild loop.
    await fixture.sendReport(freshInfo, { buildId: freshInfo.buildId, kind: 'startup' })
    await fixture.sendReport(freshInfo, { buildId: info.buildId, kind: 'startup' })
    await saveWatchedSource(fixture.pagePath, renderPage('edit on the fresh baseline'))
    await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('edit on the fresh baseline'),
        maximumWaitAttempts
    )
    assert.equal(parseHmrInfo(await readFile(fixture.infoPath, 'utf8')).buildId, freshInfo.buildId)
})

test('Compile after acknowledged patches rebuilds the baseline and resumes HMR', async (context) => {
    const marker = (generation: number) => `compile generation ${generation}`
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'memory', undefined, {
        'src/pages/home/index.tsx': renderPage(marker(0))
    })
    context.after(fixture.close)
    const initialSource = await readFile(fixture.infoPath, 'utf8')
    const info = parseHmrInfo(initialSource)

    async function editPage(generation: number): Promise<string> {
        const text = marker(generation)
        await saveWatchedSource(fixture.pagePath, renderPage(text))
        return waitForFile(fixture.patchesPath, (source) => source.includes(text), maximumWaitAttempts)
    }

    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { kind: 'startup', buildId: info.buildId })
    const firstSeq = patchFrontier(await editPage(1), 0)
    await sendRuntimeReport(fixture.server, socket, { buildId: info.buildId, kind: 'applied', seq: firstSeq })

    const secondSeq = patchFrontier(await editPage(2), firstSeq)
    const latest = await editPage(3)
    assert.ok(!latest.includes(marker(1)))
    assert.ok(latest.includes(marker(2)))
    const lastSeq = patchFrontier(latest, secondSeq)
    assert.ok(lastSeq > secondSeq)
    await sendRuntimeReport(fixture.server, socket, { buildId: info.buildId, kind: 'applied', seq: lastSeq })

    // Compile starts a new App runtime from disk after the previous runtime had applied the patches.
    await fixture.sendReport(info, { buildId: info.buildId, kind: 'startup' })
    const freshInfo = parseHmrInfo(
        await waitForFile(fixture.infoPath, (source) => source !== initialSource, maximumWaitAttempts)
    )
    await waitForFile(fixture.appStylePath, (source) => source.includes(freshInfo.buildId), maximumWaitAttempts)
    await waitForJavaScriptOutput(fixture, marker(3), maximumWaitAttempts)
    assert.equal(patchSequence(await readFile(fixture.patchesPath, 'utf8')), undefined)

    await fixture.sendReport(freshInfo, { buildId: freshInfo.buildId, kind: 'startup' })
    patchFrontier(await editPage(4), 0)
    assert.equal(parseHmrInfo(await readFile(fixture.infoPath, 'utf8')).buildId, freshInfo.buildId)
})

test('publishes interpreter source through Vite WebSocket', async (context) => {
    const fixture = await startDevFixture(
        createLogger('silent'),
        '127.0.0.1',
        createInterpreterOptions(),
        'memory',
        undefined,
        { 'src/pages/home/index.tsx': renderPage('interpreter generation 0') }
    )
    context.after(fixture.close)

    const info = parseHmrInfo(
        await waitForFile(fixture.infoPath, (source) => source.includes('token='), maximumWaitAttempts)
    )
    assert.equal(await readExistingFile(fixture.patchesPath), undefined)

    const socket = await openHmrSocket(info)
    context.after(() => socket.close())
    await sendRuntimeReport(fixture.server, socket, { kind: 'startup', buildId: info.buildId })
    async function save(generation: number) {
        const marker = `interpreter generation ${generation}`
        const [batch] = await Promise.all([
            waitForInterpreterPatch(socket, marker),
            saveWatchedSource(fixture.pagePath, renderPage(marker))
        ])
        assert.equal(batch.buildId, info.buildId)
        return batch.patches
    }

    const first = await save(1)
    assert.deepEqual(
        first.map(({ seq }) => seq),
        [1]
    )
    const second = await save(2)
    assert.deepEqual(
        second.map(({ seq }) => seq),
        [1, 2]
    )
    assert.deepEqual(second[0], first[0])
    await sendRuntimeReport(fixture.server, socket, { buildId: info.buildId, kind: 'applied', seq: 2 })
    const third = await save(3)
    assert.deepEqual(
        third.map(({ seq }) => seq),
        [3]
    )
    assert.doesNotMatch(third[0].code, /interpreter generation [12]/)
    assert.equal(await readExistingFile(fixture.patchesPath), undefined)
})

test('rebuild mode replaces complete output without creating patch transport artifacts', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createRebuildOptions(), 'capsule')
    context.after(fixture.close)

    const initialAppStyle = await waitForFile(
        fixture.appStylePath,
        (source) => source.includes('vpt-build:'),
        maximumWaitAttempts
    )
    assert.equal(await readExistingFile(fixture.infoPath), undefined)
    assert.equal(await readExistingFile(fixture.patchesPath), undefined)

    assert.equal(await readFile(path.join(fixture.outDir, 'project.config.json'), 'utf8'), 'previous project config')
    const liveFile = path.join(fixture.outDir, 'obsolete/nested/live.txt')
    await writeFile(liveFile, 'created after startup')
    const marker = 'complete rebuild generation'
    await saveWatchedSource(fixture.pagePath, renderPage(marker))
    const rebuiltAppStyle = await waitForFile(
        fixture.appStylePath,
        (source) => source !== initialAppStyle,
        maximumWaitAttempts
    )
    await waitForJavaScriptOutput(fixture, marker, maximumWaitAttempts)
    assert.ok((await readFile(path.join(fixture.outDir, pageCapsuleFileName), 'utf8')).includes(marker))

    const javaScriptOutput = (await fixture.readJavaScript()).join('\n')
    assert.equal(await readFile(liveFile, 'utf8'), 'created after startup')
    await rm(liveFile)
    assert.match(rebuiltAppStyle, /vpt-build:/)
    assert.doesNotMatch(javaScriptOutput, /hmr\/(?:info|patches)\.js/)
    assert.equal(await readExistingFile(fixture.infoPath), undefined)
    assert.equal(await readExistingFile(fixture.patchesPath), undefined)
})

test('regenerates native transport routes when a complete rebuild adds or removes lazy chunks', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createRebuildOptions(), 'disk')
    context.after(fixture.close)
    const transportPath = path.join(fixture.outDir, 'common/vpt-transport.js')
    assert.doesNotMatch(await readFile(transportPath, 'utf8'), /require\.async/)
    const initialAppStyle = await readFile(fixture.appStylePath, 'utf8')

    await writeFile(path.join(path.dirname(fixture.pagePath), 'lazy-feature.ts'), 'console.log("lazy feature loaded")')
    await saveWatchedSource(fixture.pagePath, `${renderPage('added lazy route')}\nvoid import('./lazy-feature')`)
    // Disk reads can observe a partial asset write; inspect routes only after the transport's closing delimiter.
    const added = await waitForFile(
        transportPath,
        (code) => code.endsWith('};') && code.includes('lazy-feature.js'),
        maximumWaitAttempts
    )
    assert.match(added, /require\.async\("\.\.\/sub\/p_[a-f0-9]{8}\/common\/lazy-feature\.js"\)/)
    assert.doesNotMatch(added, /registerModule|case ["']common\/vpt-transport\.js/)
    // The transport is intermediate output. Await both host publication and engine completion: onOutput admits the host's
    // asynchronous writes before the native build has finished. This test changes routes between builds, not during a build.
    await waitForFile(fixture.appStylePath, (source) => source !== initialAppStyle, maximumWaitAttempts)
    const engine = fixture.bundledDev._devEngine
    assert.ok(engine)
    await engine.ensureCurrentBuildFinish()

    await saveWatchedSource(fixture.pagePath, renderPage('removed lazy route'))
    const removed = await waitForFile(
        transportPath,
        (code) => code.endsWith('};') && !code.includes('lazy-feature.js'),
        maximumWaitAttempts
    )
    assert.doesNotMatch(removed, /require\.async/)
})

test('prints physical project paths without compromising later patch publication', async (context) => {
    // This mutable list captures the physical DevTools project banner.
    const infos: string[] = []
    const logger = createLogger('silent')
    logger.info = (message) => {
        infos.push(message)
    }
    const fixture = await startDevFixture(logger, '0.0.0.0', createOptions(), 'memory')
    context.after(fixture.close)
    const info = parseHmrInfo(
        await waitForFile(fixture.infoPath, (source) => source.includes('buildId'), maximumWaitAttempts)
    )

    assert.match(info.endpoint, /^ws:\/\/127\.0\.0\.1:/)
    fixture.server.printUrls()
    assert.match(stripVTControlCharacters(infos.join('\n')), /Mini Program project.*\.\/dist/)
    // Temporarily vary only the presentation path to exercise root and parent-relative DevTools banners.
    const originalOutDir = fixture.server.config.build.outDir
    const originalConfigFile = fixture.server.config.configFile
    Reflect.set(fixture.server.config, 'configFile', path.join(fixture.server.config.root, 'vite.config.ts'))
    fixture.server.printUrls()
    Reflect.set(fixture.server.config, 'configFile', originalConfigFile)
    fixture.server.config.build.outDir = fixture.server.config.root
    fixture.server.printUrls()
    fixture.server.config.build.outDir = path.dirname(fixture.server.config.root)
    fixture.server.printUrls()
    fixture.server.config.build.outDir = originalOutDir
    const devToolsOutput = stripVTControlCharacters(infos.join('\n'))
    assert.match(devToolsOutput, /Mini Program project.*: \./)
    assert.match(devToolsOutput, /Mini Program project.*: \.\./)

    await saveWatchedSource(fixture.pagePath, renderPage('healthy generation after invalid control traffic'))
    const patches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('healthy generation after invalid control traffic'),
        maximumWaitAttempts
    )
    assert.match(patches, /healthy generation after invalid control traffic/)
})

test('preserves live files and directory identities across patches and recovery builds', async (context) => {
    const fixture = await startDevFixture(createLogger('silent'), '127.0.0.1', createOptions(), 'disk')
    context.after(fixture.close)
    const initialInfoSource = await waitForFile(
        fixture.infoPath,
        (source) => source.includes('buildId'),
        maximumWaitAttempts
    )
    const initialInfo = parseHmrInfo(initialInfoSource)
    await waitForFile(fixture.appStylePath, (source) => source.includes(initialInfo.buildId), maximumWaitAttempts)
    const obsoleteDirectory = path.join(fixture.outDir, 'obsolete/nested')
    await mkdir(obsoleteDirectory, { recursive: true })
    const directoryInode = (await stat(obsoleteDirectory)).ino
    const obsoleteFile = path.join(obsoleteDirectory, 'old.js')
    await writeFile(obsoleteFile, 'live session file')
    const initialFiles = (await readdir(fixture.outDir, { recursive: true })).sort()
    assert.ok(initialFiles.includes(path.join('common', 'bootstrap.js')), JSON.stringify(initialFiles))
    assert.ok(initialFiles.includes(path.join('common', 'vpt-transport.js')), JSON.stringify(initialFiles))
    assert.ok(initialFiles.includes(path.join('common', 'vpt-global.js')), JSON.stringify(initialFiles))

    await saveWatchedSource(fixture.pagePath, renderPage('changed before complete build'))
    await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('changed before complete build'),
        maximumWaitAttempts
    )
    assert.equal(await readFile(obsoleteFile, 'utf8'), 'live session file', 'Patches must not clean output')
    assert.ok((await readFile(fixture.appStylePath, 'utf8')).includes(initialInfo.buildId))
    await fixture.sendReport(initialInfo, {
        buildId: initialInfo.buildId,
        kind: 'rebuild',
        reason: 'verify stable physical paths'
    })
    const nextInfo = parseHmrInfo(
        await waitForFile(fixture.infoPath, (source) => source !== initialInfoSource, maximumWaitAttempts)
    )
    await waitForFile(fixture.appStylePath, (source) => source.includes(nextInfo.buildId), maximumWaitAttempts)
    assert.deepEqual((await readdir(fixture.outDir, { recursive: true })).sort(), initialFiles)
    assert.equal((await stat(obsoleteDirectory)).ino, directoryInode)
    assert.equal(await readFile(obsoleteFile, 'utf8'), 'live session file')
    await waitForJavaScriptOutput(fixture, 'changed before complete build', maximumWaitAttempts)
})

test('rotates build identity on a current rebuild report and rejects delayed old-session reports', async (context) => {
    // Capture the host's rebuild decisions independently of WebSocket receipt.
    const infos: string[] = []
    const logger = createLogger('error')
    logger.info = (message) => {
        infos.push(message)
    }
    const fixture = await startDevFixture(logger, '127.0.0.1', createOptions(), 'memory', undefined, {
        'src/pages/home/index.tsx': renderPage('rebuild generation 0')
    })
    context.after(fixture.close)

    const initialInfoSource = await waitForFile(
        fixture.infoPath,
        (source) => source.includes('buildId'),
        maximumWaitAttempts
    )
    const initialInfo = parseHmrInfo(initialInfoSource)
    const initialAppStyle = await waitForFile(
        fixture.appStylePath,
        (source) => source.includes(initialInfo.buildId),
        maximumWaitAttempts
    )

    await fixture.sendReport(initialInfo, {
        buildId: 'stale-build',
        kind: 'rebuild',
        reason: 'must be ignored'
    })
    assert.equal(await readFile(fixture.infoPath, 'utf8'), initialInfoSource)
    assert.doesNotMatch(infos.join('\n'), /must be ignored/)

    await fixture.sendReport(initialInfo, {
        buildId: initialInfo.buildId,
        kind: 'rebuild',
        reason: 'runtime graph lost its boundary'
    })

    const nextInfoSource = await waitForFile(
        fixture.infoPath,
        (source) => source !== initialInfoSource,
        maximumWaitAttempts
    )
    const nextInfo = parseHmrInfo(nextInfoSource)
    const nextAppStyle = await waitForFile(
        fixture.appStylePath,
        (source) => source.includes(nextInfo.buildId),
        maximumWaitAttempts
    )

    assert.notEqual(nextInfo.buildId, initialInfo.buildId)
    assert.notEqual(nextAppStyle, initialAppStyle)
    assert.match(infos.join('\n'), /wx full rebuild required: runtime graph lost its boundary/)
    assert.equal(await readFile(fixture.patchesPath, 'utf8'), 'module.exports = undefined;\n')
    const engine = fixture.bundledDev._devEngine
    assert.ok(engine)
    await engine.ensureCurrentBuildFinish()

    await saveWatchedSource(fixture.pagePath, renderPage('rebuild generation 1'))
    const firstPatches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('rebuild generation 1'),
        maximumWaitAttempts
    )
    assert.match(firstPatches, new RegExp(`buildId: ${JSON.stringify(nextInfo.buildId)}`))

    await fixture.sendReport(nextInfo, {
        buildId: initialInfo.buildId,
        kind: 'applied',
        seq: Number.MAX_SAFE_INTEGER
    })

    await saveWatchedSource(fixture.pagePath, renderPage('rebuild generation 2'))
    const secondPatches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('rebuild generation 2'),
        maximumWaitAttempts
    )
    assert.equal(patchFrontier(secondPatches, patchFrontier(firstPatches, 0)), 2)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), nextInfoSource)
})

test('reports a failed physical patch transaction through the serialized host boundary', async (context) => {
    // This mutable journal captures the host-action failure after the initial build is already healthy.
    const errors: string[] = []
    const logger = createLogger('silent')
    logger.error = (message) => {
        errors.push(message)
    }
    const fixture = await startDevFixture(logger, '127.0.0.1', createOptions(), 'memory')
    context.after(fixture.close)
    await waitForFile(fixture.infoPath, (source) => source.includes('buildId'), maximumWaitAttempts)
    const hmrDirectory = path.dirname(fixture.infoPath)

    await rm(hmrDirectory, { force: true, recursive: true })
    await writeFile(hmrDirectory, 'blocks atomic HMR publication')
    await saveWatchedSource(fixture.pagePath, renderPage('physical publication failure'))
    await waitForCondition(
        () => errors.some((message) => message.includes('[vpt] wx HMR publish failed')),
        maximumWaitAttempts
    )

    await rm(hmrDirectory, { force: true })
    await mkdir(hmrDirectory, { recursive: true })
})

test('recovers a republished Page capsule without invalidating the native shell', async (context) => {
    // Rolldown includes watched transform dependencies in the changed set and retries them after a failed scan.
    // Register the Page source as a capsule dependency to make the observed recovery path deterministic.
    const errors: string[] = []
    const logger = createLogger('silent')
    logger.error = (message) => {
        errors.push(message)
    }
    const fixture = await startDevFixture(
        logger,
        '127.0.0.1',
        createOptions(),
        'memory',
        undefined,
        { 'src/pages/home/index.tsx': renderPage('capsule generation 0') },
        undefined,
        true
    )
    context.after(fixture.close)

    const initialInfoSource = await waitForFile(
        fixture.infoPath,
        (source) => source.includes('buildId'),
        maximumWaitAttempts
    )
    // With the same watched dependency, a healthy edit leaves the capsule's output unchanged; Rolldown suppresses it.
    await saveWatchedSource(fixture.pagePath, renderPage('capsule generation 1'))
    const healthyPatches = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('capsule generation 1'),
        maximumWaitAttempts
    )
    assert.doesNotMatch(healthyPatches, /changedIds: \[[^\]]*"[^"]*src\/runtime\/mini\/capsule\/page\.ts\?route=/)

    // A failed partial scan retains the old graph and queues the affected modules for retry.
    const invalid = renderPage('capsule generation 2').replace('</View>', '</Text>')
    await saveWatchedSource(fixture.pagePath, invalid)
    await waitForCondition(
        () => errors.some((message) => message.includes('[vpt] wx HMR update failed')),
        maximumWaitAttempts
    )

    assert.equal(await readFile(fixture.patchesPath, 'utf8'), healthyPatches)
    await saveWatchedSource(fixture.pagePath, renderPage('capsule generation 3'))
    const recoveredPatch = await waitForFile(
        fixture.patchesPath,
        (source) => source.includes('capsule generation 3'),
        maximumWaitAttempts
    )

    assert.match(
        recoveredPatch,
        /changedIds: \[[^\]]*"[^"]*src\/runtime\/mini\/capsule\/page\.ts\?route=pages%2Fhome%2Findex"/
    )
    assert.match(
        recoveredPatch,
        /registerFactory\("[^"]*src\/runtime\/mini\/capsule\/page\.ts\?route=pages%2Fhome%2Findex"/
    )
    assert.match(recoveredPatch, /hot_page\.accept\(\)/)
    assert.doesNotMatch(recoveredPatch, /registerFactory\("[^"]*src\/runtime\/mini\/native\/page\.ts/)
    assert.equal(await readFile(fixture.infoPath, 'utf8'), initialInfoSource)
})
