import assert from 'node:assert/strict'
import test from 'node:test'
import type { ElementType } from 'react'
import type { DevRuntime } from 'rolldown/experimental/runtime'
import { type HmrInfo, runtimeChangeEvent, runtimeControlEvent, runtimeReportEvent } from '../../hmr-protocol.ts'
import type { MiniSocketTask } from '../../mini-hmr-runtime.ts'

type TestHotContext = Readonly<{
    accept: (callback?: (moduleExports: unknown) => void) => void
    dispose: (callback: () => void) => void
    invalidate: (reason?: string) => never
    prune: (callback?: () => void) => void
    runAccept: (moduleExports: unknown) => void
}>

type TestPatch = Readonly<{
    seq: number
    changedIds: string[]
    factory: (runtime: TestRuntime) => void
}>

type TestRuntime = DevRuntime &
    Readonly<{
        createModuleHotContext: (moduleId: string) => TestHotContext
        moduleHotContexts: ReadonlyMap<string, TestHotContext>
        initialize: (info: HmrInfo) => void
        applyPatches: (payload: { buildId: string; patches: TestPatch[] } | undefined) => void
        resolvePageComponent: (moduleId: string, baseline: ElementType) => ElementType
        sendReport: (data: Record<string, unknown>) => void
        stopSocket: (reason: string) => void
    }>

type CapturedSocketMessage = Readonly<{
    type: 'custom'
    event: string
    data: unknown
}>

type TestHarness = Readonly<{
    openSocket: () => void
    closeSocket: (details?: unknown) => void
    failSocket: (details?: unknown) => void
    emitSocketMessage: (data: string | ArrayBuffer) => void
    messages: CapturedSocketMessage[]
    closed: Array<Readonly<{ code: number; reason: string }>>
    reports: unknown[]
    runtime: TestRuntime
}>

// Mutable only to give every dynamic import an independent module identity and therefore a fresh runtime singleton.
let runtimeId = 0

/** Creates one isolated runtime and captures only its metadata reports. */
async function createConnectingTestHarness(): Promise<TestHarness> {
    // These mutable values capture socket output and the native message callback registered by one runtime.
    const reports: unknown[] = []
    const messages: CapturedSocketMessage[] = []
    const closed: Array<Readonly<{ code: number; reason: string }>> = []
    let receiveSocketMessage = (_result: Readonly<{ data: string | ArrayBuffer }>) => {}
    // Native lifecycle callbacks remain under test control so sends before OPEN fail like DevTools.
    let opened = false
    let onOpen = () => {}
    let onClose = (_details?: unknown) => {}
    let onError = (_details?: unknown) => {}
    const socket: MiniSocketTask = {
        onOpen(listener) {
            onOpen = listener
        },
        onClose(listener) {
            onClose = listener
        },
        onError(listener) {
            onError = listener
        },
        send(options) {
            assert.ok(opened, 'SocketTask.readyState is not OPEN')
            const envelope = JSON.parse(String(options.data)) as CapturedSocketMessage
            messages.push(envelope)
            if (envelope.event === runtimeReportEvent) {
                reports.push(envelope.data)
            }
        },
        close(options) {
            assert.ok(opened)
            closed.push(options)
            opened = false
            // Do not emit onClose: the runtime must stop immediately, not wait for the native callback.
        },
        onMessage(listener) {
            receiveSocketMessage = listener
        }
    }
    Object.assign(globalThis, {
        wx: {
            connectSocket(): MiniSocketTask {
                return socket
            }
        }
    })

    const runtime = await importTestRuntime()
    runtime.initialize({
        buildId: 'build',
        endpoint: 'ws://localhost/hmr',
        generation: 0,
        pages: { ids: ['unopened'], nums: [3], epoch: 7 }
    })
    return {
        openSocket() {
            opened = true
            onOpen()
        },
        closeSocket(details) {
            opened = false
            onClose(details)
        },
        failSocket(details) {
            opened = false
            onError(details)
        },
        emitSocketMessage(data) {
            receiveSocketMessage({ data: data })
        },
        messages: messages,
        closed: closed,
        reports: reports,
        runtime: runtime
    }
}

async function createTestHarness(): Promise<TestHarness> {
    const harness = await createConnectingTestHarness()
    harness.openSocket()
    // Existing graph tests observe application reports only; startup has its own lifecycle regressions below.
    harness.messages.length = 0
    harness.reports.length = 0
    return harness
}

test('WX DevTools keeps the mounted glass-easel receiver only for its owning VPT route and webview', async (context) => {
    const route = 'pages/home/index'
    const path = `${route}?$vptPage=AA`
    const glassEasel = { groupUpdates() {} }
    const receivers = [
        { ...glassEasel, $taroPath: path },
        { ...glassEasel, $taroPath: `${route}?native=1` },
        { $taroPath: path },
        glassEasel
    ]
    const update = context.mock.fn((_route: string, _webviewId: number) => {})
    const engine = Object.freeze({
        getPageByWebviewId: (id: number) => receivers[id] ?? null,
        hotUpdatePage: update
    })
    // Model the App-local service slot: DevTools reads it after executing the Page's patch banner.
    const service = { __appServiceEngine__: engine }
    Reflect.set(globalThis, '__global', { WAServiceGlobal: service })
    context.after(() => {
        Reflect.deleteProperty(globalThis, '__global')
    })

    await importTestRuntime()
    assert.equal(service.__appServiceEngine__, engine, 'rebuild mode only loads the runtime')
    await createTestHarness()
    const active = service.__appServiceEngine__
    assert.equal(active.getPageByWebviewId(0), receivers[0])
    active.hotUpdatePage(route, 0)
    assert.equal(update.mock.callCount(), 0)

    active.hotUpdatePage('pages/other/index', 0)
    for (const id of [1, 2, 3, 4]) {
        active.hotUpdatePage(route, id)
    }
    assert.deepEqual(
        update.mock.calls.map((call) => call.arguments),
        [
            ['pages/other/index', 0],
            [route, 1],
            [route, 2],
            [route, 3],
            [route, 4]
        ]
    )
    for (const call of update.mock.calls) {
        assert.equal(call.this, engine)
    }
})

test('Compile with a pruned patch suffix synchronizes without applying or sending before OPEN', async (context) => {
    const warn = context.mock.method(console, 'warn', () => {})
    const { runtime, reports, openSocket } = await createConnectingTestHarness()
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 2,
                changedIds: ['page'],
                factory() {
                    assert.fail('Incomplete history must not execute')
                }
            }
        ]
    })
    assert.deepEqual(reports, [])
    assert.equal(warn.mock.callCount(), 0)
    openSocket()
    assert.deepEqual(reports, [{ buildId: 'build', kind: 'startup' }])
})

test('startup announces the build without executing or queuing pre-OPEN Page patches', async () => {
    const { runtime, reports, openSocket } = await createConnectingTestHarness()
    for (const seq of [1, 2]) {
        runtime.applyPatches({
            buildId: 'build',
            patches: [
                {
                    seq,
                    changedIds: [],
                    factory() {
                        assert.fail('Startup must not replay patch history')
                    }
                }
            ]
        })
    }
    assert.deepEqual(reports, [])
    openSocket()
    assert.deepEqual(reports, [{ buildId: 'build', kind: 'startup' }])
})

test('reports patch failure before closing the socket and stops subsequent installation', async (context) => {
    const warn = context.mock.method(console, 'warn', () => {})
    const { runtime, reports, closed, closeSocket, failSocket } = await createTestHarness()
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: [],
                factory() {
                    throw new Error('broken factory')
                }
            }
        ]
    })
    const laterPayload = {
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: [],
                factory() {
                    assert.fail('Failed runtime instances must not install further patches')
                }
            }
        ]
    }
    runtime.applyPatches(laterPayload)
    assert.deepEqual(reports, [{ buildId: 'build', kind: 'rebuild', reason: 'broken factory' }])
    assert.deepEqual(closed, [{ code: 1000, reason: 'patch application stopped' }])
    assert.equal(warn.mock.callCount(), 1)
    assert.match(String(warn.mock.calls[0]?.arguments[0]), /patch batch failed/)

    // Native lifecycle notifications must not add a disconnect warning after the patch failure was already reported.
    failSocket()
    closeSocket()
    assert.equal(warn.mock.callCount(), 1)
})

for (const event of ['closeSocket', 'failSocket'] as const) {
    test(`includes native ${event} details in the disconnect diagnostic`, async (context) => {
        const warn = context.mock.method(console, 'warn', () => {})
        const harness = await createConnectingTestHarness()
        const details = { error: 8, errorMessage: 'Invalid protocol header', code: 1006, reason: 'Handshake failed' }
        harness[event](details)
        assert.equal(warn.mock.callCount(), 1)
        assert.equal(warn.mock.calls[0]?.arguments[1], details)
    })
}

for (const state of ['connecting', 'open'] as const) {
    for (const event of ['closeSocket', 'failSocket'] as const) {
        test(`warns once and stops reports after native ${event} while ${state}`, async (context) => {
            const warn = context.mock.method(console, 'warn', () => {})
            const harness = state === 'connecting' ? await createConnectingTestHarness() : await createTestHarness()
            assert.equal(warn.mock.callCount(), 0)

            harness[event]()
            assert.equal(warn.mock.callCount(), 1)
            assert.deepEqual(warn.mock.calls[0]?.arguments, [
                '[vpt] HMR disconnected. Ensure the Vite dev server is running, then reload the Mini Program in DevTools.'
            ])

            // Platforms may emit both error and close for one failed connection; neither order should repeat the warning.
            harness.failSocket()
            harness.closeSocket()
            harness.runtime.applyPatches({
                buildId: 'build',
                patches: [
                    {
                        seq: 1,
                        changedIds: [],
                        factory() {
                            assert.fail('A disconnected runtime must not install patches')
                        }
                    }
                ]
            })
            assert.equal(warn.mock.callCount(), 1)
            assert.deepEqual(harness.reports, [])
            assert.deepEqual(harness.closed, [])
        })
    }
}

function changeMessage(buildId: string, changedIds: string[]) {
    return JSON.stringify({
        type: 'custom',
        event: runtimeChangeEvent,
        data: { buildId, changedIds, invalidations: [{ gen: 1, staleIds: changedIds }] }
    })
}

test('pulls unopened Pages by session number without executing them', async () => {
    const { runtime, emitSocketMessage, reports } = await createTestHarness()
    emitSocketMessage(changeMessage('old', ['unopened']))
    assert.deepEqual(reports, [])
    emitSocketMessage(changeMessage('build', ['unopened']))
    assert.equal(runtime.isExecuted('unopened'), false)
    assert.equal(runtime.hasFactory('unopened'), false)
    assert.match(JSON.stringify(reports), /"query":"s=7&g=1&u=bCA&n=\d+"/)
})

test('pulls executed importers through their accepting boundary using the live graph', async () => {
    const { runtime, emitSocketMessage, reports } = await createTestHarness()
    runtime.registerGraph({
        ids: ['dependency', 'boundary', 'app'],
        localCount: 3,
        edges: [[], [0], [1]],
        nums: [0, 1, 2]
    })
    for (const id of ['dependency', 'boundary', 'app']) {
        runtime.registerModule(id)
    }
    runtime.createModuleHotContext('boundary').accept()
    runtime.registerFactory('dependency', () => {})
    emitSocketMessage(changeMessage('build', ['dependency']))
    assert.equal(runtime.hasFactory('dependency'), false)
    assert.match(JSON.stringify(reports), /"query":"s=7&g=1&u=bAw&e=bBA&n=\d+"/)
})

test('waits for cumulative delivery when a newer notification invalidates an in-flight factory', async () => {
    const { runtime, emitSocketMessage, reports, closed } = await createTestHarness()
    runtime.registerModule('unopened', { exports: { version: 0 } })
    runtime.createModuleHotContext('unopened').accept()
    emitSocketMessage(changeMessage('build', ['unopened']))
    emitSocketMessage(
        JSON.stringify({
            type: 'custom',
            event: runtimeChangeEvent,
            data: { buildId: 'build', changedIds: ['unopened'], invalidations: [{ gen: 2, staleIds: ['unopened'] }] }
        })
    )
    reports.length = 0
    const patch = (gen: number): TestPatch => ({
        seq: gen,
        changedIds: ['unopened'],
        factory(client) {
            client
                .beginPayload(gen)
                .registerFactory('unopened', (id) => client.registerModule(id, { exports: { version: gen } }))
        }
    })
    runtime.applyPatches({ buildId: 'build', patches: [patch(1)] })
    assert.deepEqual(reports, [])
    assert.deepEqual(closed, [])
    assert.equal(runtime.loadExports('unopened').version, 0)
    runtime.applyPatches({ buildId: 'build', patches: [patch(1), patch(2)] })
    assert.equal(runtime.loadExports('unopened').version, 2)
    assert.deepEqual(reports, [{ kind: 'applied', buildId: 'build', seq: 2 }])
})

test('requests a rebuild when the live App cannot accept a changed module', async () => {
    const { runtime, emitSocketMessage, reports, closed } = await createTestHarness()
    runtime.registerModule('orphan')
    emitSocketMessage(changeMessage('build', ['orphan']))
    assert.deepEqual(reports, [
        { kind: 'rebuild', buildId: 'build', reason: 'no HMR boundary found for module orphan' }
    ])
    assert.equal(closed.length, 1)
})

test('host-requested shutdown stays quiet through delayed native error and close notifications', async (context) => {
    const warn = context.mock.method(console, 'warn', () => {})
    const { runtime, emitSocketMessage, closeSocket, failSocket, closed, reports } = await createTestHarness()
    emitSocketMessage(
        JSON.stringify({
            type: 'custom',
            event: runtimeControlEvent,
            data: { kind: 'close', reason: 'build replaced' }
        })
    )
    failSocket()
    closeSocket()
    runtime.stopSocket('build replaced')

    assert.equal(warn.mock.callCount(), 0)
    assert.deepEqual(closed, [{ code: 1000, reason: 'build replaced' }])
    assert.deepEqual(reports, [])
})

async function importTestRuntime(): Promise<TestRuntime> {
    runtimeId++
    await import(`../../../../wx/dev/devtools-runtime.ts?test=${runtimeId}`)

    const runtime = (globalThis as typeof globalThis & { __rolldown_runtime__?: TestRuntime }).__rolldown_runtime__
    if (!runtime) throw new Error('Mini Program dev runtime was not installed')
    return runtime
}

function readValue(moduleExports: unknown): string {
    assert.ok(
        moduleExports &&
            typeof moduleExports === 'object' &&
            'value' in moduleExports &&
            typeof moduleExports.value === 'string'
    )
    return moduleExports.value
}

function registerInitialModule({
    runtime,
    moduleId,
    moduleExports,
    callback
}: {
    runtime: TestRuntime
    moduleId: string
    moduleExports: unknown
    callback?: (fresh: unknown) => void
}): void {
    runtime.registerGraph({ ids: [moduleId], localCount: 1, edges: [[]], dynamicEdges: [[]] })
    const hotContext = runtime.createModuleHotContext(moduleId)
    hotContext.accept(callback)
    runtime.registerModule(moduleId, { exports: moduleExports })
}

function createPatch({
    runtime,
    seq,
    moduleId,
    moduleExports,
    deferAccept,
    onRegister,
    onExecute
}: {
    runtime: TestRuntime
    seq: number
    moduleId: string
    moduleExports: unknown
    deferAccept: boolean
    onRegister?: () => void
    onExecute?: () => void
}): TestPatch {
    return {
        seq,
        changedIds: [moduleId],
        factory(): void {
            onRegister?.()
            runtime.registerGraph({ ids: [moduleId], localCount: 1, edges: [[]], dynamicEdges: [[]] })
            runtime.registerFactory(moduleId, (id) => {
                onExecute?.()
                runtime.registerModule(id, { exports: moduleExports })
                const hotContext = runtime.createModuleHotContext(id)
                if (deferAccept) {
                    queueMicrotask(() => hotContext.accept())
                } else {
                    hotContext.accept()
                }
            })
        }
    }
}

function getNewReports(reports: readonly unknown[], previousCount: number): readonly unknown[] {
    return reports.slice(previousCount)
}

function assertNoRebuild(reports: readonly unknown[]): void {
    assert.doesNotMatch(JSON.stringify(reports), /"kind":"rebuild"/)
}

function assertApplied(reports: readonly unknown[], seq: number): void {
    assert.match(JSON.stringify(reports), new RegExp(`"kind":"applied","seq":${seq}`))
}

test('resolves the baseline component of a cold Page without a patch factory', async () => {
    const { runtime } = await createTestHarness()
    function Baseline() {
        return null
    }
    assert.strictEqual(runtime.resolvePageComponent('cold-page', Baseline), Baseline)
    assert.equal(runtime.isExecuted('cold-page'), false)
})

test('replaces a late-loaded baseline Page cache with its previously acknowledged patch factory', async () => {
    const { runtime, reports } = await createTestHarness()
    function Baseline() {
        return null
    }
    function Latest() {
        return null
    }
    // This test-local counter proves that repeated renders reuse the same patched module instance.
    let executions = 0
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'cold-page',
                moduleExports: { default: Latest },
                deferAccept: false,
                onExecute: () => {
                    executions++
                }
            })
        ]
    })
    assertApplied(reports, 1)
    assert.equal(runtime.isExecuted('cold-page'), false)

    // A physical Page capsule evaluates after ACK and caches its original component, shadowing the newer factory.
    runtime.registerModule('cold-page', { exports: { default: Baseline } })
    assert.strictEqual(runtime.loadExports('cold-page').default, Baseline)
    assert.strictEqual(runtime.resolvePageComponent('cold-page', Baseline), Latest)
    assert.strictEqual(runtime.resolvePageComponent('cold-page', Baseline), Latest)
    assert.equal(executions, 1)
    assertNoRebuild(reports)
})

test('loads an installed Page factory when no baseline capsule has executed', async () => {
    const { runtime, reports } = await createTestHarness()
    function Baseline() {
        return null
    }
    function Latest() {
        return null
    }
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'cold-page',
                moduleExports: { default: Latest },
                deferAccept: false
            })
        ]
    })
    assertApplied(reports, 1)
    assert.equal(runtime.isExecuted('cold-page'), false)
    assert.strictEqual(runtime.resolvePageComponent('cold-page', Baseline), Latest)
})

test('keeps an already-executed Page factory and React boundary when resolving its component', async () => {
    const { runtime, reports } = await createTestHarness()
    function Baseline() {
        return null
    }
    function Latest() {
        return null
    }
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { default: Baseline } })
    // This test-local counter proves that resolving an already-applied boundary never re-executes it.
    let executions = 0
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { default: Latest },
                deferAccept: false,
                onExecute: () => {
                    executions++
                }
            })
        ]
    })
    assertApplied(reports, 1)
    assert.strictEqual(runtime.resolvePageComponent('page', Baseline), Latest)
    assert.equal(executions, 1)
})

test('initialization does not report an application frontier before patches run', async () => {
    const { reports } = await createTestHarness()
    assert.deepEqual(reports, [])
})

test('ignores socket frames outside the Vite custom-event protocol', async () => {
    const { emitSocketMessage, reports } = await createTestHarness()

    emitSocketMessage(new ArrayBuffer(0))
    emitSocketMessage(JSON.stringify({ type: 'connected' }))
    emitSocketMessage(JSON.stringify({ type: 'custom' }))
    emitSocketMessage(JSON.stringify({ type: 'custom', event: 'unrelated', data: 'ignored' }))

    assert.deepEqual(reports, [])
})

test('ignores the initial empty physical patch module', async () => {
    const { reports, runtime } = await createTestHarness()
    const reportCount = reports.length

    runtime.applyPatches(undefined)

    assert.deepEqual(getNewReports(reports, reportCount), [])
})

test('reports the committed application frontier through the exact host protocol', async () => {
    const { messages, runtime } = await createTestHarness()
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'new' },
                deferAccept: false
            })
        ]
    })

    assert.deepEqual(messages, [
        {
            type: 'custom',
            event: runtimeReportEvent,
            data: { buildId: 'build', kind: 'applied', seq: 1 }
        }
    ])
})

test('passes the receiving runtime to patch factories and their retained module closures', async () => {
    const { runtime, reports } = await createTestHarness()
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['page'],
                factory(receivingRuntime) {
                    assert.strictEqual(receivingRuntime, runtime)
                    receivingRuntime.registerFactory('page', (moduleId) => {
                        receivingRuntime.registerModule(moduleId, { exports: { value: 'new' } })
                        receivingRuntime.createModuleHotContext(moduleId).accept()
                    })
                }
            }
        ]
    })
    assert.deepEqual(runtime.loadExports('page'), { value: 'new' })
    assert.deepEqual(reports, [{ buildId: 'build', kind: 'applied', seq: 1 }])
    runtime.removeModuleCache('page')
    assert.deepEqual(runtime.initModule('page'), { value: 'new' })
})

test('keeps the first App runtime identity when initialize is replayed', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { messages, runtime } = await createTestHarness()
    runtime.initialize({
        buildId: 'replacement',
        endpoint: 'ws://replacement/hmr',
        generation: 0,
        pages: { ids: [], nums: [] }
    })
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })

    runtime.applyPatches({
        buildId: 'replacement',
        patches: [
            {
                seq: 1,
                changedIds: ['page'],
                factory(): void {
                    assert.fail('A replacement session must not execute in the existing App runtime instance')
                }
            }
        ]
    })
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'current' },
                deferAccept: false
            })
        ]
    })

    assert.deepEqual(runtime.loadExports('page'), { value: 'current' })
    assert.equal(messages.length, 1)
    assert.deepEqual(messages[0]?.data, { buildId: 'build', kind: 'applied', seq: 1 })
})

test('retains hot contexts only after they become accepting boundaries', async () => {
    const { runtime } = await createTestHarness()
    const passiveContext = runtime.createModuleHotContext('passive')

    assert.equal(runtime.moduleHotContexts.has('passive'), false)

    passiveContext.accept()
    assert.equal(runtime.moduleHotContexts.get('passive'), passiveContext)

    runtime.createModuleHotContext('passive')
    assert.equal(runtime.moduleHotContexts.has('passive'), false)
})

test('disposes passive module listeners once without turning them into accepting boundaries', async () => {
    const { runtime } = await createTestHarness()
    // This journal captures native cleanup independently from HMR acceptance.
    const calls: string[] = []
    const context = runtime.createModuleHotContext('query')
    runtime.registerModule('query', { exports: {} })
    context.dispose(() => {
        assert.equal(runtime.isExecuted('query'), true, 'cleanup precedes cache eviction')
        calls.push('first')
    })
    context.dispose(() => calls.push('second'))
    assert.equal(runtime.moduleHotContexts.has('query'), false)
    runtime.removeModuleCache('query')
    runtime.removeModuleCache('query')
    assert.deepEqual(calls, ['first', 'second'])

    const next = runtime.createModuleHotContext('query')
    next.dispose(() => calls.push('replacement'))
    runtime.createModuleHotContext('query')
    runtime.removeModuleCache('query')
    assert.deepEqual(calls, ['first', 'second', 'replacement'])
})

test('runs disposal before replacement factories and old acceptance callbacks', async () => {
    const { runtime } = await createTestHarness()
    // This order distinguishes old-generation resource cleanup from fresh module execution.
    const calls: string[] = []
    runtime.registerGraph({ ids: ['page'], localCount: 1, edges: [[]], dynamicEdges: [[]] })
    runtime.registerModule('page', { exports: {} })
    const context = runtime.createModuleHotContext('page')
    context.dispose(() => calls.push('dispose'))
    context.accept(() => calls.push('accept'))
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['page'],
                factory(receivingRuntime) {
                    receivingRuntime.registerFactory('page', () => {
                        calls.push('factory')
                        receivingRuntime.createModuleHotContext('page').accept()
                        receivingRuntime.registerModule('page', { exports: {} })
                    })
                }
            }
        ]
    })
    assert.deepEqual(calls, ['dispose', 'factory', 'accept'])
})

test('fails invariant-only hot operations with local diagnostics', async () => {
    const { runtime } = await createTestHarness()
    const passiveContext: TestHotContext = runtime.createModuleHotContext('passive')

    assert.throws(() => passiveContext.runAccept({}), /passive hot context reached as boundary: passive/)
    assert.throws(() => passiveContext.invalidate(), /the accepting module invalidated the update/)
})

test('rejects reports before initialization', async () => {
    Object.assign(globalThis, {
        wx: {
            connectSocket(): never {
                assert.fail('An uninitialized runtime must not open a socket')
            }
        }
    })
    const uninitializedRuntime = await importTestRuntime()
    assert.throws(() => uninitializedRuntime.sendReport({ kind: 'applied', seq: 1 }), /runtime is not initialized/)
    assert.throws(() => uninitializedRuntime.stopSocket('stop'), /socket is not initialized/)
})

test('keeps CSS prune callbacks inert because WXSS is replaced physically', async () => {
    const { runtime } = await createTestHarness()
    const hotContext = runtime.createModuleHotContext('style.css')

    hotContext.prune(() => assert.fail('Physical WXSS replacement must not run browser teardown callbacks'))

    assert.equal(runtime.moduleHotContexts.has('style.css'), false)
})

test('runs every callback from the previous accepting generation in registration order', async () => {
    const { runtime } = await createTestHarness()
    // This mutable trace captures callback order while the new generation replaces the module cache.
    const accepted: unknown[] = []
    runtime.registerGraph({ ids: ['page'], localCount: 1, edges: [[]], dynamicEdges: [[]] })
    const hotContext: TestHotContext = runtime.createModuleHotContext('page')
    hotContext.accept()
    hotContext.accept((fresh) => accepted.push(['first', fresh]))
    hotContext.accept((fresh) => accepted.push(['second', fresh]))
    runtime.registerModule('page', { exports: { value: 'old' } })

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'new' },
                deferAccept: false
            })
        ]
    })

    assert.deepEqual(accepted, [
        ['first', { value: 'new' }],
        ['second', { value: 'new' }]
    ])
})

test('evicts an accepted module before running its new factory', async () => {
    const { reports, runtime } = await createTestHarness()
    // Written by the old generation's accept callback; it must observe the new exports.
    let acceptedExports: unknown
    registerInitialModule({
        runtime,
        moduleId: 'accepted',
        moduleExports: { value: 'old' },
        callback: (fresh) => {
            acceptedExports = fresh
        }
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'accepted',
                moduleExports: { value: 'new' },
                deferAccept: false
            })
        ]
    })

    assert.deepEqual(acceptedExports, { value: 'new' })
    assert.deepEqual(runtime.loadExports('accepted'), { value: 'new' })
    const newReports = getNewReports(reports, reportCount)
    assertApplied(newReports, 1)
    assertNoRebuild(newReports)
})

test('treats a bare accept as a self-accepting boundary', async () => {
    const { reports, runtime } = await createTestHarness()
    registerInitialModule({ runtime, moduleId: 'bare', moduleExports: { value: 'old' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'bare',
                moduleExports: { value: 'new' },
                deferAccept: false
            })
        ]
    })

    assert.deepEqual(runtime.loadExports('bare'), { value: 'new' })
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('coalesces consecutive patches before deferred accept registration', async () => {
    const { reports, runtime } = await createTestHarness()
    // Captures the one export generation and invocation delivered to the previous hot context.
    let acceptedExports: unknown
    let acceptCalls = 0
    registerInitialModule({
        runtime,
        moduleId: 'page',
        moduleExports: { value: 'old' },
        callback: (fresh) => {
            acceptedExports = fresh
            acceptCalls++
        }
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'intermediate' },
                deferAccept: true
            }),
            createPatch({
                runtime,
                seq: 2,
                moduleId: 'page',
                moduleExports: { value: 'latest' },
                deferAccept: true
            })
        ]
    })

    assert.equal(acceptCalls, 1)
    assert.deepEqual(acceptedExports, { value: 'latest' })
    assert.deepEqual(runtime.loadExports('page'), { value: 'latest' })
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('coalesces a burst of deferred React Refresh patches into its latest generation', async () => {
    const { reports, runtime } = await createTestHarness()
    // Separately records registry programs and application module executions across the burst.
    let factoryRuns = 0
    let moduleExecutions = 0
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 0 } })
    const reportCount = reports.length
    const patches = Array.from({ length: 20 }, (_, index) =>
        createPatch({
            runtime,
            seq: index + 1,
            moduleId: 'page',
            moduleExports: { value: index + 1 },
            deferAccept: true,
            onRegister: () => {
                factoryRuns++
            },
            onExecute: () => {
                moduleExecutions++
            }
        })
    )

    runtime.applyPatches({ buildId: 'build', patches })

    assert.equal(factoryRuns, 20)
    assert.equal(moduleExecutions, 1)
    assert.deepEqual(runtime.loadExports('page'), { value: 20 })
    const newReports = getNewReports(reports, reportCount)
    assertApplied(newReports, 20)
    assertNoRebuild(newReports)
})

test('unions changed modules from separate patches into one apply', async () => {
    const { reports, runtime } = await createTestHarness()
    // Each callback records the final exports observed at its independent accepting boundary.
    let acceptedA: unknown
    let acceptedB: unknown
    registerInitialModule({
        runtime,
        moduleId: 'a',
        moduleExports: { value: 'old-a' },
        callback: (fresh) => {
            acceptedA = fresh
        }
    })
    registerInitialModule({
        runtime,
        moduleId: 'b',
        moduleExports: { value: 'old-b' },
        callback: (fresh) => {
            acceptedB = fresh
        }
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'a',
                moduleExports: { value: 'new-a' },
                deferAccept: true
            }),
            createPatch({
                runtime,
                seq: 2,
                moduleId: 'b',
                moduleExports: { value: 'new-b' },
                deferAccept: true
            })
        ]
    })

    assert.deepEqual(acceptedA, { value: 'new-a' })
    assert.deepEqual(acceptedB, { value: 'new-b' })
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('ignores a cumulative payload prefix already applied by another Page shell', async () => {
    const { reports, runtime } = await createTestHarness()
    // Replayed factories throw if the runtime fails to discard the old physical prefix.
    let latestFactoryRuns = 0
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    const firstPatch = createPatch({
        runtime,
        seq: 1,
        moduleId: 'page',
        moduleExports: { value: 'first' },
        deferAccept: false
    })
    runtime.applyPatches({ buildId: 'build', patches: [firstPatch] })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['page'],
                factory(): void {
                    throw new Error('replayed factory executed')
                }
            },
            createPatch({
                runtime,
                seq: 2,
                moduleId: 'page',
                moduleExports: { value: 'latest' },
                deferAccept: false,
                onRegister: () => {
                    latestFactoryRuns++
                }
            })
        ]
    })

    assert.equal(latestFactoryRuns, 1)
    assert.deepEqual(runtime.loadExports('page'), { value: 'latest' })
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('re-reports the committed frontier when another Page shell replays the complete patch file', async () => {
    const { reports, runtime } = await createTestHarness()
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'current' },
                deferAccept: false
            })
        ]
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['page'],
                factory(): void {
                    assert.fail('A fully replayed physical patch file must not execute factories')
                }
            }
        ]
    })

    assert.deepEqual(runtime.loadExports('page'), { value: 'current' })
    assert.deepEqual(getNewReports(reports, reportCount), [{ buildId: 'build', kind: 'applied', seq: 1 }])
})

test('detects a sequence gap after skipping a replayed physical prefix', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    // The replayed prefix must be ignored, while the later incremental factory must be rejected because sequence 2 is absent.
    let laterFactoryRuns = 0
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'first' },
                deferAccept: false
            })
        ]
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['page'],
                factory(): void {
                    throw new Error('replayed factory executed')
                }
            },
            createPatch({
                runtime,
                seq: 3,
                moduleId: 'page',
                moduleExports: { value: 'invalid' },
                deferAccept: false,
                onRegister: () => {
                    laterFactoryRuns++
                }
            })
        ]
    })

    const newReports = getNewReports(reports, reportCount)
    assert.equal(laterFactoryRuns, 0)
    assert.deepEqual(runtime.loadExports('page'), { value: 'first' })
    assert.match(JSON.stringify(newReports), /"kind":"rebuild"/)
    assert.match(JSON.stringify(newReports), /missing patch sequence 2/)
})

test('requests startup synchronization before mutating registries when the initial prefix is missing', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    // Proves the invalid patch factory is rejected before it can mutate Rolldown's registries.
    let factoryRuns = 0
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 2,
                moduleId: 'page',
                moduleExports: { value: 'invalid' },
                deferAccept: false,
                onRegister: () => {
                    factoryRuns++
                }
            })
        ]
    })

    const newReports = getNewReports(reports, reportCount)
    assert.equal(factoryRuns, 0)
    assert.deepEqual(runtime.loadExports('page'), { value: 'old' })
    assert.deepEqual(newReports, [{ buildId: 'build', kind: 'startup' }])
})

test('rejects a duplicate new sequence instead of treating it as a replay', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    // Only the first duplicate may register; the batch must fail before any application module executes.
    let firstFactoryRuns = 0
    let duplicateFactoryRuns = 0
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'first' },
                deferAccept: false,
                onRegister: () => {
                    firstFactoryRuns++
                }
            }),
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'duplicate' },
                deferAccept: false,
                onRegister: () => {
                    duplicateFactoryRuns++
                }
            })
        ]
    })

    const newReports = getNewReports(reports, reportCount)
    assert.equal(firstFactoryRuns, 1)
    assert.equal(duplicateFactoryRuns, 0)
    assert.deepEqual(runtime.loadExports('page'), { value: 'old' })
    assert.match(JSON.stringify(newReports), /"kind":"rebuild"/)
    assert.match(JSON.stringify(newReports), /missing patch sequence 2/)
})

test('stringifies non-Error patch failures in rebuild reports', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    const failure = Object.freeze({ reason: 'non-error failure' })

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: [],
                factory(): void {
                    throw failure
                }
            }
        ]
    })

    assert.match(JSON.stringify(reports), /"kind":"rebuild"/)
    assert.match(JSON.stringify(reports), /\[object Object\]/)
})

test('turns boundary invalidation directly into a rebuild', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    runtime.registerGraph({ ids: ['page'], localCount: 1, edges: [[]], dynamicEdges: [[]] })
    const hotContext = runtime.createModuleHotContext('page')
    hotContext.accept(() => hotContext.invalidate('incompatible boundary'))
    runtime.registerModule('page', { exports: { value: 'old' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'new' },
                deferAccept: false
            })
        ]
    })

    const newReports = getNewReports(reports, reportCount)
    assert.match(JSON.stringify(newReports), /"kind":"rebuild"/)
    assert.match(JSON.stringify(newReports), /incompatible boundary/)
    assert.doesNotMatch(JSON.stringify(newReports), /"kind":"applied"/)
})

test('ignores patches for a stale build before running their factories', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    // Detects any stale factory execution before the build identity guard.
    let factoryRuns = 0
    registerInitialModule({ runtime, moduleId: 'page', moduleExports: { value: 'old' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'stale-build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'stale' },
                deferAccept: false,
                onRegister: () => {
                    factoryRuns++
                }
            })
        ]
    })

    assert.equal(factoryRuns, 0)
    assert.deepEqual(runtime.loadExports('page'), { value: 'old' })
    assert.deepEqual(getNewReports(reports, reportCount), [])
})

test('bubbles a dependency update to the nearest accepting importer', async () => {
    const { reports, runtime } = await createTestHarness()
    runtime.registerGraph({
        ids: ['page', 'dependency'],
        localCount: 2,
        edges: [[1], []],
        dynamicEdges: [[], []]
    })
    runtime.registerModule('dependency', { exports: { value: 'old dependency' } })
    runtime.registerModule('page', { exports: { value: 'page:old dependency' } })

    // The previous Page generation records the fresh aggregate received at its HMR boundary.
    let acceptedExports: unknown
    const pageHotContext: TestHotContext = runtime.createModuleHotContext('page')
    pageHotContext.accept((fresh) => {
        acceptedExports = fresh
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['dependency'],
                factory() {
                    runtime.registerGraph({
                        ids: ['page', 'dependency'],
                        localCount: 2,
                        edges: [[1], []],
                        dynamicEdges: [[], []]
                    })
                    runtime.registerFactory('dependency', (id) => {
                        runtime.registerModule(id, { exports: { value: 'new dependency' } })
                    })
                    runtime.registerFactory('page', (id) => {
                        const dependencyExports: unknown = runtime.initModule('dependency')
                        assert.ok(
                            dependencyExports &&
                                typeof dependencyExports === 'object' &&
                                'value' in dependencyExports &&
                                typeof dependencyExports.value === 'string'
                        )
                        runtime.registerModule(id, { exports: { value: `page:${dependencyExports.value}` } })
                        runtime.createModuleHotContext(id).accept()
                    })
                }
            }
        ]
    })

    assert.deepEqual(acceptedExports, { value: 'page:new dependency' })
    assert.deepEqual(runtime.loadExports('page'), { value: 'page:new dependency' })
    const newReports = getNewReports(reports, reportCount)
    assertApplied(newReports, 1)
    assertNoRebuild(newReports)
})

test('applies a converging dependency graph once at its shared accepting boundary', async () => {
    const { reports, runtime } = await createTestHarness()
    const graph = {
        ids: ['boundary', 'left', 'right', 'dependency'],
        localCount: 4,
        edges: [[1, 2], [3], [3], []],
        dynamicEdges: [[], [], [], []]
    }
    runtime.registerGraph(graph)
    runtime.registerModule('dependency', { exports: { value: 'old' } })
    runtime.registerModule('left', { exports: { value: 'left:old' } })
    runtime.registerModule('right', { exports: { value: 'right:old' } })
    runtime.registerModule('boundary', { exports: { value: 'boundary:old' } })
    // These mutable counters prove converging importer paths do not execute shared modules or boundaries twice.
    const executions = new Map<string, number>()
    const countExecution = (moduleId: string): void => {
        executions.set(moduleId, (executions.get(moduleId) ?? 0) + 1)
    }
    // This mutable observation retains the one fresh namespace delivered to the previous accepting generation.
    let acceptedExports: unknown
    const boundaryHotContext: TestHotContext = runtime.createModuleHotContext('boundary')
    boundaryHotContext.accept((fresh) => {
        acceptedExports = fresh
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['dependency'],
                factory(): void {
                    runtime.registerGraph(graph)
                    runtime.registerFactory('dependency', (id) => {
                        countExecution(id)
                        runtime.registerModule(id, { exports: { value: 'new' } })
                    })
                    runtime.registerFactory('left', (id) => {
                        countExecution(id)
                        const dependency = runtime.initModule('dependency')
                        runtime.registerModule(id, { exports: { value: `left:${readValue(dependency)}` } })
                    })
                    runtime.registerFactory('right', (id) => {
                        countExecution(id)
                        const dependency = runtime.initModule('dependency')
                        runtime.registerModule(id, { exports: { value: `right:${readValue(dependency)}` } })
                    })
                    runtime.registerFactory('boundary', (id) => {
                        countExecution(id)
                        const left = runtime.initModule('left')
                        const right = runtime.initModule('right')
                        runtime.registerModule(id, {
                            exports: { value: `${readValue(left)}|${readValue(right)}` }
                        })
                        runtime.createModuleHotContext(id).accept()
                    })
                }
            }
        ]
    })

    assert.deepEqual(acceptedExports, { value: 'left:new|right:new' })
    assert.deepEqual(Object.fromEntries(executions), {
        boundary: 1,
        left: 1,
        dependency: 1,
        right: 1
    })
    assertApplied(getNewReports(reports, reportCount), 1)
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('requests a rebuild before eviction when any propagated module lacks a fresh factory', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    const graph = {
        ids: ['page', 'dependency'],
        localCount: 2,
        edges: [[1], []],
        dynamicEdges: [[], []]
    }
    runtime.registerGraph(graph)
    runtime.registerModule('dependency', { exports: { value: 'old dependency' } })
    runtime.registerModule('page', { exports: { value: 'old page' } })
    runtime.createModuleHotContext('page').accept()
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['dependency'],
                factory(): void {
                    runtime.registerGraph(graph)
                    runtime.registerFactory('dependency', (id) => {
                        runtime.registerModule(id, { exports: { value: 'new dependency' } })
                    })
                }
            }
        ]
    })

    assert.deepEqual(runtime.loadExports('dependency'), { value: 'old dependency' })
    assert.deepEqual(runtime.loadExports('page'), { value: 'old page' })
    const newReports = getNewReports(reports, reportCount)
    assert.match(JSON.stringify(newReports), /no HMR factory for module page/)
    assert.doesNotMatch(JSON.stringify(newReports), /"kind":"applied"/)
})

test('ignores a Page self-import while propagating to its accepting boundary', async () => {
    const { reports, runtime } = await createTestHarness()
    const graph = {
        ids: ['dependency', 'page'],
        localCount: 2,
        edges: [[], [0, 1]],
        dynamicEdges: [[], []]
    }
    runtime.registerGraph(graph)
    runtime.registerModule('dependency', { exports: { value: 'old' } })
    runtime.registerModule('page', { exports: { value: 'page:old' } })
    let acceptedExports: unknown
    runtime.createModuleHotContext('page').accept((fresh: unknown) => {
        acceptedExports = fresh
    })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['dependency'],
                factory(): void {
                    runtime.registerGraph(graph)
                    runtime.registerFactory('dependency', (id) => {
                        runtime.registerModule(id, { exports: { value: 'new' } })
                    })
                    runtime.registerFactory('page', (id) => {
                        const dependency = runtime.initModule('dependency')
                        runtime.registerModule(id, { exports: { value: `page:${readValue(dependency)}` } })
                        runtime.createModuleHotContext(id).accept()
                    })
                }
            }
        ]
    })

    assert.deepEqual(acceptedExports, { value: 'page:new' })
    assertApplied(getNewReports(reports, reportCount), 1)
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('accepts a recovered Page capsule without bubbling into its passive native shell', async () => {
    const { reports, runtime } = await createTestHarness()
    const graph = {
        ids: ['component', 'capsule', 'native-shell'],
        localCount: 3,
        edges: [[], [0], [1]],
        dynamicEdges: [[], [], []]
    }
    runtime.registerGraph(graph)
    runtime.registerModule('component', { exports: { value: 'old' } })
    runtime.registerModule('capsule', { exports: { value: 'capsule:old' } })
    runtime.registerModule('native-shell', { exports: { value: 'shell:old' } })
    runtime.createModuleHotContext('component').accept()
    runtime.createModuleHotContext('capsule').accept()
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['capsule', 'component'],
                factory(): void {
                    runtime.registerGraph(graph)
                    runtime.registerFactory('component', (id) => {
                        runtime.registerModule(id, { exports: { value: 'recovered' } })
                        runtime.createModuleHotContext(id).accept()
                    })
                    runtime.registerFactory('capsule', (id) => {
                        const component = runtime.initModule('component')
                        runtime.registerModule(id, { exports: { value: `capsule:${readValue(component)}` } })
                        runtime.createModuleHotContext(id).accept()
                    })
                }
            }
        ]
    })

    assert.deepEqual(runtime.loadExports('capsule'), { value: 'capsule:recovered' })
    assert.deepEqual(runtime.loadExports('native-shell'), { value: 'shell:old' })
    assertApplied(getNewReports(reports, reportCount), 1)
    assertNoRebuild(getNewReports(reports, reportCount))
})

test('requests a rebuild for circular propagation without an accepting boundary', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    const graph = {
        ids: ['a', 'b'],
        localCount: 2,
        edges: [[1], [0]],
        dynamicEdges: [[], []]
    }
    runtime.registerGraph(graph)
    runtime.registerModule('a', { exports: { value: 'old a' } })
    runtime.registerModule('b', { exports: { value: 'old b' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            {
                seq: 1,
                changedIds: ['a'],
                factory(): void {
                    runtime.registerGraph(graph)
                    runtime.registerFactory('a', (id) => {
                        runtime.registerModule(id, { exports: { value: 'new a' } })
                    })
                    runtime.registerFactory('b', (id) => {
                        runtime.registerModule(id, { exports: { value: 'new b' } })
                    })
                }
            }
        ]
    })

    assert.deepEqual(runtime.loadExports('a'), { value: 'old a' })
    assert.deepEqual(runtime.loadExports('b'), { value: 'old b' })
    const newReports = getNewReports(reports, reportCount)
    assert.match(JSON.stringify(newReports), /circular HMR propagation between/)
    assert.doesNotMatch(JSON.stringify(newReports), /"kind":"applied"/)
})

test('requests a rebuild when an executed graph has no accepting boundary', async (context) => {
    context.mock.method(console, 'warn', () => {})
    const { reports, runtime } = await createTestHarness()
    runtime.registerGraph({ ids: ['page'], localCount: 1, edges: [[]], dynamicEdges: [[]] })
    runtime.registerModule('page', { exports: { value: 'still live' } })
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'page',
                moduleExports: { value: 'must not execute' },
                deferAccept: false
            })
        ]
    })

    assert.deepEqual(runtime.loadExports('page'), { value: 'still live' })
    const newReports = getNewReports(reports, reportCount)
    assert.match(JSON.stringify(newReports), /no HMR boundary found for module page/)
    assert.doesNotMatch(JSON.stringify(newReports), /"kind":"applied"/)
})

test('defers a patch for an unloaded lazy module until its first import', async () => {
    const { reports, runtime } = await createTestHarness()
    // Execution is observed separately from factory publication to prove the lazy boundary remains cold.
    let moduleExecutions = 0
    const reportCount = reports.length

    runtime.applyPatches({
        buildId: 'build',
        patches: [
            createPatch({
                runtime,
                seq: 1,
                moduleId: 'lazy-feature',
                moduleExports: { value: 'latest lazy feature' },
                deferAccept: false,
                onExecute: () => {
                    moduleExecutions++
                }
            })
        ]
    })

    assert.equal(moduleExecutions, 0)
    const newReports = getNewReports(reports, reportCount)
    assertApplied(newReports, 1)
    assertNoRebuild(newReports)

    assert.deepEqual(runtime.initModule('lazy-feature'), { value: 'latest lazy feature' })
    assert.equal(moduleExecutions, 1)
})
