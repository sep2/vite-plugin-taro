import assert from 'node:assert/strict'
import test from 'node:test'
import { parseMiniChunk } from '../render/parse-mini-chunk.ts'
import { readModuleNumbers } from './read-module-numbers.ts'

const graph = `{ ids: ['pages/home/index.tsx'], localCount: 1, edges: [[]], nums: [7], epoch: 42 }`
const numbers = { ids: ['pages/home/index.tsx'], nums: [7], epoch: 42 }

test('reads a graph registration at end of file without a trailing newline', () => {
    assert.deepEqual(
        readModuleNumbers(parseMiniChunk(`__rolldown_runtime__.registerGraph(${graph});`, 'page.js')),
        numbers
    )
})

test('reads a graph call across whitespace, comments and line breaks', () => {
    const code = `__rolldown_runtime__ . registerGraph /* chunk */ (
        ${graph}
    )`
    assert.deepEqual(readModuleNumbers(parseMiniChunk(code, 'page.js')), numbers)
})

test('selects only the top-level Rolldown graph call without executing the chunk', () => {
    const code = `
        // __rolldown_runtime__.registerGraph({});
        const text = '__rolldown_runtime__.registerGraph({})'
        function installPatch() { __rolldown_runtime__.registerGraph({}) }
        other.registerGraph({});
        __rolldown_runtime__[registerGraph]({});
        __rolldown_runtime__.registerModule('other');
        __rolldown_runtime__.registerGraph(${graph});
        throw new Error('application code')
    `
    assert.deepEqual(readModuleNumbers(parseMiniChunk(code, 'page.js')), numbers)
})

test('a chunk with only a nested registration has no initial graph', () => {
    const code = 'function install() { __rolldown_runtime__.registerGraph({}) }'
    assert.equal(readModuleNumbers(parseMiniChunk(code, 'patch.js')), undefined)
})

test('reports the chunk filename when a syntax error invalidates its graph', () => {
    const code = `__rolldown_runtime__.registerGraph(${graph});\nconst broken =`
    assert.throws(() => parseMiniChunk(code, 'page.js'), /Failed to parse page\.js with Oxc:/)
})
