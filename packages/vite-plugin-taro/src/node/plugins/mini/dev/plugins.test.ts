import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveConfig } from 'vite'
import type { MiniContract, RuntimeContract } from '../mini-contract.ts'
import { pageComponentId } from '../module/module.ts'
import { createMiniStylePlugin } from '../styles/plugins.ts'
import { createMiniDevelopmentPlugin } from './plugins.ts'

const runtimeModules = {
    devtoolsHmrRuntime: '/runtime/devtools-hmr.ts',
    interpreterHmrRuntime: '/runtime/interpreter-hmr.ts'
} satisfies RuntimeContract

const contract = {
    options: {
        target: 'wx',
        app: 'src/app.tsx',
        pages: [],
        appJson: {},
        projectConfigJson: {}
    },
    supportsPagePrerender: true,
    automaticSubpackages: 'any',
    define: {},
    taro: {
        hostPath: '/runtime/host.ts',
        env: 'fixture',
        componentsReactPath: '/runtime/components-react.ts',
        targetRuntimePath: '/runtime/target.ts'
    },
    runtime: runtimeModules,
    styles: { ext: '.native.css' },
    output: {
        projectConfigFilename: 'project.fixture.json',
        projectPrivateConfigFilename: 'project.private.fixture.json',
        generateProjectSkeleton() {
            return []
        }
    },
    override: []
} satisfies MiniContract

test('preserves physical outputs and composes the selected mode across development restarts', async () => {
    const config = await resolveConfig(
        {
            configFile: false,
            plugins: createMiniDevelopmentPlugin(contract, createMiniStylePlugin(contract), [])
        },
        'serve'
    )

    assert.equal(config.build.emptyOutDir, false)
    assert.ok(config.plugins.some((plugin) => plugin.name === 'vpt:mini-page-shell-hmr'))
    assert.ok(config.plugins.some((plugin) => plugin.name === 'vpt:factory-entries'))
})

test('composes rebuild mode without patch transforms', async () => {
    const rebuildContract = {
        ...contract,
        options: {
            ...contract.options,
            hmr: { mode: 'rebuild' }
        }
    } satisfies MiniContract
    const config = await resolveConfig(
        {
            configFile: false,
            plugins: createMiniDevelopmentPlugin(rebuildContract, createMiniStylePlugin(rebuildContract), [])
        },
        'serve'
    )

    assert.ok(!config.plugins.some((plugin) => plugin.name === 'vpt:mini-page-shell-hmr'))
    assert.ok(!config.plugins.some((plugin) => plugin.name === 'vpt:factory-entries'))
})

test('does not inject Page HMR into a build run in development mode', async () => {
    const config = await resolveConfig(
        {
            configFile: false,
            mode: 'development',
            plugins: createMiniDevelopmentPlugin(contract, createMiniStylePlugin(contract), [])
        },
        'build'
    )
    assert.ok(!config.plugins.some((plugin) => plugin.name === 'vpt:factory-entries'))
})

test('reports a Page capsule whose component cannot be resolved', async () => {
    const config = await resolveConfig(
        {
            configFile: false,
            plugins: createMiniDevelopmentPlugin(contract, createMiniStylePlugin(contract), [])
        },
        'serve'
    )
    const plugin = config.plugins.find((candidate) => candidate.name === 'vpt:factory-entries')
    assert.ok(plugin)
    const transform = plugin.transform
    assert.ok(transform && typeof transform === 'object')

    const capsuleId = '/runtime/page-capsule.ts?route=pages%2Fhome%2Findex'
    await assert.rejects(
        Reflect.apply(
            transform.handler,
            {
                resolve: async (id: string, importer: string) => {
                    assert.equal(id, pageComponentId)
                    assert.equal(importer, capsuleId)
                    return null
                }
            },
            ['host.createPage(PageComponent)', capsuleId]
        ),
        /Failed to resolve PageComponent imported by/
    )
})
