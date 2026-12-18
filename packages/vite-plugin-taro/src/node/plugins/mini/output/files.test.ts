import assert from 'node:assert/strict'
import test from 'node:test'
import { createBuildAppStyle } from './files.ts'

test('the build App stylesheet imports the global stylesheet', () => {
    assert.deepEqual(createBuildAppStyle('.wxss'), {
        type: 'asset',
        fileName: 'app.wxss',
        source: '@import "./assets/global.wxss";\n'
    })
})
