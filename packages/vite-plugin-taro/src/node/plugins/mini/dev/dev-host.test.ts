import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { DevOptions } from 'rolldown/experimental'
import { createLogger, createServer } from 'vite'
import {
    type RuntimeChange,
    type RuntimeReport,
    runtimeChangeEvent,
    runtimeReportEvent
} from '../../../../runtime/mini/dev/hmr-protocol.ts'
import { createMemoryTestProject } from '../../../tests/create-memory-test-project.ts'
import { resolveVptRuntime } from '../../../utils/packages.ts'
import type { MiniContract } from '../mini-contract.ts'
import type { MiniStyleService } from '../styles/create-mini-style-service.ts'
import { createPageCapsuleHmr } from './create-page-capsule-hmr.ts'
import { hmrInfoFileName } from './hmr-files.ts'
import { hmrEndpointPath } from './hmr-protocol.ts'
import type { BundledDev } from './mini-dev-options.ts'
import { createDevtoolsHmrMode } from './modes/devtools/devtools-hmr-mode.ts'

type DevHooks = Readonly<{
    onHmrUpdates: (result: unknown) => void
}>

type CreateMiniDevHost = typeof import('./dev-host.ts')['createMiniDevHost']

type SyntheticDev = (_input: unknown, _output: unknown, devOptions: DevOptions) => unknown

const devHostHarnessKey = '__vptDevHostTestHarness__'

const runtimeFile = resolveVptRuntime('wx/dev/devtools-runtime')

const contract = {
    options: {
        target: 'wx',
        app: 'src/app.tsx',
        pages: [],
        appJson: {},
        projectConfigJson: {}
    },
    styles: { ext: '.wxss' }
} satisfies Pick<MiniContract, 'options' | 'styles'>

async function importDevHost(dev: SyntheticDev): Promise<CreateMiniDevHost> {
    const devHostUrl = `${new URL('./dev-host.ts', import.meta.url).href}?synthetic-dev-host-test=${Date.now()}`
    const mockSource = `const harness = globalThis[${JSON.stringify(devHostHarnessKey)}]; export const dev = harness.dev`
    const mockUrl = `data:text/javascript,${encodeURIComponent(mockSource)}`
    // This process-global slot exists only while the redirected module captures its immutable synthetic engine.
    Reflect.set(globalThis, devHostHarnessKey, { dev })
    const hooks = registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier === '../../../utils/vite-rolldown.ts' && context.parentURL === devHostUrl) {
                return { shortCircuit: true, url: mockUrl }
            }
            return nextResolve(specifier, context)
        }
    })
    try {
        const devHost = await import(devHostUrl)
        return devHost.createMiniDevHost
    } finally {
        hooks.deregister()
        Reflect.deleteProperty(globalThis, devHostHarnessKey)
    }
}

function isBundledDev(value: unknown): value is BundledDev {
    return (
        value !== null &&
        typeof value === 'object' &&
        'getRolldownOptions' in value &&
        typeof value.getRolldownOptions === 'function' &&
        'listen' in value &&
        typeof value.listen === 'function'
    )
}

function requireBundledDev(value: unknown): BundledDev {
    if (!isBundledDev(value)) {
        throw new Error('Expected bundled development adapter')
    }
    return value
}

async function waitForFile(fileName: string): Promise<string> {
    for (let attempt = 0; attempt < 200; attempt++) {
        try {
            return await readFile(fileName, 'utf8')
        } catch (error) {
            if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'ENOENT') throw error
        }
        await delay(10)
    }
    throw new Error(`Timed out waiting for ${fileName}`)
}

async function waitForFileChange(fileName: string, previousSource: string): Promise<string> {
    for (let attempt = 0; attempt < 200; attempt++) {
        const source = await readFile(fileName, 'utf8')
        if (source !== previousSource) return source
        await delay(10)
    }
    throw new Error(`Timed out waiting for changed ${fileName}`)
}

test('reduces synthetic engine update variants and unknown host failures without changing host internals', {
    timeout: 10_000
}, async (context) => {
    // These mutable cells expose the callbacks and current synthetic engine state owned by the redirected DevEngine substitute.
    let hooks: DevHooks | undefined
    let triggerFullBuild: (() => void) | undefined
    // Only the simulated App decides when to pull, so stale, duplicate and offline notices are independently observable.
    let notification: PromiseWithResolvers<RuntimeChange>
    const requests: string[] = []
    const rendering = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    let report: (message: RuntimeReport) => void
    const dev = (_input: unknown, _output: unknown, devOptions: DevOptions) => {
        const onHmrUpdates = devOptions.onHmrUpdates
        const onOutput = devOptions.onOutput
        if (!onHmrUpdates || !onOutput) {
            throw new Error('Expected WX development callbacks')
        }
        hooks = {
            onHmrUpdates(result) {
                Reflect.apply(onHmrUpdates, undefined, [result])
            }
        }
        triggerFullBuild = () => Reflect.apply(onOutput, undefined, [{}])
        return {
            async run() {
                Reflect.apply(onOutput, undefined, [{}])
            },
            async ensureCurrentBuildFinish() {},
            async renderPatch(query: string) {
                requests.push(query)
                if (query === 'overlap') {
                    rendering.resolve()
                    await resume.promise
                }
                if (query === 'expired') {
                    return { type: 'Reload', reason: 'expired generation' }
                }
                return { type: 'Patch', code: 'freshPatch()' }
            },
            triggerFullBuild() {
                triggerFullBuild?.()
            },
            async close() {}
        }
    }
    const createMiniDevHost = await importDevHost(dev)
    const root = createMemoryTestProject(context)
    const outDir = path.join(root, 'dist')
    const appPath = path.join(root, 'src/app.tsx')
    await mkdir(path.dirname(appPath), { recursive: true })
    await writeFile(appPath, 'export default function App() { return null }\n')
    // These mutable journals capture host diagnostics and permit one injected unknown style failure.
    const errors: string[] = []
    const infos: string[] = []
    const updateFailureLogged = Promise.withResolvers<void>()
    let styleFailure: unknown
    const logger = createLogger('silent')
    logger.error = (message) => {
        errors.push(message)
        if (message === '[vpt] wx HMR update failed') {
            updateFailureLogged.resolve()
        }
    }
    logger.info = (message) => {
        infos.push(message)
    }
    const styles: Pick<MiniStyleService, 'finalizeUpdate'> = {
        async finalizeUpdate(artifacts, writeWxss) {
            if (styleFailure !== undefined) {
                const failure = styleFailure
                styleFailure = undefined
                throw failure
            }
            await writeWxss('assets/global.wxss', '.synthetic {}\n')
            await writeWxss('pages/home/index.wxss', '.synthetic-page {}\n')
            return artifacts
        }
    }
    const server = await createServer({
        root,
        configFile: false,
        customLogger: logger,
        experimental: { bundledDev: true },
        build: {
            outDir,
            rolldownOptions: { input: appPath }
        },
        server: {
            ws: { path: hmrEndpointPath }
        }
    })
    const httpServer = server.httpServer
    assert.ok(httpServer)
    const originalAddress = httpServer.address
    const originalSocket = server.ws
    Reflect.set(server, 'ws', {
        on(event: string, handler: typeof report) {
            assert.equal(event, runtimeReportEvent)
            report = handler
        },
        send(event: string, change: RuntimeChange) {
            if (event === runtimeChangeEvent) {
                notification.resolve(change)
            }
        }
    })

    try {
        const host = await createMiniDevHost({
            server: server,
            contract: contract,
            styles: styles,
            pages: createPageCapsuleHmr(),
            hmrMode: createDevtoolsHmrMode(runtimeFile)
        })
        const bundledDev = requireBundledDev(server.environments.client.bundledDev)

        // Initial output has an HTTP object without a bound address, so no build identity is exposed yet.
        await bundledDev.listen()
        assert.ok(hooks)

        // The synthetic run emits a complete output on every listen. Await the host's drain before changing
        // address state: a fixed sleep can expire while asynchronous style writes are still in progress on CI.
        Reflect.set(server, 'httpServer', null)
        await bundledDev.listen()
        Reflect.set(server, 'httpServer', httpServer)
        httpServer.address = () => 'named-pipe'
        await bundledDev.listen()
        assert.equal(await readFile(path.join(outDir, hmrInfoFileName), 'utf8').catch(() => undefined), undefined)

        // Temporarily replace the resolved socket contract to exercise endpoint rejection before restoring this server instance.
        const originalSocketOptions = server.config.server.ws
        Reflect.set(server.config.server, 'ws', false)
        httpServer.address = () => ({ address: '127.0.0.1', family: 'IPv4', port: 43123 })
        await bundledDev.listen()
        assert.match(errors.join('\n'), /wx HMR output failed/)
        Reflect.set(server.config.server, 'ws', originalSocketOptions)

        // The first address call supplies a port; the second deliberately disappears before endpoint host resolution.
        let addressCalls = 0
        httpServer.address = () => {
            addressCalls++
            return addressCalls === 1 ? { address: '127.0.0.1', family: 'IPv4', port: 43123 } : null
        }
        await bundledDev.listen()
        const firstInfo = await waitForFile(path.join(outDir, hmrInfoFileName))
        const firstBuildId = /"buildId":"([^"]+)"/.exec(firstInfo)?.[1]
        assert.ok(firstBuildId)
        assert.match(firstInfo, /ws:\/\/127\.0\.0\.1:43123/)

        addressCalls = 0
        httpServer.address = () => {
            addressCalls++
            return addressCalls === 1 ? { address: '127.0.0.1', family: 'IPv4', port: 43123 } : 'named-pipe'
        }
        await bundledDev.listen()
        const stringAddressInfo = await waitForFileChange(path.join(outDir, hmrInfoFileName), firstInfo)
        const activeBuildId = /"buildId":"([^"]+)"/.exec(stringAddressInfo)?.[1]
        assert.ok(activeBuildId)

        // A diagnostic in this window signals its admission without relying on the debounce timer's wall-clock duration.
        hooks.onHmrUpdates(new Error('synthetic transient update failure'))
        const changed = (gen: number, id: string) => ({
            changedFiles: [],
            update: { type: 'Changed', gen, changedIds: [id], staleIds: [id] }
        })
        hooks.onHmrUpdates({ changedFiles: [], update: { type: 'Noop' } })
        hooks.onHmrUpdates(changed(0, 'baseline'))
        await updateFailureLogged.promise

        // A current non-patch update dominates the batch; even without a Rolldown reason, its type is logged.
        httpServer.address = () => ({ address: '::1', family: 'IPv6', port: 43124 })
        const originalHttps = server.config.server.https
        Reflect.set(server.config.server, 'https', true)
        hooks.onHmrUpdates({ changedFiles: [], update: { type: 'FullReload' } })
        const nextInfo = await waitForFileChange(path.join(outDir, hmrInfoFileName), stringAddressInfo)
        assert.match(infos.join('\n'), /wx full rebuild required: Rolldown FullReload update/)
        const nextBuildId = /"buildId":"([^"]+)"/.exec(nextInfo)?.[1]
        assert.ok(nextBuildId)
        assert.notEqual(nextBuildId, activeBuildId)
        assert.match(nextInfo, /wss:\/\/\[::1\]:43124/)
        Reflect.set(server.config.server, 'https', originalHttps)
        function announce(gen: number, id: string) {
            notification = Promise.withResolvers<RuntimeChange>()
            hooks!.onHmrUpdates(changed(gen, id))
            return notification.promise
        }

        await announce(1, 'offline')
        report!({ kind: 'startup', buildId: nextBuildId })
        const freshInfo = await waitForFileChange(path.join(outDir, hmrInfoFileName), nextInfo)
        assert.match(infos.join('\n'), /App started with an outdated baseline/)
        assert.deepEqual(requests, [])
        const buildId = /"buildId":"([^"]+)"/.exec(freshInfo)![1]
        await announce(2, 'first')
        report!({ kind: 'pull', buildId, gen: 2, query: 'overlap' })
        await rendering.promise
        const update = announce(3, 'second')
        resume.resolve()
        const newer = await update
        assert.deepEqual(newer.changedIds, ['first', 'second'])
        report!({ kind: 'pull', buildId, gen: 2, query: 'outdated' })
        report!({ kind: 'pull', buildId, gen: 3, query: 'expired' })
        const recovered = await waitForFileChange(path.join(outDir, hmrInfoFileName), freshInfo)
        assert.match(infos.join('\n'), /wx full rebuild required: expired generation/)
        styleFailure = Object.freeze({ kind: 'unknown-style-failure' })
        await announce(4, 'fresh')
        report!({ kind: 'pull', buildId: /"buildId":"([^"]+)"/.exec(recovered)![1], gen: 4, query: 'current' })
        await host.close()
        assert.match(errors.join('\n'), /wx HMR report failed with unknown error/)
        assert.deepEqual(requests, ['overlap', 'expired', 'current'])
    } finally {
        Reflect.set(server, 'ws', originalSocket)
        httpServer.address = originalAddress
        await server.close()
    }
})
