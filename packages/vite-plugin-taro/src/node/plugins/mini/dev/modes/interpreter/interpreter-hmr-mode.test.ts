import assert from 'node:assert/strict'
import test from 'node:test'
import { interpreterServerEvent } from '../../../../../../runtime/mini/dev/modes/interpreter/interpreter-protocol.ts'
import { miniAppShellId, miniPageShellId } from '../../../module/module.ts'
import type { SourcePatch } from '../../hmr-protocol.ts'
import { createInterpreterHmrMode } from './interpreter-hmr-mode.ts'

const runtimeFile = '/runtime/interpreter-runtime.ts'

const patch: SourcePatch = {
    code: '__rolldown_runtime__.registerFactory("feature", factory)',
    changedIds: ['feature'],
    seq: 1
}

test('initializes only the App entry and installs no Page transform', () => {
    const mode = createInterpreterHmrMode(runtimeFile)
    const banner = mode.entryBanner

    assert.equal(
        banner({ facadeModuleId: miniAppShellId, fileName: 'app.js' }),
        "__rolldown_runtime__.initialize(require('./hmr/info.js'));\n"
    )
    assert.equal(banner({ facadeModuleId: miniPageShellId, fileName: 'pages/home/index.js' }), '')
    assert.equal(banner({ facadeModuleId: null, fileName: 'app.js' }), '')
    assert.deepEqual(mode.plugins, [])
    assert.equal(mode.runtimeFile, runtimeFile)
})

test('sends source on the interpreter socket event', async (context) => {
    const mode = createInterpreterHmrMode(runtimeFile)
    assert.ok(mode.publish)
    const batch = { buildId: 'build', patches: [patch] }
    const send = context.mock.fn()
    await mode.publish(batch, { write: () => assert.fail(), send })
    assert.deepEqual(
        send.mock.calls.map((call) => call.arguments),
        [[interpreterServerEvent, batch]]
    )
})
