import assert from 'node:assert/strict'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { resolveConfig } from 'vite'
import { createWxMiniContract } from '../../wx/plugins.ts'
import { resolveMiniPage } from '../resolve/resolve-mini-page.ts'
import { createFactoryOutput, renderPackets } from './factory-output.ts'

function registration(id: string, body: string) {
    return `//#region ${id}
__rolldown_payload__.registerFactory(${JSON.stringify(id)}, (function(__rolldown_module_id__) {
    ${body}
}));

//#endregion`
}

const prelude = 'const __rolldown_payload__ = __rolldown_runtime__.beginPayload(0);'

test('scopes import metadata to each factory and preserves non-expression text', () => {
    const code = [
        prelude,
        '__rolldown_payload__.catchUp();',
        registration('src/a.js', 'const __vpt_meta__=1; return [import.meta,import.meta,__vpt_meta__]'),
        registration('src/b.js', `return [import.meta, \`url: \${import.meta.url}\`]`),
        registration('src/c.js', '/* import.meta */ return ["import.meta", /import.meta/.source, `import.meta`]'),
        registration('src/d.js', 'return [4]')
    ].join('\n')
    const rendered = renderPackets([{ code, filename: 'input.js', rows: [], importsChanged: false }])
    // Capture the values the runtime obtains when it invokes each registration with its own ID.
    const values: unknown[][] = []
    const scope = {
        catchUp() {
            values.push(['caught up'])
        },
        registerFactory(id: string, factory: (id: string) => unknown[]) {
            values.push(factory(id))
        }
    }
    runInNewContext(rendered, { __rolldown_runtime__: { beginPayload: () => scope } })
    assert.equal(values[1][0], values[1][1])
    assert.equal(
        JSON.stringify(values),
        JSON.stringify([
            ['caught up'],
            [{ url: 'src/a.js' }, { url: 'src/a.js' }, 1],
            [{ url: 'src/b.js' }, 'url: src/b.js'],
            ['import.meta', 'import.meta', 'import.meta'],
            [4]
        ])
    )
})

test('common-only platforms install named Page archives through local require', async () => {
    const page = resolveMiniPage({ path: 'detail', subpackage: 'extra' }, '.ttss')
    const wx = createWxMiniContract({
        target: 'wx',
        pages: [page.option],
        app: 'src/app.tsx',
        appJson: {},
        projectConfigJson: {}
    })
    const config = await resolveConfig({ configFile: false }, 'serve')
    const build = (code: string) =>
        createFactoryOutput(
            {
                contract: {
                    ...wx,
                    automaticSubpackages: 'common',
                    output: { ...wx.output, generateProjectSkeleton: () => [] }
                },
                pages: [page],
                getModuleInfo: () => null
            },
            config,
            [
                {
                    filename: 'input.js',
                    code,
                    importsChanged: true,
                    rows: [{ id: 'src/detail.tsx', imports: [], dynamicImports: [] }]
                }
            ],
            0,
            () => 0
        )
    await assert.rejects(build(prelude), /factory count/)
    const files = await build(`${prelude}\n${registration('src/detail.tsx', 'return import.meta.url')}`)
    const base = files.find((file) => file.fileName === 'hmr/base.js')
    const archive = files.find((file) => file.fileName === 'extra/common/vpt-factories.js')
    assert.ok(archive && base)
    assert.match(String(archive.source), /registerFactory/)
    assert.doesNotMatch(String(archive.source), /import\.meta/)
    assert.doesNotMatch(String(base.source), /registerFactory|require\.async/)
})
