import assert from 'node:assert/strict'
import test from 'node:test'
import { disableRolldownLazyLoading } from './disable-rolldown-lazy-loading.ts'

const filename = 'experimental-runtime.mjs'
const lazyRequest = 'import(url)'

test('edits only the browser patch request on DevRuntime', () => {
    const otherClass = `class Other { importPatch(url) { return ${lazyRequest} } }`
    const otherMethod = `loadFeature(url) { return ${lazyRequest} }`
    const runtime = `var DevRuntime = class { ${otherMethod}; importPatch(url) { return ${lazyRequest} } };`
    const result = disableRolldownLazyLoading([otherClass, runtime].join('\n'), filename)
    assert.equal(
        result,
        `${otherClass}\nvar DevRuntime = class { ${otherMethod}; importPatch(url) { return Promise.reject(new Error('Mini Program development uses an eager module graph.')) } };`
    )
})

test('reports an incompatible upstream loader instead of rewriting a different method or request', () => {
    for (const source of [
        'var Other = class {};',
        'var DevRuntime = class {};',
        `var DevRuntime = class { static importPatch(url) { return ${lazyRequest} } };`,
        `var DevRuntime = class { [importPatch](url) { return ${lazyRequest} } };`,
        `var DevRuntime = class { get importPatch() { return ${lazyRequest} } };`,
        'var DevRuntime = class { importPatch() {} };',
        'var DevRuntime = class { importPatch() { return import("./other.js") } };',
        `var DevRuntime = class { importPatch(url) { return import(\`/other?id=\${id}\`) } };`,
        `var DevRuntime = class { importPatch(url) { trace(url); return ${lazyRequest} } };`
    ]) {
        assert.throws(() => disableRolldownLazyLoading(source, filename), /Expected DevRuntime\.importPatch/)
    }
})
