import assert from 'node:assert/strict'
import test from 'node:test'
import { interpreterServerEvent } from '../../runtime/mini/dev/modes/interpreter/interpreter-protocol.ts'
import { waitForInterpreterPatch } from './wait-for-interpreter-patch.ts'

test('waits for the patch containing the saved source', async (context) => {
    const socket = new EventTarget()
    const removeListener = context.mock.method(socket, 'removeEventListener')
    const pending = waitForInterpreterPatch(socket, 'saved source')
    const saved = { buildId: 'build', patches: [{ seq: 1, changedIds: [], code: 'saved source' }] }
    for (const message of [
        { type: 'connected' },
        { event: interpreterServerEvent, data: { ...saved, patches: [{ code: 'previous source' }] } },
        { event: interpreterServerEvent, data: saved }
    ]) {
        socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
    }
    assert.deepEqual(await pending, saved)
    assert.equal(removeListener.mock.callCount(), 1)
})

test('removes the patch listener when publication times out', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] })
    const socket = new EventTarget()
    const removeListener = context.mock.method(socket, 'removeEventListener')
    const pending = waitForInterpreterPatch(socket, 'missing source')
    const timeout = assert.rejects(pending, /Timed out waiting for patch containing missing source/)
    context.mock.timers.runAll()
    await timeout
    assert.equal(removeListener.mock.callCount(), 1)
})
