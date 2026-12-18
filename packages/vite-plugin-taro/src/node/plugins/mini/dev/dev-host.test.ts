import assert from 'node:assert/strict'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { DevOptions } from 'rolldown/experimental'
import { createLogger, createServer } from 'vite'
import { createMemoryTestProject } from '../../../tests/create-memory-test-project.ts'
import { resolveVptRuntime } from '../../../utils/packages.ts'
import { createWxMiniContract } from '../../wx/plugins.ts'
import type { MiniContract } from '../mini-contract.ts'
import type { MiniStyleService } from '../styles/create-mini-style-service.ts'
import { hmrInfoFileName } from './hmr-files.ts'
import { hmrEndpointPath } from './hmr-protocol.ts'
import { requireBundledDev } from './mini-dev-options.ts'
import { createDevtoolsHmrMode } from './modes/devtools/devtools-hmr-mode.ts'

type DevHooks = Readonly<{
    onHmrUpdates: (result: unknown) => void
}>

type CreateMiniDevHost = typeof import('./dev-host.ts')['createMiniDevHost']

type SyntheticDev = (
    input: { plugins: [{ renderStart(): void }, ...unknown[]] },
    output: unknown,
    devOptions: DevOptions
) => unknown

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
    // The synthetic engine exposes the callbacks installed by the host.
    let hooks: DevHooks | undefined
    const dev: SyntheticDev = ({ plugins: [factories] }, _output, devOptions) => {
        const onHmrUpdates = devOptions.onHmrUpdates
        const onOutput = devOptions.onOutput
        const assets = devOptions.onAdditionalAssets
        if (!onHmrUpdates || !onOutput || !assets) {
            throw new Error('Expected WX development callbacks')
        }
        hooks = {
            onHmrUpdates(result) {
                Reflect.apply(onHmrUpdates, undefined, [result])
            }
        }
        // Each complete output starts with a fresh graph.
        const render = () => {
            factories.renderStart()
            Reflect.apply(onOutput, undefined, [{ output: [] }])
        }
        return {
            async run() {
                await Reflect.apply(assets, undefined, [
                    { output: [{ type: 'asset', fileName: 'assets/marker.svg', source: '<svg/>' }, { type: 'chunk' }] }
                ])
                render()
            },
            async ensureCurrentBuildFinish() {},
            triggerFullBuild: render,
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
    const styles: Pick<MiniStyleService, 'finalizeUpdate' | 'getStyleBytes'> = {
        getStyleBytes: () => 0,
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

    try {
        const wx = createWxMiniContract(contract.options)
        const host = await createMiniDevHost({
            server: server,
            contract: contract,
            styles: styles,
            getProject: () => ({
                contract: {
                    ...wx,
                    output: { ...wx.output, generateProjectSkeleton: () => [] }
                },
                pages: [],
                getModuleInfo: () => null
            }),
            hmrMode: createDevtoolsHmrMode(runtimeFile)
        })
        const bundledDev = requireBundledDev(server.environments.client.bundledDev)

        // Initial output has an HTTP object without a bound address, so no build identity is exposed yet.
        await bundledDev.listen()
        assert.ok(hooks)
        const marker = path.join(outDir, 'assets/marker.svg')
        const base = path.join(outDir, 'hmr/base.js')
        assert.equal(await readFile(marker, 'utf8'), '<svg/>')
        const initialBase = await readFile(base, 'utf8')

        // A complete output restores both additional assets and the factory archive from the compiler.
        await unlink(marker)
        await unlink(base)

        // The synthetic run emits a complete output on every listen. Await the host's drain before changing
        // address state: a fixed sleep can expire while asynchronous style writes are still in progress on CI.
        Reflect.set(server, 'httpServer', null)
        await bundledDev.listen()
        assert.equal(await readFile(marker, 'utf8'), '<svg/>')
        assert.equal(await readFile(base, 'utf8'), initialBase)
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

        // A transient error and a no-op do not request a rebuild.
        hooks.onHmrUpdates(new Error('synthetic transient update failure'))
        hooks.onHmrUpdates({ changedFiles: [], update: { type: 'Noop' } })
        await updateFailureLogged.promise

        // Concurrent full reload requests share one build; the update type supplies the default reason.
        httpServer.address = () => ({ address: '::1', family: 'IPv6', port: 43124 })
        const originalHttps = server.config.server.https
        Reflect.set(server.config.server, 'https', true)
        hooks.onHmrUpdates({ changedFiles: [], update: { type: 'FullReload' } })
        hooks.onHmrUpdates({ changedFiles: [], update: { type: 'FullReload' } })
        // A change queued for the outgoing build must not publish against its compiler.
        hooks.onHmrUpdates({
            changedFiles: [],
            update: { type: 'Changed', gen: 1, staleIds: ['outgoing'], changedIds: ['outgoing'] }
        })
        const nextInfo = await waitForFileChange(path.join(outDir, hmrInfoFileName), stringAddressInfo)
        assert.equal(
            infos.filter((message) => message.includes('wx full rebuild required: Rolldown FullReload update')).length,
            1
        )
        const nextBuildId = /"buildId":"([^"]+)"/.exec(nextInfo)?.[1]
        assert.ok(nextBuildId)
        assert.notEqual(nextBuildId, activeBuildId)
        assert.match(nextInfo, /wss:\/\/\[::1\]:43124/)
        Reflect.set(server.config.server, 'https', originalHttps)
        styleFailure = Object.freeze({ kind: 'unknown-style-failure' })
        hooks.onHmrUpdates({
            changedFiles: [],
            update: { type: 'Changed', gen: 1, staleIds: ['fresh'], changedIds: ['fresh'] }
        })
        // Closing waits for the admitted publication, including the injected failure.
        await host.close()
        assert.match(errors.join('\n'), /wx HMR publish failed with unknown error/)
    } finally {
        httpServer.address = originalAddress
        await server.close()
    }
})
