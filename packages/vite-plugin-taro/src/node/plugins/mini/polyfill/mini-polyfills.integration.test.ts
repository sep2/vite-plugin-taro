import assert from 'node:assert/strict'
import { once } from 'node:events'
import { access, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createContext, runInContext } from 'node:vm'
import { walk } from 'oxc-walker'
import type { OutputChunk } from 'rolldown'
import { parseSync } from 'rolldown/utils'
import { build, createServer, normalizePath, type Plugin } from 'vite'
import type { VptOptions } from '../../../../options.ts'
import { interpreterServerEvent } from '../../../../runtime/mini/dev/modes/interpreter/interpreter-protocol.ts'
import { connectPageRuntime } from '../../../tests/connect-page-runtime.ts'
import { createMemoryBuildProject } from '../../../tests/create-memory-build-project.ts'
import { createTestProject } from '../../../tests/create-test-project.ts'
import { saveWatchedSource } from '../../../tests/save-watched-source.ts'
import { packageRequire } from '../../../utils/packages.ts'
import vpt from '../../../vpt.ts'
import type { HmrInfo } from '../dev/hmr-protocol.ts'
import { classifyMiniModule, miniPolyfillsId, rolldownRuntimeId, vptGlobalBindingId } from '../module/module.ts'

type MiniTarget = 'wx' | 'zfb' | 'tt'
type Mode = 'production' | 'devtools' | 'interpreter' | 'rebuild'
type NativeFile = Pick<OutputChunk, 'fileName' | 'code'>

const coreJsRoot = `${normalizePath(path.dirname(packageRequire.resolve('core-js/package.json')))}/`
const optionalPolyfills = ['web.url', 'es.array.at']
const miniTargets = ['wx', 'zfb', 'tt'] as const

function renderPageSource(marker: string): string {
    return `export default function Home() { return ${JSON.stringify(marker)} }`
}

/** Captures public build/server output; only patch probes materialize an editable page for the real watcher. */
async function compileFixture(
    target: MiniTarget,
    mode: Mode,
    polyfills: readonly string[],
    onDevReady?: (chunks: readonly NativeFile[], root: string) => Promise<void>
): Promise<readonly NativeFile[]> {
    const pageSource = renderPageSource('refreshed page 0')
    const files = {
        'src/probe.ts': `
            import { document as taroDocument } from 'vite-plugin-taro-runtime/runtime/mini'
            const url = new URL('child', 'https://example.com/dir/page')
            const params = new URLSearchParams('a=1&b=2&a=3')
            export const probe = {
                href: url.href,
                params: params.toString(),
                entries: [...params.entries()],
                at: typeof [].at === 'function' ? [1, 2].at(-1) : null,
                hostURL: URL === globalThis.URL,
                hostParams: URLSearchParams === globalThis.URLSearchParams,
                document: document === taroDocument,
                local: ((URL) => URL)('local'),
                structuredClone: typeof structuredClone
            }
        `,
        'src/app.tsx': `
            import { probe } from './probe.ts'
            globalThis.polyfillProbe = probe
            globalThis.readPerformanceNow = () => performance.now()
            export default function App({ children }) { return children }
        `,
        'src/pages/home/index.tsx': pageSource
    }
    using project = mode === 'production' ? createMemoryBuildProject(files) : undefined
    const root = project?.root ?? (await createTestProject('polyfills-'))
    const pagePath = normalizePath(path.join(root, 'src/pages/home/index.tsx'))
    // Development uses virtual modules except for the Page edited by native watcher probes.
    const sources: ReadonlyMap<string, string> = new Map(
        project ? [] : Object.entries(files).map(([file, source]) => [normalizePath(path.join(root, file)), source])
    )
    // This completion cell captures exactly one initial output graph; the server is closed before returning it.
    const output = Promise.withResolvers<readonly NativeFile[]>()
    const capture: Plugin = {
        name: 'test:polyfill-output',
        resolveId(id, importer) {
            const resolved = normalizePath(
                importer && id.startsWith('.') ? path.resolve(path.dirname(importer), id) : id
            )
            return sources.has(resolved) ? resolved : undefined
        },
        load(id) {
            // A patch test uses the real watcher and file loader for this one editable module.
            if (onDevReady && normalizePath(id) === pagePath) {
                return
            }
            return sources.get(normalizePath(id))
        },
        generateBundle: {
            order: 'post',
            handler(_options, bundle) {
                const chunks = Object.values(bundle).filter((item): item is OutputChunk => item.type === 'chunk')
                const globalEntry = chunks.find((chunk) => chunk.fileName === 'common/vpt-global.js')
                assert.ok(globalEntry?.isEntry)
                assert.equal(globalEntry.fileName, 'common/vpt-global.js')
                assert.deepEqual(
                    globalEntry.moduleIds,
                    [],
                    'the provider must be emitted outside the instrumented graph'
                )
                assert.deepEqual(globalEntry.imports, [])
                assert.doesNotMatch(
                    globalEntry.code,
                    /require\(|__rolldown_runtime__|registerGraph|createModuleHotContext/
                )
                assert.equal(chunks.filter((chunk) => chunk.code.includes('vpt.fake.global')).length, 1)
                const hasPolyfills = polyfills.length > 0
                const polyfillChunks = chunks.filter((chunk) =>
                    chunk.moduleIds.some((id) => normalizePath(id).startsWith(coreJsRoot))
                )
                assert.deepEqual(
                    polyfillChunks.map((chunk) => chunk.fileName),
                    hasPolyfills ? ['common/polyfills.js'] : [],
                    'core-js modules must stay in one dedicated polyfills file'
                )
                const polyfillChunk = chunks.find((chunk) => chunk.fileName === 'common/polyfills.js')
                assert.ok(polyfillChunk)
                assert.equal(polyfillChunk.isEntry, false, 'bootstrap owns polyfill loading, not a second entry root')
                for (const moduleId of polyfillChunk.moduleIds) {
                    assert.ok(
                        moduleId === miniPolyfillsId ||
                            moduleId === vptGlobalBindingId ||
                            normalizePath(moduleId).startsWith(coreJsRoot),
                        `Unrelated module in common/polyfills.js: ${moduleId}`
                    )
                }
                const runtimeChunk = chunks.find((chunk) => chunk.moduleIds.includes(rolldownRuntimeId))
                assert.ok(runtimeChunk)
                assert.equal(classifyMiniModule(runtimeChunk), 'amphibious')
                assert.ok(
                    !polyfillChunk.imports.includes('common/vendor.js'),
                    'pre-bootstrap polyfills must not depend on the framework capsule'
                )
                // Compiler-owned JavaScript assets execute through native require just like rendered chunks.
                const transport = bundle['common/vpt-transport.js']
                assert.ok(transport?.type === 'asset' && typeof transport.source === 'string')
                const files = [...chunks, { fileName: transport.fileName, code: transport.source }]
                // Alipay rejects import() at compile time, even inside an unused React Refresh export that Node can parse.
                for (const chunk of files) {
                    assert.doesNotMatch(chunk.code, /require\(["']common\/vpt-global\.js/, chunk.fileName)
                    const parsed = parseSync(chunk.fileName, chunk.code)
                    assert.deepEqual(parsed.errors, [])
                    walk(parsed.program, {
                        enter(node) {
                            assert.notEqual(
                                node.type,
                                'ImportExpression',
                                `${target} ${mode}: raw import() in ${chunk.fileName}`
                            )
                        }
                    })
                }
                output.resolve(files)
                if (mode !== 'production') {
                    // The Mini dev host deliberately writes regardless of build.write. These tests execute the captured
                    // chunks in a VM, so discard the bundle after all output assertions instead of writing a native project.
                    for (const fileName of Object.keys(bundle)) {
                        delete bundle[fileName]
                    }
                }
            }
        }
    }
    const options: VptOptions = {
        target,
        app: 'src/app.tsx',
        pages: [{ path: 'pages/home/index' }],
        appJson: {},
        projectConfigJson: {},
        polyfills,
        ...(mode === 'production' ? {} : { hmr: { mode } })
    }
    // Each fixture selects its React environment explicitly; Vite otherwise retains NODE_ENV from an earlier build in this process.
    const previousNodeEnv = process.env.NODE_ENV
    process.env.NODE_ENV = mode === 'production' ? 'production' : 'development'
    try {
        const config = {
            root,
            configFile: false as const,
            logLevel: 'silent' as const,
            plugins: [project?.plugin, vpt(options), capture],
            // The host writes metadata relative to outDir itself, so a relative default would pollute the package's dist.
            build: {
                outDir: path.join(root, 'dist'),
                write: false,
                minify: false as const,
                sourcemap: mode === 'production'
            },
            // Vite retries occupied ports when fixtures start concurrently.
            server: { host: '127.0.0.1' }
        }
        if (mode === 'production') {
            const result = await build(config)
            assert.ok(!Array.isArray(result) && 'output' in result)
            // Rolldown serializes final maps as assets and clears OutputChunk.map after generateBundle.
            const bootstrapMap = result.output.find((item) => item.fileName === 'common/bootstrap.js.map')
            assert.ok(bootstrapMap?.type === 'asset')
            const sourceMap: { mappings: string; sources: string[] } = JSON.parse(String(bootstrapMap.source))
            assert.ok(sourceMap.mappings.length > 0)
            assert.ok(sourceMap.sources.some((source) => source.endsWith('/mini/amphibious/bootstrap.ts')))
            const globalMap = result.output.find((item) => item.fileName === 'common/vpt-global.js.map')
            assert.ok(globalMap?.type === 'asset')
            const globalSourceMap: { mappings: string; sources: string[] } = JSON.parse(String(globalMap.source))
            assert.ok(globalSourceMap.mappings.length > 0)
            assert.ok(globalSourceMap.sources.some((source) => source.endsWith('/global/vpt-global.ts')))
            if (polyfills.length > 0) {
                const polyfillsMap = result.output.find((item) => item.fileName === 'common/polyfills.js.map')
                assert.ok(polyfillsMap?.type === 'asset')
                const map: { mappings: string; sources: string[] } = JSON.parse(String(polyfillsMap.source))
                assert.ok(map.mappings.length > 0)
                assert.ok(map.sources.length > 0)
            }
            await assert.rejects(access(path.join(root, 'dist')), { code: 'ENOENT' })
            return await output.promise
        } else {
            if (onDevReady) {
                await mkdir(path.dirname(pagePath), { recursive: true })
                await writeFile(pagePath, pageSource)
            }
            const server = await createServer(config)
            try {
                await server.listen()
                await onDevReady?.(await output.promise, root)
            } finally {
                await server.close()
            }
            // close() drains the listening action and its atomic metadata writes before inspecting the final file set.
            const files = (await readdir(root, { recursive: true, withFileTypes: true }))
                .filter((entry) => entry.isFile())
                .map((entry) => normalizePath(path.relative(root, path.join(entry.parentPath, entry.name))))
                .sort()
            const extension = { wx: 'wxss', zfb: 'acss', tt: 'ttss' }[target]
            assert.deepEqual(
                files,
                [
                    `dist/app.${extension}`,
                    `dist/assets/global.${extension}`,
                    ...(mode === 'rebuild' ? [] : ['dist/hmr/info.js']),
                    ...(mode === 'devtools' ? ['dist/hmr/patches.js'] : []),
                    `dist/pages/home/index.${extension}`,
                    ...(onDevReady ? ['src/pages/home/index.tsx'] : [])
                ],
                'Only the editable fixture page and host-owned style/HMR metadata may reach disk'
            )
        }
        return await output.promise
    } finally {
        if (previousNodeEnv === undefined) {
            delete process.env.NODE_ENV
        } else {
            process.env.NODE_ENV = previousNodeEnv
        }
        if (!project) {
            await rm(root, { recursive: true, force: true })
        }
    }
}

/** Evaluates emitted native files in a separate AppService-like realm with no browser DOM or dynamic code generation. */
function createAppRuntime(chunks: readonly NativeFile[], nativeURLs: boolean, target: MiniTarget) {
    // Add the host-published HMR files, which deliberately live outside Rolldown's chunk graph, to this fixture's source table.
    const sources = new Map(chunks.map((chunk) => [chunk.fileName, chunk.code]))
    sources.set('hmr/info.js', 'module.exports = { buildId: "test", endpoint: "ws://localhost/test" };')
    sources.set('hmr/patches.js', 'module.exports = undefined;')
    // Native CommonJS caching preserves one bootstrap execution across App, Page, and component entry points.
    const cache = new Map<string, { exports: unknown }>()
    // Record host lifecycle registrations to prove every emitted shell executes once, rather than returning an inert capsule.
    const registrations: string[] = []
    // These native socket callbacks are assigned only by the emitted HMR runtime and driven explicitly by each test.
    let onMessage: ((event: { data: string } | { message: string }) => void) | undefined
    // This append-only journal records acknowledgements emitted through the fake native socket.
    const reports: string[] = []
    const socket = {
        onOpen(listener: () => void) {
            listener()
        },
        onClose() {},
        onError() {},
        onMessage(listener: (event: { data: string } | { message: string }) => void) {
            onMessage = listener
        },
        send({ data }: { data: string }) {
            reports.push(data)
        },
        close() {}
    }
    // The emitted Taro runtime must install one query listener before native App/Page registration.
    const queryListeners: ((event: { query: Record<string, unknown> }) => void)[] = []
    const host = {
        connectSocket: () => socket,
        onBeforePageLoad(listener: (event: { query: Record<string, unknown> }) => void) {
            queryListeners.push(listener)
        }
    }
    const context = createContext(
        {
            // Taro's development renderer advertises DevTools on every isolated startup; only diagnostics matter here.
            console: { ...console, info() {} },
            setTimeout,
            clearTimeout,
            wx: host,
            my: host,
            tt: host,
            App() {
                assert.equal(queryListeners.length, 1, 'Taro query capture precedes native App registration')
                registrations.push('App')
            },
            Page() {
                assert.equal(queryListeners.length, 1, 'Page activation shares the App query listener')
                registrations.push('Page')
            },
            Component(config: object) {
                assert.ok(config, 'native entries use object-form Component registration')
                registrations.push('Component')
            },
            getCurrentPages: () => [],
            ...(nativeURLs ? { URL, URLSearchParams } : {})
        },
        { codeGeneration: { strings: false, wasm: false } }
    )
    // Only this isolated realm loses the optional prototype method; Node and other App runtime instances retain their native built-ins.
    runInContext(
        `
        globalThis.global = globalThis;
        delete Array.prototype.at;
        // Count discovery attempts in this realm, independently of native module cache lookups.
        this.globalDiscoveries = 0;
        const nativeDefineProperty = Object.defineProperty;
        Object.defineProperty = (object, key, descriptor) => {
            if (key === '__vpt_global__') { globalDiscoveries += 1; }
            return nativeDefineProperty(object, key, descriptor);
        };
    `,
        context
    )

    function evaluate(fileName: string): unknown {
        const existing = cache.get(fileName)
        if (existing) {
            return existing.exports
        }
        const source = sources.get(fileName)
        assert.ok(source !== undefined, `Missing native file: ${fileName}`)
        // Insert the mutable exports cell before traversing requires to reproduce CommonJS cycles.
        const module: { exports: unknown } = { exports: {} }
        cache.set(fileName, module)
        const require = (specifier: string) =>
            evaluate(path.posix.normalize(path.posix.join(path.posix.dirname(fileName), specifier)))
        const execute: unknown = runInContext(`(function(require, module, exports) {\n${source}\n})`, context, {
            filename: fileName
        })
        assert.ok(typeof execute === 'function')
        execute(require, module, module.exports)
        return module.exports
    }

    return {
        evaluate,
        reloadPage(fileName: string) {
            // DevTools runs the native Page entry again while the shared App runtime stays loaded.
            cache.delete(fileName)
            evaluate(fileName)
        },
        read(expression: string): unknown {
            return runInContext(expression, context)
        },
        json(expression: string): unknown {
            return JSON.parse(runInContext(`JSON.stringify(${expression})`, context))
        },
        sendPatch(code: string) {
            assert.ok(onMessage)
            const data = JSON.stringify({
                type: 'custom',
                event: interpreterServerEvent,
                data: { buildId: 'test', patches: [{ seq: 1, changedIds: ['probe'], code }] }
            })
            onMessage(target === 'zfb' ? { message: data } : { data })
        },
        reports,
        registrations,
        queryListeners
    }
}

/** The standalone polyfills file installs the selection without needing SystemJS, App registration, or an application capsule. */
function assertPolyfilledBootstrap(
    chunks: readonly NativeFile[],
    target: MiniTarget,
    structuredClone: 'function' | 'undefined'
): void {
    const runtime = createAppRuntime(chunks, false, target)
    runtime.evaluate('common/polyfills.js')
    assert.equal(runtime.read('typeof System'), 'undefined')
    assert.equal(runtime.read('typeof URL'), 'function')
    assert.equal(runtime.read('typeof URLSearchParams'), 'function')
    assert.equal(runtime.read('[1, 2].at(-1)'), 2)
    assert.equal(runtime.read('typeof structuredClone'), structuredClone)
    assert.equal(runtime.read('typeof globalThis.polyfillProbe'), 'undefined')
    const installedURL = runtime.read('URL')
    runtime.evaluate('common/bootstrap.js')
    assert.equal(runtime.queryListeners.length, 0, 'query capture is initialized by the Taro application runtime')
    assert.equal(runtime.read('URL'), installedURL)
}

function assertPolyfilledApp(
    runtime: ReturnType<typeof createAppRuntime>,
    structuredClone: 'function' | 'undefined'
): void {
    runtime.evaluate('app.js')
    assert.deepEqual(runtime.json('polyfillProbe'), {
        href: 'https://example.com/dir/child',
        params: 'a=1&b=2&a=3',
        entries: [
            ['a', '1'],
            ['b', '2'],
            ['a', '3']
        ],
        at: 2,
        hostURL: true,
        hostParams: true,
        document: true,
        local: 'local',
        structuredClone
    })
    const installedURL = runtime.read('URL')
    runtime.evaluate('pages/home/index.js')
    runtime.evaluate('comp.js')
    runtime.evaluate('custom-wrapper.js')
    assert.deepEqual(runtime.registrations, ['App', 'Page', 'Component', 'Component'])
    assert.equal(runtime.queryListeners.length, 1, 'all capsules share one native query listener')
    assert.equal(runtime.read('URL'), installedURL)
    assert.equal(runtime.read('this["__core-js_shared__"].versions.length'), 1)
}

for (const target of miniTargets) {
    test(`${target}: selected production APIs install before dependencies without replacing native URL constructors`, async () => {
        const chunks = await compileFixture(target, 'production', [...optionalPolyfills, 'es.array.at'])
        assertPolyfilledBootstrap(chunks, target, 'undefined')
        const missing = createAppRuntime(chunks, false, target)
        assertPolyfilledApp(missing, 'undefined')
        const native = createAppRuntime(chunks, true, target)
        assertPolyfilledApp(native, 'undefined')
        assert.equal(native.read('URL'), URL)
        assert.equal(native.read('URLSearchParams'), URLSearchParams)

        // Enter through the real App/Page/Component shells, without a host globalThis alias or a manual System import.
        for (const setup of ['delete this.globalThis;', 'let globalThis;']) {
            const recovered = createAppRuntime(chunks, false, target)
            recovered.read(setup)
            assertPolyfilledApp(recovered, 'undefined')
            assert.equal(recovered.read('typeof globalThis'), 'undefined')
        }
    })

    for (const mode of ['devtools', 'interpreter', 'rebuild'] as const) {
        test(`${target}: ${mode} installs optional APIs before the app and exposes them to HMR`, async (t) => {
            const chunks = await compileFixture(target, mode, [
                ...optionalPolyfills,
                'web.structured-clone',
                'web.queue-microtask'
            ])
            assertPolyfilledBootstrap(chunks, target, 'function')
            // Reuse the emitted graph, but give every host configuration its own VM context and CommonJS cache.
            // Each case requires successful startup; asserting the current exception would hide the missing runtime binding.
            for (const { name, setup, globalType } of [
                { name: 'native globalThis', setup: '', globalType: 'object' },
                { name: 'deleted globalThis', setup: 'delete this.globalThis;', globalType: 'undefined' },
                { name: 'shadowed globalThis', setup: 'let globalThis;', globalType: 'undefined' }
            ]) {
                await t.test(name, () => {
                    const runtime = createAppRuntime(chunks, false, target)
                    runtime.read(setup)
                    assert.equal(runtime.read('typeof globalThis'), globalType)
                    const provider = runtime.evaluate('common/vpt-global.js')
                    assert.ok(provider && typeof provider === 'object')
                    assert.strictEqual(Reflect.get(provider, 'vptGlobal'), runtime.read('this'))
                    assert.equal(runtime.read('typeof __rolldown_runtime__'), 'undefined')
                    assert.deepEqual(runtime.registrations, [])
                    // Record the install target inside this VM context, then restore Reflect before exercising any HMR patches.
                    runtime.read(`
                        let runtimeGlobal;
                        const nativeReflectSet = Reflect.set;
                        Reflect.set = (target, key, ...args) => {
                            if (key === '__rolldown_runtime__') {
                                runtimeGlobal = target;
                            }
                            return nativeReflectSet(target, key, ...args);
                        };
                    `)
                    assertPolyfilledApp(runtime, 'function')
                    runtime.read('Reflect.set = nativeReflectSet;')
                    const globalEntry = runtime.evaluate('common/vpt-global.js')
                    assert.ok(globalEntry && typeof globalEntry === 'object')
                    assert.strictEqual(Reflect.get(globalEntry, 'vptGlobal'), runtime.read('runtimeGlobal'))
                    assert.strictEqual(runtime.read('runtimeGlobal'), runtime.read('this'))
                    assert.equal(runtime.read('typeof queueMicrotask'), 'function')
                    if (mode === 'interpreter') {
                        runtime.read(`
                            __rolldown_runtime__.registerGraph({ ids: ['probe'], localCount: 1, edges: [[]], dynamicEdges: [[]] });
                            __rolldown_runtime__.registerModule('probe', { exports: {} });
                            __rolldown_runtime__.createModuleHotContext('probe').accept();
                        `)
                        runtime.sendPatch(`
                            __rolldown_runtime__.registerFactory('probe', function(moduleId) {
                                __rolldown_runtime__.registerModule(moduleId, { exports: {
                                    href: new URL('child', 'https://example.com/dir/page').href,
                                    clone: structuredClone({ value: [1, 2].at(-1) })
                                } });
                                __rolldown_runtime__.createModuleHotContext(moduleId).accept();
                            });
                        `)
                        assert.deepEqual(runtime.json('__rolldown_runtime__.loadExports("probe")'), {
                            href: 'https://example.com/dir/child',
                            clone: { value: 2 }
                        })
                        assert.ok(runtime.reports.some((report) => JSON.parse(report).data.kind === 'applied'))
                    }
                    assert.equal(runtime.read('typeof globalThis'), globalType, 'startup must not install a host alias')
                    assert.equal(runtime.read('globalDiscoveries'), 0)
                })
            }
        })
    }
}

for (const target of miniTargets) {
    for (const mode of ['production', 'devtools', 'interpreter', 'rebuild'] as const) {
        test(`${target} ${mode}: the empty selection keeps core-js out while development retains its microtask fallback`, async (t) => {
            const chunks = await compileFixture(target, mode, [])
            const missing = createAppRuntime(chunks, false, target)
            assert.throws(() => missing.evaluate('app.js'), { name: 'ReferenceError', message: 'URL is not defined' })
            assert.equal(missing.read('typeof URLSearchParams'), 'undefined')

            const runtime = createAppRuntime(chunks, true, target)
            runtime.evaluate('common/bootstrap.js')
            assert.equal(runtime.read('typeof globalThis.polyfillProbe'), 'undefined')
            assert.equal(runtime.read('typeof queueMicrotask'), mode === 'production' ? 'undefined' : 'function')
            assert.equal(runtime.read('typeof globalThis["__core-js_shared__"]'), 'undefined')
            if (mode !== 'production') {
                await assertMicrotaskQueue(runtime)
            }

            runtime.evaluate('app.js')
            assert.equal(
                Array.isArray(runtime.evaluate('common/vendor.js')),
                true,
                'vendor must export a capsule registration'
            )
            assert.equal(runtime.read('URL'), URL)
            assert.equal(runtime.read('URLSearchParams'), URLSearchParams)
            assert.equal(runtime.read('typeof Array.prototype.at'), 'undefined')
            assert.deepEqual(runtime.json('polyfillProbe'), {
                href: 'https://example.com/dir/child',
                params: 'a=1&b=2&a=3',
                entries: [
                    ['a', '1'],
                    ['b', '2'],
                    ['a', '3']
                ],
                at: null,
                hostURL: true,
                hostParams: true,
                document: true,
                local: 'local',
                structuredClone: 'undefined'
            })
            // Fixed clocks in this isolated VM context distinguish the development rewrite from production's original call.
            assert.equal(
                runtime.read('globalThis.performance = { now: () => 123 }; Date.now = () => 456; readPerformanceNow()'),
                mode === 'production' ? 123 : 456
            )

            const native = createAppRuntime(chunks, true, target)
            const nativeQueue = native.read(
                'globalThis.queueMicrotask = (callback) => { void Promise.resolve().then(callback) }'
            )
            native.evaluate('app.js')
            assert.equal(native.read('queueMicrotask'), nativeQueue)

            for (const setup of ['delete this.globalThis;', 'let globalThis;']) {
                await t.test(`recovers the host with a frozen prototype: ${setup}`, async () => {
                    const restricted = createAppRuntime(chunks, true, target)
                    restricted.read(`
                        ${setup}
                        Object.preventExtensions(Object.prototype);
                        this.diagnostics = [];
                        this.console = { ...console, error: (...args) => diagnostics.push(args) };
                    `)
                    const provider = restricted.evaluate('common/vpt-global.js')
                    assert.ok(provider && typeof provider === 'object')
                    restricted.read('const sharedGlobal = this;')
                    assert.strictEqual(Reflect.get(provider, 'vptGlobal'), restricted.read('sharedGlobal'))
                    assert.equal(restricted.read('Object[Symbol.for("vpt.fake.global")]'), undefined)
                    restricted.evaluate('common/bootstrap.js')
                    restricted.evaluate('app.js')
                    restricted.evaluate('pages/home/index.js')
                    restricted.evaluate('comp.js')
                    restricted.evaluate('custom-wrapper.js')
                    assert.deepEqual(restricted.registrations, ['App', 'Page', 'Component', 'Component'])
                    assert.equal(restricted.read('sharedGlobal.polyfillProbe.href'), 'https://example.com/dir/child')
                    assert.equal(restricted.read('typeof globalThis'), 'undefined')
                    assert.equal(
                        restricted.read('typeof __rolldown_runtime__'),
                        mode === 'production' ? 'undefined' : 'object'
                    )
                    assert.equal(
                        restricted.read('typeof queueMicrotask'),
                        mode === 'production' ? 'undefined' : 'function'
                    )
                    if (mode !== 'production') {
                        assert.equal(restricted.read('typeof sharedGlobal.__rolldown_runtime__'), 'object')
                        restricted.read(`
                            this.microtaskOrder = ['sync'];
                            sharedGlobal.queueMicrotask(() => microtaskOrder.push('queued'));
                            microtaskOrder.push('after-schedule');
                        `)
                        assert.deepEqual(restricted.json('microtaskOrder'), ['sync', 'after-schedule'])
                        await Promise.resolve()
                        assert.deepEqual(restricted.json('microtaskOrder'), ['sync', 'after-schedule', 'queued'])
                    }
                    assert.equal(restricted.read('globalDiscoveries'), 0)
                    assert.equal(restricted.read('diagnostics.length'), 0)
                })
            }
        })
    }

    test(`${target}: production can opt into queueMicrotask without other APIs`, async () => {
        const chunks = await compileFixture(target, 'production', ['web.queue-microtask'])
        const runtime = createAppRuntime(chunks, true, target)
        runtime.evaluate('common/bootstrap.js')
        await assertMicrotaskQueue(runtime)
        assert.throws(() => runtime.read('queueMicrotask()'), { name: 'TypeError' })
        assert.throws(() => runtime.read('queueMicrotask(null)'), { name: 'TypeError' })
        const installedQueue = runtime.read('queueMicrotask')
        runtime.evaluate('app.js')
        runtime.evaluate('pages/home/index.js')
        runtime.evaluate('comp.js')
        assert.equal(runtime.read('queueMicrotask'), installedQueue)
        assert.equal(runtime.read('globalThis["__core-js_shared__"].versions.length'), 1)
        assert.equal(runtime.read('typeof Array.prototype.at'), 'undefined')
    })
}

test('WX DevTools can re-register the Page shell without a duplicate module warning', async () => {
    const chunks = await compileFixture('wx', 'devtools', [])
    const runtime = createAppRuntime(chunks, true, 'wx')
    runtime.evaluate('app.js')
    runtime.evaluate('pages/home/index.js')
    runtime.read('console.warn = message => { throw new Error(message) }')
    runtime.reloadPage('pages/home/index.js')
    runtime.reloadPage('pages/home/index.js')
    assert.deepEqual(runtime.registrations, ['App', 'Page', 'Page', 'Page'])

    // Ordinary modules must still trigger Rolldown's duplicate registration diagnostic.
    assert.throws(
        () =>
            runtime.read(`
            const runtime = globalThis.__rolldown_runtime__
            for (const id of ['ordinary', 'ordinary']) {
                runtime.createModuleHotContext(id)
                runtime.registerModule(id)
            }
        `),
        /ordinary ran a second time/
    )
})

for (const target of miniTargets) {
    test(`${target}: a real React Refresh patch uses the recovered host even with a frozen prototype`, async () => {
        await compileFixture(target, 'devtools', [], async (chunks, root) => {
            const patchesPath = path.join(root, 'dist/hmr/patches.js')
            await waitForPatchSource(patchesPath, 'module.exports')
            const infoSource = await waitForPatchSource(path.join(root, 'dist/hmr/info.js'), 'buildId')
            const info: HmrInfo = JSON.parse(infoSource.slice('module.exports = Object.freeze('.length, -');\n'.length))
            const socket = new WebSocket(info.endpoint, ['vite-hmr'])
            await once(socket, 'open', { signal: AbortSignal.timeout(5000) })
            connectPageRuntime(socket, info)
            const runtimes = [false, true].map((restricted) => {
                const runtime = createAppRuntime(chunks, true, target)
                if (restricted) {
                    runtime.read(`
                        delete this.globalThis;
                        Object.preventExtensions(Object.prototype);
                        this.console = { ...console, error() {} };
                    `)
                }
                const provider = runtime.evaluate('common/vpt-global.js')
                assert.ok(provider && typeof provider === 'object')
                runtime.read('const sharedGlobal = this;')
                assert.strictEqual(Reflect.get(provider, 'vptGlobal'), runtime.read('sharedGlobal'))
                runtime.evaluate('app.js')
                runtime.evaluate('pages/home/index.js')
                return runtime
            })
            const pagePath = normalizePath(path.join(root, 'src/pages/home/index.tsx'))
            // Rolldown's default cwd is the test process cwd; the emitted Page module ID is relative to it.
            const pageModuleId = normalizePath(path.relative(process.cwd(), pagePath))
            for (const seq of [1, 2]) {
                // Both cold and patched Refresh boundaries must arm their next accept callback in a microtask.
                await Promise.resolve()
                const marker = `refreshed page ${seq}`
                await saveWatchedSource(pagePath, renderPageSource(marker))
                const source = await waitForPatchSource(patchesPath, marker)
                assert.match(source, /validateRefreshBoundaryAndEnqueueUpdate/)
                assert.doesNotMatch(source, /vpt\.fake\.global|common\/vpt-global\.js/)
                for (const runtime of runtimes) {
                    // Keep real factories and IDs; append the observed empty-update shape after the final edit.
                    // That transport patch must not determine which module's exports the test reads.
                    const result: unknown = runtime.read(`(() => {
                        const module = { exports: {} };
                        ${source}
                        const patches = module.exports.patches;
                        if (${seq === 2}) {
                            patches.push({ seq: patches[patches.length - 1].seq + 1, changedIds: [], factory() {} });
                        }
                        const runtime = sharedGlobal.__rolldown_runtime__;
                        runtime.applyPatches({ ...module.exports, buildId: 'test' });
                        return [runtime.loadExports(${JSON.stringify(pageModuleId)}).default(), patches[patches.length - 1].seq];
                    })()`)
                    assert.ok(Array.isArray(result) && typeof result[0] === 'string' && typeof result[1] === 'number')
                    const [rendered, appliedSeq] = result
                    const reports = runtime.reports.map((report) => JSON.parse(report).data)
                    assert.ok(
                        reports.some((report) => report.kind === 'applied' && report.seq === appliedSeq),
                        JSON.stringify(reports)
                    )
                    assert.equal(
                        reports.some((report) => report.kind === 'rebuild'),
                        false
                    )
                    assert.equal(rendered, marker)
                }
            }
        })
    })
}

/** The dev host publishes metadata asynchronously, after bundle capture, and replaces patch files atomically. */
async function waitForPatchSource(fileName: string, marker: string): Promise<string> {
    // C8 instrumentation stretches consecutive DevEngine patch builds; still fail if the requested marker never publishes.
    const deadline = Date.now() + 30_000
    while (true) {
        assert.ok(Date.now() < deadline, `Timed out waiting for patch source containing ${marker}`)
        const source = await readFile(fileName, 'utf8').catch((error: unknown) => {
            assert.ok(error instanceof Error && 'code' in error && error.code === 'ENOENT')
            return ''
        })
        if (source.includes(marker)) {
            return source
        }
        await delay(10)
    }
}

async function assertMicrotaskQueue(runtime: ReturnType<typeof createAppRuntime>): Promise<void> {
    assert.equal(runtime.read('typeof queueMicrotask'), 'function')
    // This context-local journal records callback order without changing the test runner's globals.
    runtime.read(`
        globalThis.microtaskOrder = ['sync'];
        queueMicrotask(() => microtaskOrder.push('first'));
        queueMicrotask(() => microtaskOrder.push('second'));
        microtaskOrder.push('after-schedule');
    `)
    assert.deepEqual(runtime.json('microtaskOrder'), ['sync', 'after-schedule'])
    await Promise.resolve()
    assert.deepEqual(runtime.json('microtaskOrder'), ['sync', 'after-schedule', 'first', 'second'])
}

test('a prototype-only selection does not install unselected URL APIs', async () => {
    const chunks = await compileFixture('wx', 'production', ['es.array.at'])
    const runtime = createAppRuntime(chunks, false, 'wx')
    assert.throws(() => runtime.evaluate('app.js'), { name: 'ReferenceError', message: 'URL is not defined' })
    assert.equal(runtime.read('[1, 2].at(-1)'), 2)
    assert.equal(runtime.read('typeof globalThis.URL'), 'undefined')
    assert.equal(runtime.read('typeof globalThis.URLSearchParams'), 'undefined')
})
