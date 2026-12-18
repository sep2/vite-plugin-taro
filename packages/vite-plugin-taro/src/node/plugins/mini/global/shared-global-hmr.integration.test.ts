import assert from 'node:assert/strict'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { constants, createContext, runInContext } from 'node:vm'
import type { OutputChunk } from 'rolldown'
import { dev } from 'rolldown/experimental'
import { DevRuntime } from 'rolldown/experimental/runtime'
import { normalizePath } from 'vite'
import { projectTempDir } from '../../../tests/project-temp-dir.ts'
import { saveWatchedSource } from '../../../tests/save-watched-source.ts'
import { createFactoryGraphPlugin, type FactoryPacket } from '../dev/factory-graph.ts'
import { vptGlobalBindingId, vptGlobalOutputPath } from '../module/module.ts'
import { renderNative } from '../render/native.ts'
import { createMiniGlobalPlugin } from './create-mini-global-plugin.ts'

/** Factory registration is real; this fixture exercises imports and globals rather than React Refresh callbacks. */
class RegistrationRuntime extends DevRuntime {
    override createModuleHotContext(_moduleId: string): Readonly<{ accept: () => void }> {
        return { accept() {} }
    }
}

function moduleSource(value: number): string {
    return `export const root = globalThis; export const value = ${value}; if (import.meta.hot) { import.meta.hot.accept(); }`
}

/** Execute the complete emitted graph without manually registering the global facade or installing a globalThis alias. */
function createRuntimeContext(chunks: readonly OutputChunk[], setup: string) {
    const context = createContext(constants.DONT_CONTEXTIFY, { codeGeneration: { strings: false, wasm: false } })
    const runtime = Object.assign(new RegistrationRuntime('global-test'), { vptGlobal: context })
    context.__createRuntime = (global: unknown) => {
        assert.equal(global, context)
        context.__rolldown_runtime__ = runtime
        return runtime
    }
    runInContext(
        `
        this.discoveries = 0;
        const nativeDefine = Object.defineProperty;
        Object.defineProperty = (object, key, descriptor) => {
            if (key === '__vpt_global__') { discoveries += 1; }
            return nativeDefine(object, key, descriptor);
        };
        ${setup}
    `,
        context
    )
    const files = new Map(chunks.map((chunk) => [chunk.fileName, chunk.code]))
    // The native loader owns these mutable exports cells, including registration before traversing dependency edges.
    const modules = new Map<string, { exports: unknown }>()
    function load(fileName: string): unknown {
        const cached = modules.get(fileName)
        if (cached) {
            return cached.exports
        }
        const source = files.get(fileName)
        assert.ok(source !== undefined, `Missing native file: ${fileName}`)
        const module: { exports: unknown } = { exports: {} }
        modules.set(fileName, module)
        const execute: unknown = runInContext(`(function(require, module, exports) {\n${source}\n})`, context)
        assert.ok(typeof execute === 'function')
        execute(
            (request: string) => load(path.posix.join(path.posix.dirname(fileName), request)),
            module,
            module.exports
        )
        return module.exports
    }
    return { context, runtime, load }
}

test('real HMR factories reuse the registered binding without rediscovering the global', async (t) => {
    const root = await realpath(await mkdtemp(path.join(projectTempDir, 'vpt-shared-global-')))
    t.after(() => rm(root, { recursive: true, force: true }))
    const entry = path.join(root, 'entry.js')
    await writeFile(entry, moduleSource(1))
    const [globalPlugin, globalDevPlugin] = createMiniGlobalPlugin({
        getPhysicalChunkId(chunk) {
            assert.ok(typeof chunk !== 'string')
            return chunk.fileName
        }
    })
    // DevEngine callbacks append actual patches and failures; each full output replaces the immutable baseline snapshot.
    const factories = createFactoryGraphPlugin()
    const patches: FactoryPacket[] = []
    const failures: unknown[] = []
    let chunks: readonly OutputChunk[] = []
    const engine = await dev(
        {
            cwd: root,
            input: entry,
            transform: { inject: { globalThis: [vptGlobalBindingId, 'vptGlobal'] } },
            experimental: {
                devMode: {
                    lazy: false,
                    implement: `import { vptGlobal } from "${vptGlobalOutputPath}"; __rolldown_runtime__ = __createRuntime(vptGlobal);`
                }
            },
            plugins: [
                factories.plugin,
                {
                    name: globalPlugin.name,
                    resolveId: globalPlugin.resolveId,
                    load: globalPlugin.load,
                    generateBundle: globalPlugin.generateBundle
                },
                { name: globalDevPlugin.name, load: globalDevPlugin.load, renderChunk: globalDevPlugin.renderChunk },
                {
                    name: 'test:capture-global-output',
                    // Match Mini's native execution boundary without requesting unsupported CommonJS dev output.
                    renderChunk: {
                        order: 'post',
                        handler(code, chunk, _output, meta) {
                            return renderNative({
                                code,
                                chunk,
                                chunks: meta.chunks,
                                getPhysicalChunkId(chunk) {
                                    assert.ok(typeof chunk !== 'string')
                                    return chunk.fileName
                                },
                                sourcemap: false
                            })
                        }
                    },
                    generateBundle: {
                        order: 'post',
                        handler(_options, bundle) {
                            chunks = Object.values(bundle).filter(
                                (output): output is OutputChunk => output.type === 'chunk'
                            )
                        }
                    }
                }
            ]
        },
        {
            format: 'es',
            entryFileNames: 'nested/[name]-[hash].js',
            chunkFileNames: 'nested/shared/[name]-[hash].js',
            minify: true
        },
        {
            rebuildStrategy: 'never',
            watch: { skipWrite: true, watcher: { useDebounce: true } },
            onHmrUpdates(result) {
                if (result instanceof Error) {
                    failures.push(result)
                    return
                }
                const { update } = result
                if (update.type === 'Changed') {
                    void factories.graph.render(engine, update.gen, update.staleIds).then(
                        (packets) => patches.push(...packets),
                        (error) => failures.push(error)
                    )
                } else if (update.type === 'FullReload') {
                    failures.push(update)
                }
            }
        }
    )
    t.after(() => engine.close())
    await engine.run()
    await engine.ensureCurrentBuildFinish()
    const main = chunks.find((chunk) => normalizePath(chunk.facadeModuleId ?? '') === normalizePath(entry))
    assert.ok(main)
    const runtimeContexts = ['', 'delete this.globalThis;', 'let globalThis;'].map((setup) => {
        const fixture = createRuntimeContext(chunks, setup)
        const exports = fixture.load(main.fileName)
        assert.ok(exports && typeof exports === 'object')
        assert.equal(Reflect.get(exports, 'root'), runInContext('this', fixture.context))
        assert.equal(Reflect.get(exports, 'value'), 1)
        return fixture
    })

    await saveWatchedSource(entry, moduleSource(2))
    const deadline = Date.now() + 10_000
    while (patches.length === 0) {
        assert.deepEqual(failures, [])
        assert.ok(Date.now() < deadline, 'Timed out waiting for the generated global-using patch')
        await delay(10)
    }
    await engine.ensureCurrentBuildFinish()
    assert.deepEqual(failures, [])
    assert.equal(patches.length, 1)
    const patch = patches[0]
    assert.deepEqual(patch.rows, [], 'Only the initial output needs package placement rows')
    assert.match(patch.code, /vpt:global-binding/)
    assert.doesNotMatch(patch.code, /common\/vpt-global\.js|vpt\.fake\.global|require\(/)
    for (const [index, fixture] of runtimeContexts.entries()) {
        runInContext(patch.code, fixture.context)
        assert.ok(fixture.runtime.hasFactory('entry.js'))
        fixture.runtime.removeModuleCache('entry.js')
        const exports = fixture.runtime.initModule('entry.js')
        assert.equal(exports.root, runInContext('this', fixture.context))
        assert.equal(exports.value, 2)
        assert.equal(runInContext('discoveries', fixture.context), 0)
        assert.equal(runInContext('typeof globalThis', fixture.context), index === 0 ? 'object' : 'undefined')
    }
})
