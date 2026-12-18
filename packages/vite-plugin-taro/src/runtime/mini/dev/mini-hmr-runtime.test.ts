import assert from 'node:assert/strict'
import test from 'node:test'
import { MiniHmrRuntime } from './mini-hmr-runtime.ts'

test('concurrent imports share a retryable package load and reuse executed dependencies', async (context) => {
    const runtime = new MiniHmrRuntime(() => assert.fail('Package loading is local'))
    runtime.registerGraph({ ids: ['root', 'child', 'shared'], localCount: 3, edges: [[1, 2], [2], []] })
    runtime.registerModule('shared', { exports: {} })
    const install = context.mock.fn((receiver: MiniHmrRuntime) => {
        for (const id of ['root', 'child']) {
            receiver.registerFactory(id, () => assert.fail('Installing the package must not execute its modules'))
        }
    })
    const load = context.mock.fn(async () => install)
    load.mock.mockImplementationOnce(async () => {
        throw new Error('download interrupted')
    })
    runtime.registerPackage(['root', 'child'], load)
    const roots = new Set(['root'])
    await assert.rejects(runtime.pullPatch(roots), /download interrupted/)
    assert.deepEqual(await Promise.all([runtime.pullPatch(roots), runtime.pullPatch(new Set(), roots)]), [1, 1])
    assert.equal(load.mock.callCount(), 2)
    assert.equal(install.mock.callCount(), 1)
    assert.equal(await runtime.pullPatch(roots), 0)
    // A self-contained factory needs no graph edges or archive request.
    runtime.registerFactory('leaf', () => assert.fail('Unexpected leaf execution'))
    assert.equal(await runtime.pullPatch(new Set(['leaf'])), 0)
    await assert.rejects(runtime.pullPatch(new Set(['absent'])), /Missing factory for absent/)
})
