import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile, stat, writeFile } from 'node:fs/promises'
import path from 'node:path'
import type { DevToolsHarness } from './devtools-harness.ts'
import { isRecord, waitFor } from './devtools-harness.ts'
import { type HmrEditProfile, publishHmrEdits } from './publish-hmr-edits.ts'

export type DevToolsCase = 'all' | 'burst' | 'inactive-page' | 'rebuild' | 'recovery' | 'restart'

type HmrInfo = Readonly<{
    buildId: string
    endpoint: string
}>

const runtimeReportEvent = 'vpt:mini-hmr:report'

const burstProfile: HmrEditProfile = {
    intervalMilliseconds: readPositiveInteger('VPT_HMR_STRESS_INTERVAL_MS', 8),
    updateCount: readPositiveInteger('VPT_HMR_STRESS_UPDATES', 30)
}
const postRecoveryProfile: HmrEditProfile = {
    intervalMilliseconds: 40,
    updateCount: 1
}

/** Runs a named case; `all` reuses one compiled disposable project to keep the complete suite quick. */
export async function runDevToolsCase(caseName: DevToolsCase, harness: DevToolsHarness): Promise<void> {
    const cases: Readonly<Record<Exclude<DevToolsCase, 'all'>, () => Promise<void>>> = {
        burst: () => testStateRetention('burst', burstProfile, harness),
        'inactive-page': () => testInactivePage(harness),
        rebuild: () => testRuntimeRebuild(harness),
        recovery: () => testSyntaxRecovery(harness),
        restart: () => testServerRestart(harness)
    }
    await waitForRuntimeStartup(harness)
    await assertPageInitialization(harness)
    if (caseName === 'all') {
        // Run the inactive-page case before any navigation can mount either secondary route in this App generation.
        for (const selected of ['inactive-page', 'burst', 'rebuild', 'recovery', 'restart'] as const) {
            console.log(`[hmr-devtools] case: ${selected}`)
            await waitForRuntimeStartup(harness)
            await cases[selected]()
        }
        return
    }
    await cases[caseName]()
}

async function testInactivePage(harness: DevToolsHarness): Promise<void> {
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const { buildId } = await readHmrInfo(infoPath)
    await testInactivePageOnly(harness)
    assert.equal((await readHmrInfo(infoPath)).buildId, buildId)
    await testInactiveSharedComponent(harness)
    assert.equal((await readHmrInfo(infoPath)).buildId, buildId)
}

async function testInactiveSharedComponent(harness: DevToolsHarness): Promise<void> {
    const sourcePath = path.join(harness.root, 'src/components/stress-dashboard.tsx')
    const originalSource = await readFile(sourcePath, 'utf8')
    const generationPattern = /const sharedGeneration = '[^']*'/
    assert.match(originalSource, generationPattern)
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const appStylePath = path.join(harness.outDir, 'app.wxss')
    const build = await readHmrInfo(infoPath)
    const appStyle = await readFile(appStylePath, 'utf8')
    const rebuildsBefore = await countLog(harness.serverLogPath, 'wx full rebuild required')

    await assertCurrentRoute('pages/index/index', harness)
    assert.equal((await harness.readPageStack()).length, 1, 'Page C must not be mounted before the shared edit')
    await setPageState('inactive-page-shared-primary', harness)

    console.log('[hmr-devtools] inactive-page: editing the shared component before Page C is mounted')
    await writeFile(
        sourcePath,
        originalSource.replace(generationPattern, "const sharedGeneration = 'inactive-page-latest'")
    )
    try {
        await waitForSharedGeneration('inactive-page-latest', harness)
        await assertPageState('inactive-page-shared-primary', harness)
        assert.equal((await readHmrInfo(infoPath)).buildId, build.buildId)
        assert.equal(await readFile(appStylePath, 'utf8'), appStyle)

        await harness.navigate('navigateTo', '/pages/shared/index')
        await assertCurrentRoute('pages/shared/index', harness)
        await waitForSharedGeneration('inactive-page-latest', harness)
        assert.equal(await harness.readElement('#stress-input', 'value'), 'seed-000')
        assert.equal((await readHmrInfo(infoPath)).buildId, build.buildId)
        assert.equal(await countLog(harness.serverLogPath, 'wx full rebuild required'), rebuildsBefore)
        assert.equal(await readFile(appStylePath, 'utf8'), appStyle, 'A full reload must not mask an inactive Page')
        await assertCleanConsole(harness)
        console.log('[hmr-devtools] inactive-page: Page C first rendered the updated shared component')
    } finally {
        await writeFile(sourcePath, originalSource)
    }

    await waitForSharedGeneration('baseline', harness)
    await harness.navigate('navigateBack', undefined)
    await assertCurrentRoute('pages/index/index', harness)
    await assertPageState('inactive-page-shared-primary', harness)
}

async function testInactivePageOnly(harness: DevToolsHarness): Promise<void> {
    const sourcePath = path.join(harness.root, 'src/pages/mirror/index.tsx')
    const originalSource = await readFile(sourcePath, 'utf8')
    const previousTitle = 'Mirror tree'
    const updatedTitle = 'Mirror tree after inactive edit'
    assert.ok(originalSource.includes(previousTitle))
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const appStylePath = path.join(harness.outDir, 'app.wxss')
    const build = await readHmrInfo(infoPath)
    const appStyle = await readFile(appStylePath, 'utf8')
    const rebuildsBefore = await countLog(harness.serverLogPath, 'wx full rebuild required')
    const appliedBefore = await countLog(harness.serverLogPath, '[hmr-stress] patch applied')

    await assertCurrentRoute('pages/index/index', harness)
    assert.equal((await harness.readPageStack()).length, 1, 'Page B must not be mounted before its edit')
    await setPageState('inactive-page-only-primary', harness)
    console.log('[hmr-devtools] inactive-page: editing only the never-mounted Page B')
    await writeFile(sourcePath, originalSource.replace(previousTitle, updatedTitle))
    try {
        if (process.env.VPT_HMR_MODE === 'interpreter') {
            await waitFor(
                async () => (await countLog(harness.serverLogPath, '[hmr-stress] patch applied')) > appliedBefore,
                6_000,
                100
            )
        } else {
            await waitFor(
                async () =>
                    (await readFile(path.join(harness.outDir, 'hmr/patches.js'), 'utf8')).includes(updatedTitle),
                6_000,
                100
            )
        }
        await assertPageState('inactive-page-only-primary', harness)
        assert.equal((await harness.readPageStack()).length, 1)
        assert.equal((await readHmrInfo(infoPath)).buildId, build.buildId)
        assert.equal(await readFile(appStylePath, 'utf8'), appStyle)

        await harness.navigate('navigateTo', '/pages/mirror/index')
        await assertCurrentRoute('pages/mirror/index', harness)
        await waitFor(async () => (await harness.readElement('.stress-title', 'text')) === updatedTitle, 6_000, 100)
        assert.equal((await readHmrInfo(infoPath)).buildId, build.buildId)
        assert.equal(await countLog(harness.serverLogPath, 'wx full rebuild required'), rebuildsBefore)
        assert.equal(await readFile(appStylePath, 'utf8'), appStyle, 'A full reload must not mask an inactive Page')
        await assertCleanConsole(harness)
        console.log('[hmr-devtools] inactive-page: Page B first rendered its edited source')
    } finally {
        await writeFile(sourcePath, originalSource)
    }

    await waitFor(async () => (await harness.readElement('.stress-title', 'text')) === previousTitle, 6_000, 100)
    await harness.navigate('navigateBack', undefined)
    await assertCurrentRoute('pages/index/index', harness)
    await assertPageState('inactive-page-only-primary', harness)
}

async function testStateRetention(name: string, profile: HmrEditProfile, harness: DevToolsHarness): Promise<void> {
    const primaryValue = `${name}-primary`
    const mirrorValue = `${name}-mirror`
    await setPageState(primaryValue, harness)
    await harness.navigate('navigateTo', '/pages/mirror/index')
    await assertCurrentRoute('pages/mirror/index', harness)
    await setPageState(mirrorValue, harness)
    await assertPageInitialization(harness)

    await publishHmrEdits(harness.markerPath, profile, (marker) => waitForMarker(marker, harness))
    await assertAppProjectionBaseline(harness)
    const restoredMarkerSource = await readFile(harness.markerPath, 'utf8')
    assert.match(restoredMarkerSource, /hmrMarker = 'baseline'/)
    assert.match(restoredMarkerSource, /appOutletFirst = true/)
    await assertPageState(mirrorValue, harness)
    // A stale native tree can still display retained values while its input events no longer reach React.
    await setPageState(`${mirrorValue}-updated`, harness)
    await assertPageState(`${mirrorValue}-updated`, harness)
    const stack = await harness.readPageStack()
    assert.equal(stack.length, 2)
    await assertCleanConsole(harness)

    await harness.navigate('navigateBack', undefined)
    await assertCurrentRoute('pages/index/index', harness)
    await assertPageState(primaryValue, harness)
    await setPageState(`${primaryValue}-updated`, harness)
    await assertPageState(`${primaryValue}-updated`, harness)
}

async function testRuntimeRebuild(harness: DevToolsHarness): Promise<void> {
    const rounds = readPositiveInteger('VPT_HMR_REBUILD_ROUNDS', 1)
    const reportsPerRound = readPositiveInteger('VPT_HMR_REPORTS_PER_ROUND', 100)
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const rebuildLogsBefore = await countLog(harness.serverLogPath, 'wx full rebuild required')

    for (let round = 1; round <= rounds; round++) {
        const before = await readHmrInfo(infoPath)
        const previousState = `before-rebuild-${round}`
        await setPageState(previousState, harness)
        await assertPageState(previousState, harness)
        await sendReportStorm(before, round, reportsPerRound)
        await waitFor(async () => (await readHmrInfo(infoPath)).buildId !== before.buildId, 6_000, 20)
        await assertWxss(harness.outDir)
        await waitForRuntimeStartup(harness)
        // Metadata is written before DevTools reloads. Baseline text alone can still belong to the old Page.
        await waitFor(async () => (await harness.readElement('#stress-input', 'value')) === 'seed-000', 12_000, 100)
    }

    assert.equal((await countLog(harness.serverLogPath, 'wx full rebuild required')) - rebuildLogsBefore, rounds)
    await waitForBaselineMarker(harness)
    await assertCleanConsole(harness)
}

async function testSyntaxRecovery(harness: DevToolsHarness): Promise<void> {
    const originalSource = await readFile(harness.markerPath, 'utf8')
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const buildFailuresBefore = await countLog(harness.serverLogPath, 'wx dev build failed')
    const hmrFailuresBefore = await countLog(harness.serverLogPath, 'wx HMR update failed')
    const before = await readHmrInfo(infoPath)
    await setPageState('syntax-retained', harness)

    await writeFile(harness.markerPath, 'export const hmrMarker = ;\n')
    try {
        await waitFor(
            async () => (await countLog(harness.serverLogPath, 'wx HMR update failed')) > hmrFailuresBefore,
            5_000,
            20
        )
        // Invalid editor contents carry no patch and must leave both the build identity and live Page runtime state untouched.
        assert.equal((await readHmrInfo(infoPath)).buildId, before.buildId)
        await assertPageState('syntax-retained', harness)
    } finally {
        await writeFile(harness.markerPath, originalSource)
    }

    // One rendered update after the corrected save proves recovery; the separate burst case exercises repeated delivery.
    await publishHmrEdits(harness.markerPath, postRecoveryProfile, (marker) => waitForMarker(marker, harness))
    assert.equal((await readHmrInfo(infoPath)).buildId, before.buildId)
    await assertAppProjectionBaseline(harness)
    await assertPageState('syntax-retained', harness)
    await assertWxss(harness.outDir)
    assert.equal(await countLog(harness.serverLogPath, 'wx dev build failed'), buildFailuresBefore)
    await assertCleanConsole(harness)
}

async function testServerRestart(harness: DevToolsHarness): Promise<void> {
    const originalSource = await readFile(harness.markerPath, 'utf8')
    const markerPattern = /export const hmrMarker = '[^']*'/
    assert.match(originalSource, markerPattern)
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const appStylePath = path.join(harness.outDir, 'app.wxss')
    const obsoletePath = path.join(harness.outDir, 'obsolete-restart-output.txt')
    const projectConfigPaths = ['project.config.json', 'project.private.config.json'].map((fileName) =>
        path.join(harness.outDir, fileName)
    )
    const publishMarker = async (marker: string) => {
        console.log(`[hmr-devtools] restart: waiting for rendered marker:${marker}`)
        await writeFile(
            harness.markerPath,
            originalSource.replace(markerPattern, `export const hmrMarker = '${marker}'`)
        )
        await waitForMarker(marker, harness)
        console.log(`[hmr-devtools] restart: rendered marker:${marker}`)
    }

    try {
        // Establish working native patch delivery before testing a restart of the same open project.
        await setPageState('restart-before', harness)
        await publishMarker('restart-before')
        await assertPageState('restart-before', harness)
        const before = await readHmrInfo(infoPath)
        await writeFile(obsoletePath, 'obsolete output from the previous server')

        console.log('[hmr-devtools] restart: replacing Vite process without reopening or compiling DevTools')
        // This mutable observation spans the delayed replacement build; a final existence check could miss deletion/recreation.
        let projectConfigMissing = false
        const configMonitor = setInterval(() => {
            projectConfigMissing ||= projectConfigPaths.some((fileName) => !existsSync(fileName))
        }, 1)
        try {
            await harness.restartServer()
        } finally {
            clearInterval(configMonitor)
        }
        assert.equal(projectConfigMissing, false, 'Restart cleanup must retain both DevTools project config files')
        // Cleanup intentionally removes HMR metadata until the replacement output is ready.
        await waitFor(
            async () => {
                try {
                    return (await readHmrInfo(infoPath)).buildId !== before.buildId
                } catch (error) {
                    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
                        return false
                    }
                    throw error
                }
            },
            6_000,
            20
        )
        await assert.rejects(stat(obsoletePath), { code: 'ENOENT' })
        // Do not query the destroyed automator context or edit before the replacement App opens its socket.
        const restarted = await waitForRuntimeStartup(harness)
        // Refresh the automator's page context after the App reload before querying an element from the new Page.
        await waitFor(
            async () =>
                (await harness.readCurrentPage()).path === 'pages/index/index' &&
                (await harness.readElement('#stress-input', 'value')) === 'seed-000',
            40_000,
            100
        )
        await waitForMarker('restart-before', harness)
        const appStyle = await readFile(appStylePath, 'utf8')
        assert.ok(appStyle.includes(restarted.buildId))
        console.log('[hmr-devtools] restart: new baseline loaded; obsolete output removed')

        await setPageState('restart-retained', harness)
        for (const marker of ['restart-after-1', 'restart-after-2']) {
            await publishMarker(marker)
            await assertPageState('restart-retained', harness)
            assert.equal((await readHmrInfo(infoPath)).buildId, restarted.buildId)
            assert.equal(await readFile(appStylePath, 'utf8'), appStyle, 'A full reload must not mask broken HMR')
        }
        await assertCleanConsole(harness)
    } finally {
        await writeFile(harness.markerPath, originalSource)
    }
}

async function waitForRuntimeStartup(harness: DevToolsHarness): Promise<HmrInfo> {
    const info = await readHmrInfo(path.join(harness.outDir, 'hmr/info.js'))
    await waitFor(
        async () =>
            (await readFile(harness.serverLogPath, 'utf8')).includes(`[hmr-stress] runtime ready ${info.buildId}`),
        12_000,
        100
    )
    return info
}

async function sendReportStorm(info: HmrInfo, round: number, reportCount: number): Promise<void> {
    const rebuildIndex = Math.floor(reportCount / 2)
    const reports = Array.from({ length: reportCount }, (_, index) =>
        index === rebuildIndex
            ? { kind: 'rebuild', buildId: info.buildId, reason: `automated-storm-${round}` }
            : { kind: 'applied', buildId: info.buildId, seq: reportCount - index }
    )
    const socket = await openReportSocket(info.endpoint)
    for (const report of reports) {
        socket.send(JSON.stringify({ type: 'custom', event: runtimeReportEvent, data: report }))
    }
    await waitFor(() => socket.bufferedAmount === 0, 1_000, 5)
    socket.close()
}

async function openReportSocket(endpoint: string): Promise<WebSocket> {
    const socket = new WebSocket(endpoint, ['vite-hmr'])
    await new Promise<void>((resolve, reject) => {
        socket.addEventListener('open', () => resolve(), { once: true })
        socket.addEventListener('error', () => reject(new Error('HMR report socket failed to open')), { once: true })
    })
    return socket
}

async function readHmrInfo(infoPath: string): Promise<HmrInfo> {
    const source = await readFile(infoPath, 'utf8')
    const serialized = source.match(/Object\.freeze\((.*)\);/)?.[1]
    const value: unknown = serialized ? JSON.parse(serialized) : undefined
    if (!isRecord(value) || typeof value.buildId !== 'string' || typeof value.endpoint !== 'string') {
        throw new Error(`Invalid HMR info: ${source}`)
    }
    return { buildId: value.buildId, endpoint: value.endpoint }
}

async function assertCurrentRoute(expectedPath: string, harness: DevToolsHarness): Promise<void> {
    const currentPage = await harness.readCurrentPage()
    assert.equal(currentPage.path, expectedPath)
}

async function setPageState(value: string, harness: DevToolsHarness): Promise<void> {
    await harness.inputElement('#stress-input', value)
}

async function assertPageState(value: string, harness: DevToolsHarness): Promise<void> {
    assert.equal(await harness.readElement('#stress-input', 'value'), value)
}

async function waitForBaselineMarker(harness: DevToolsHarness): Promise<void> {
    await waitForMarker('baseline', harness)
}

async function waitForSharedGeneration(generation: string, harness: DevToolsHarness): Promise<void> {
    await waitFor(
        async () => (await harness.readElement('#shared-generation', 'text')) === `shared:${generation}`,
        6_000,
        100
    )
}

async function waitForMarker(marker: string, harness: DevToolsHarness): Promise<void> {
    await waitFor(async () => (await harness.readElement('#hmr-status', 'text')) === `marker:${marker}`, 6_000, 100)
}

async function assertPageInitialization(harness: DevToolsHarness): Promise<void> {
    await waitForBaselineMarker(harness)
    // An app-level compiler flag or successful HMR alone does not prove native data factories execute.
    assert.deepEqual(await harness.readPageInitialization(), {
        renderer: 'webview',
        glassEasel: true,
        dataFactoryRan: process.env.VPT_HMR_PRERENDER === '1',
        appNodeName: 'vpt_fragment'
    })
    await assertAppProjectionBaseline(harness)
}

async function assertAppProjectionBaseline(harness: DevToolsHarness): Promise<void> {
    const appText = await harness.readElement('comp', 'text')
    assert.match(appText, /App marker: baseline/)
    assert.match(appText, /App outlet: first/)
}

async function assertCleanConsole(harness: DevToolsHarness): Promise<void> {
    assert.equal(await harness.readConsoleErrors(), '')
}

async function assertWxss(outDir: string): Promise<void> {
    assert.equal((await stat(path.join(outDir, 'assets/global.wxss'))).size > 0, true)
}

async function countLog(logPath: string, text: string): Promise<number> {
    return (await readFile(logPath, 'utf8')).split(text).length - 1
}

function readPositiveInteger(name: string, fallback: number): number {
    const value = Number(process.env[name] ?? fallback)
    if (!Number.isSafeInteger(value) || value <= 0) {
        throw new Error(`${name} must be a positive integer`)
    }
    return value
}
