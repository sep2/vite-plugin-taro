import assert from 'node:assert/strict'
import test from 'node:test'
import { FactoryDelivery } from './factory-delivery.ts'

test('publishes the outstanding patches and prunes only an acknowledged prefix from the active App', () => {
    const delivery = new FactoryDelivery<string>()
    assert.equal(delivery.published, false)
    assert.equal(delivery.connect('previous'), true)
    assert.equal(delivery.connect('current'), true)
    assert.equal(delivery.connect('current'), false)

    const publish = (id: string) => {
        const { client, batch } = delivery.append([id], id)
        assert.equal(client, 'current')
        assert.equal(batch.buildId, delivery.buildId)
        return batch.patches.map(({ seq, code }) => [seq, code])
    }

    assert.deepEqual(publish('a'), [[1, 'a']])
    delivery.disconnect('previous')
    delivery.acknowledge('previous', 1)
    delivery.acknowledge('current', 2)
    assert.deepEqual(publish('b'), [
        [1, 'a'],
        [2, 'b']
    ])
    delivery.acknowledge('current', 1)
    delivery.acknowledge('current', 1)
    assert.deepEqual(publish('c'), [
        [2, 'b'],
        [3, 'c']
    ])
    delivery.acknowledge('current', 3)
    delivery.acknowledge('current', 2)
    assert.equal(delivery.published, true)
    assert.deepEqual(publish('d'), [[4, 'd']])
    delivery.disconnect('current')
    assert.equal(delivery.append(['e'], 'e').client, undefined)
})
