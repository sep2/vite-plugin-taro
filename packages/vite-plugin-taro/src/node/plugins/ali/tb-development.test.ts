import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createServer } from 'vite'
import { type HmrInfo, runtimeControlEvent } from '../../../runtime/mini/dev/hmr-protocol.ts'
import { connectPageRuntime } from '../../tests/connect-page-runtime.ts'
import { createTestProject } from '../../tests/create-test-project.ts'
import { saveWatchedSource } from '../../tests/save-watched-source.ts'
import { sendRuntimeReport } from '../../tests/send-runtime-report.ts'
import { waitForInterpreterPatch } from '../../tests/wait-for-interpreter-patch.ts'
import vpt from '../../vpt.ts'

test('builds and exchanges Taobao interpreter patches without a WebSocket subprotocol', {
    timeout: 30_000
}, async () => {
    const root = await createTestProject('tb-dev-')
    await mkdir(path.join(root, 'src/pages'), { recursive: true })
    await writeFile(path.join(root, 'app.tsx'), 'export default function App({ children }) { return children }')
    const pagePath = path.join(root, 'src/pages/home.tsx')
    const renderPage = (generation: number) =>
        `export default function Home() { return <view>Taobao generation ${generation}</view> }`
    await writeFile(pagePath, renderPage(0))
    const server = await createServer({
        root,
        configFile: false,
        logLevel: 'silent',
        build: { outDir: path.join(root, 'dist') },
        server: { host: '127.0.0.1' },
        plugins: vpt({
            target: 'tb',
            app: 'app.tsx',
            pages: [{ path: 'pages/home', config: { defaultTitle: 'Home' } }],
            appJson: { window: { defaultTitle: 'Taobao' }, subPackageBuildType: 'shared' },
            projectConfigJson: { appid: 'fixture', component2: true },
            hmr: { mode: 'interpreter' }
        })
    })
    try {
        await server.listen()
        const output = path.join(root, 'dist')
        const app = JSON.parse(await readFile(path.join(output, 'app.json'), 'utf8'))
        assert.deepEqual(app, {
            window: { defaultTitle: 'Taobao' },
            pages: ['pages/home'],
            subPackageBuildType: 'shared'
        })
        assert.deepEqual(JSON.parse(await readFile(path.join(output, 'mini.project.json'), 'utf8')), {
            appid: 'fixture',
            component2: true
        })
        assert.match(await readFile(path.join(output, 'pages/home.axml'), 'utf8'), /<comp /)
        assert.match(await readFile(path.join(output, 'common/rolldown-runtime.js'), 'utf8'), /Sec-WebSocket-Protocol/)

        const infoPath = path.join(output, 'hmr/info.js')
        // The serialized listening action publishes metadata atomically after the initial output.
        await waitForFile(infoPath, 100)
        const infoSource = await readFile(infoPath, 'utf8')
        const info: HmrInfo = JSON.parse(infoSource.match(/\{.*\}/)![0])
        // Taobao IDE calls new WebSocket(url), ignoring the native API's header option.
        const socket = new WebSocket(info.endpoint)
        await once(socket, 'open', { signal: AbortSignal.timeout(5_000) })
        assert.equal(socket.protocol, '')
        const runtime = connectPageRuntime(socket, info)
        assert.equal(info.pages.ids.length, 1)
        assert.equal(runtime.isExecuted(info.pages.ids[0]), false)
        // Only the applied frontier changes; each later patch must exclude the acknowledged prefix.
        let appliedSeq = 0
        for (const generation of [1, 2]) {
            const marker = `Taobao generation ${generation}`
            const [payload] = await Promise.all([
                waitForInterpreterPatch(socket, marker),
                saveWatchedSource(pagePath, renderPage(generation))
            ])
            assert.equal(payload.buildId, info.buildId)
            assert.ok(payload.patches.every(({ seq }) => seq > appliedSeq))
            appliedSeq = payload.patches.at(-1)!.seq
            await sendRuntimeReport(server, socket, { kind: 'applied', buildId: info.buildId, seq: appliedSeq })
        }
        assert.equal(await readFile(infoPath, 'utf8'), infoSource)
        const closed = once(socket, 'close', { signal: AbortSignal.timeout(5000) })
        server.ws.send(runtimeControlEvent, { kind: 'close', reason: 'host closed' })
        await closed
    } finally {
        await server.close()
        await rm(root, { recursive: true, force: true })
    }
})

async function waitForFile(file: string, attemptsRemaining: number): Promise<void> {
    if (existsSync(file)) {
        return
    }
    assert.ok(attemptsRemaining > 0, `Timed out waiting for ${file}`)
    await delay(10)
    await waitForFile(file, attemptsRemaining - 1)
}
