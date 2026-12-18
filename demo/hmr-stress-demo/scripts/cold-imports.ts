import assert from 'node:assert/strict'
import { appendFile, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { type DevToolsHarness, waitFor } from './devtools-harness.ts'

function feature(version: string) {
    return `getApp().probe.effects.push('${version}')
        export default function LazyFeature(){return '${version}'}
        if(import.meta.hot){import.meta.hot.accept()}`
}

function helper(version: string) {
    return `getApp().probe.effects.push('page:${version}');export const title='${version}'`
}

/** Add the two cold paths only to this case's disposable project, before its first compilation. */
export async function prepareColdImports(root: string) {
    const src = path.join(root, 'src')
    await Promise.all([
        writeFile(path.join(src, 'lazy-feature.ts'), feature('initial')),
        writeFile(path.join(src, 'cold-helper.ts'), helper('initial')),
        appendFile(
            path.join(src, 'pages/index/index.tsx'),
            `
            // The effect log records actual executions, independent of ACKs or displayed text.
            getApp().probe={effects:[],load:()=>import('../../lazy-feature')}
        `
        ),
        appendFile(
            path.join(src, 'pages/mirror/index.tsx'),
            `
            import {title} from '../../cold-helper'
            getApp().probe.title=title
        `
        )
    ])
}

/** Regression for #32: two confirmed replacements before either consumer first needs the module. */
export async function testColdImports(harness: DevToolsHarness) {
    const infoPath = path.join(harness.outDir, 'hmr/info.js')
    const info = await readFile(infoPath, 'utf8')
    const logs = () => readFile(harness.serverLogPath, 'utf8')
    await waitFor(async () => (await logs()).includes('[hmr-stress] runtime ready'), 6000, 100)
    const acknowledgements = async () => (await logs()).split('[hmr-stress] patch applied').length - 1
    assert.deepEqual(
        await harness.evaluate('function(){ const p=getApp().probe; p.page=getCurrentPages()[0];return p.effects }'),
        []
    )
    await harness.inputElement('#stress-input', 'preserved')

    async function edit(name: string, source: string) {
        const before = await acknowledgements()
        await writeFile(path.join(harness.root, 'src', name), source, { flush: true })
        await waitFor(async () => (await acknowledgements()) > before, 6000, 50)
        assert.deepEqual(await harness.evaluate('function(){return getApp().probe.effects}'), [])
    }
    for (const version of ['middle', 'latest']) {
        await edit('lazy-feature.ts', feature(version))
        await edit('cold-helper.ts', helper(version))
    }

    const result = await harness.evaluate(`async function(){
        const p=getApp().probe
        const first=await p.load()
        const second=await p.load()
        return {value:first.default(),same:first===second,page:p.page===getCurrentPages()[0],effects:p.effects}
    }`)
    assert.deepEqual(result, { value: 'latest', same: true, page: true, effects: ['latest'] })
    await harness.navigate('navigateTo', '/pages/mirror/index')
    assert.deepEqual(
        await harness.evaluate('function(){const p=getApp().probe;return {title:p.title,effects:p.effects}}'),
        { title: 'latest', effects: ['latest', 'page:latest'] }
    )
    await harness.navigate('navigateBack', undefined)
    await waitFor(async () => (await harness.readElement('#stress-input', 'value')) === 'preserved', 6000, 100)
    assert.equal(await readFile(infoPath, 'utf8'), info)
    assert.equal(await harness.readConsoleErrors(), '')
}
