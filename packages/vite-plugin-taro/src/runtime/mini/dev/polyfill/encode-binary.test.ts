import assert from 'node:assert/strict'
import test from 'node:test'
import { encodeBinary } from './encode-binary.ts'

test('encodes Rolldown byte sets like btoa across every byte and padding length', () => {
    for (const length of [0, 1, 2, 3, 256, 8193]) {
        const bytes = Buffer.from(Array.from({ length }, (_, i) => i & 255))
        assert.equal(encodeBinary(bytes.toString('latin1')), bytes.toString('base64'))
    }
})
