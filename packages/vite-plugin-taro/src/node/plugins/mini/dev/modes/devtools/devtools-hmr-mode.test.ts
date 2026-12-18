import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { miniAppShellId, miniPageShellId } from '../../../module/module.ts'
import type { SourcePatch } from '../../hmr-protocol.ts'
import {
    createDevtoolsHmrMode,
    devtoolsPatchesFileName,
    injectPageShellHmr,
    renderDevtoolsPatches
} from './devtools-hmr-mode.ts'

const runtimeFile = '/runtime/devtools-runtime.ts'

const patch: SourcePatch = {
    code: 'registerLatestFactory()',
    changedIds: ['src/page.tsx'],
    seq: 1
}
const batch = { buildId: 'build', patches: [patch] }

test('creates App and Page banners from chunk facades and output paths', () => {
    const mode = createDevtoolsHmrMode(runtimeFile)
    const banner = mode.entryBanner

    assert.equal(
        banner({ facadeModuleId: miniAppShellId, fileName: 'app.js' }),
        "__rolldown_runtime__.initialize(require('./hmr/info.js'));\n"
    )
    assert.equal(
        banner({ facadeModuleId: `${miniPageShellId}?route=pages%2Fhome%2Findex`, fileName: 'pages/home/index.js' }),
        "__rolldown_runtime__.applyPatches(require('../../hmr/patches.js'));\n"
    )
    assert.equal(
        banner({ facadeModuleId: `${miniPageShellId}?route=pages%2Fdetail`, fileName: 'package/pages/detail.js' }),
        "__rolldown_runtime__.applyPatches(require('../../hmr/patches.js'));\n"
    )
    assert.equal(banner({ facadeModuleId: null, fileName: 'app.js' }), '')
    assert.equal(banner({ facadeModuleId: '/application/feature.ts', fileName: 'pages/home/index.js' }), '')
    assert.equal(mode.runtimeFile, runtimeFile)
})

test('creates fresh Page plugins with exact shell identity filtering', async () => {
    const first = createDevtoolsHmrMode(runtimeFile).plugins[0]
    const second = createDevtoolsHmrMode(runtimeFile).plugins[0]
    assert.ok(first)
    assert.ok(second)
    assert.notStrictEqual(first, second)
    assert.equal(first.name, 'vpt:mini-page-shell-hmr')

    const transformHook = first.transform
    assert.ok(transformHook && typeof transformHook === 'object')
    const idFilter = transformHook.filter?.id
    assert.ok(idFilter instanceof RegExp)
    assert.equal(idFilter.test(miniPageShellId), true)
    assert.equal(idFilter.test(`${miniPageShellId}?other`), true)
    assert.equal(idFilter.test(`${miniPageShellId}.copy`), false)
    assert.equal(idFilter.test(`${miniPageShellId}X`), false)
    assert.equal(idFilter.test('/project/runtime/native/page.ts'), false)

    const transformed = await Reflect.apply(transformHook.handler, {}, ['registerPage(pageConfig)', miniPageShellId])
    assert.ok(transformed && typeof transformed === 'object' && 'code' in transformed)
    assert.match(String(transformed.code), /injectPageHmr/)
})

test('filters only the shared shell, not the runtime or prerender helper', () => {
    const prerenderHelper = '/runtime/prerender-to-data.ts'
    const mode = createDevtoolsHmrMode(runtimeFile)
    const transform = mode.plugins[0]?.transform
    assert.ok(transform && typeof transform === 'object')
    const filter = transform.filter?.id
    assert.ok(filter instanceof RegExp)
    assert.equal(filter.test(miniPageShellId), true)
    assert.equal(filter.test(`${miniPageShellId}?route=pages%2Fhome`), true)
    assert.equal(filter.test(prerenderHelper), false)
    assert.equal(filter.test(`${prerenderHelper}?other`), false)
    assert.equal(filter.test(runtimeFile), false)
})

test('injects Page HMR immediately before native registration', () => {
    const result = injectPageShellHmr("import pageConfig from 'capsule'\nregisterPage(pageConfig)")

    assert.match(
        result.code,
        /registerPage\('methods' in pageConfig \? pageConfig : __rolldown_runtime__\.injectPageHmr\(pageConfig\)\)$/
    )
    assert.equal(result.map, null)
})

test('rejects a native Page shell without the stable registration contract', () => {
    assert.throws(() => injectPageShellHmr('export default pageConfig'), /must register pageConfig/)
})

test('exports an inert CommonJS batch in publication order', () => {
    const source = renderDevtoolsPatches({ ...batch, patches: [patch, { ...patch, seq: 2 }] })
    assert.match(source, /^module\.exports = \{buildId: "build", patches: \[\{seq: 1,[\s\S]+\{seq: 2,/)
    assert.match(source, /registerLatestFactory\(\)/)
    assert.doesNotMatch(source, /^__rolldown_runtime__/)
})

test('native patch wrappers capture the supplied runtime without looking up a host binding', () => {
    const code = `
        __rolldown_runtime__.registerFactory(() => __rolldown_runtime__);
        // The patch body, including this spelling in text, is never rewritten.
        const marker = '__rolldown_runtime__';
    `
    const source = renderDevtoolsPatches({ ...batch, patches: [{ ...patch, code }] })
    assert.ok(source.includes(code))
    const module: { exports: unknown } = { exports: undefined }
    const context = { module }
    Object.defineProperty(context, '__rolldown_runtime__', {
        get() {
            assert.fail('Patch execution must not read the host runtime binding')
        }
    })
    runInNewContext(`"use strict";\n${source}`, context, { contextCodeGeneration: { strings: false, wasm: false } })
    const payload = module.exports
    assert.ok(payload && typeof payload === 'object' && 'patches' in payload && Array.isArray(payload.patches))
    const factory: unknown = payload.patches[0].factory
    assert.ok(typeof factory === 'function')
    // The same inert payload may be installed by separate runtime instances; closures must retain each call's own parameter.
    const closures: Array<() => unknown> = []
    const runtimes = [0, 1].map(() => ({
        registerFactory(closure: () => unknown) {
            closures.push(closure)
        }
    }))
    for (const runtime of runtimes) {
        factory(runtime)
    }
    assert.equal(closures.length, 2)
    assert.strictEqual(closures[0](), runtimes[0])
    assert.strictEqual(closures[1](), runtimes[1])
})

test('writes the outstanding patches to the dependency read by every Page', async (context) => {
    const mode = createDevtoolsHmrMode(runtimeFile)
    assert.ok(mode.publish)
    assert.equal(devtoolsPatchesFileName, 'hmr/patches.js')
    assert.deepEqual(mode.initialFile, { fileName: devtoolsPatchesFileName, source: 'module.exports = undefined;\n' })
    const write = context.mock.fn(async () => {})
    await mode.publish(batch, { write, send: () => assert.fail() })
    assert.deepEqual(
        write.mock.calls.map((call) => call.arguments),
        [[devtoolsPatchesFileName, renderDevtoolsPatches(batch)]]
    )
})
