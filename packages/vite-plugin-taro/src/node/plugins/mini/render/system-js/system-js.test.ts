import assert from 'node:assert/strict'
import { SourceMap } from 'node:module'
import test from 'node:test'
import { type PluginItem, type PluginTarget, transformSync } from '@babel/core'
import transformDynamicImport from '@babel/plugin-transform-dynamic-import'
import transformModulesSystemjs from '@babel/plugin-transform-modules-systemjs'
import { build } from 'rolldown'
import { minifySync } from 'rolldown/utils'
import { System as capsuleSystem } from '../../../../../runtime/mini/systemjs/system-core.js'
import { transformSystemJs } from './system-js.ts'

type ModuleNamespace = Record<string, unknown>
type ExportBinding = (nameOrValues: string | ModuleNamespace, value?: unknown) => unknown
type RegistrationDeclaration = (
    exportBinding: ExportBinding,
    context: Readonly<{ import(reference: string): Promise<ModuleNamespace>; meta: Readonly<{ url: string }> }>
) => Readonly<{
    execute(): void | PromiseLike<void>
    setters?: Array<(namespace: ModuleNamespace) => void>
}>
type Registration = readonly [readonly string[], RegistrationDeclaration]
type Instance = Readonly<{
    beforeExecute: ModuleNamespace
    namespace: ModuleNamespace
    publications: readonly string[]
}>

/** Babel is retained only as the semantic oracle for observable SystemJS behavior and publication order. */
const babelPlugins: PluginItem[] = [transformDynamicImport, transformModulesSystemjs as PluginTarget]

test('matches Babel for mutable exports, aliases, shadowing, and declaration-time functions', async () => {
    const code = await buildFinalChunk(`
        let count = 1
        function prefix() { return ++count }
        function postfix() { return count++ }
        function assign(value) { return count = value }
        function shadow() { let count = 20; return count++ }
        var unset
        export { assign, count, count as value, postfix, prefix, shadow, unset }
    `)

    await compareOracle(
        code,
        async ({ namespace }) => {
            const prefix = requireFunction(namespace.prefix)
            const postfix = requireFunction(namespace.postfix)
            const assign = requireFunction(namespace.assign)
            const shadow = requireFunction(namespace.shadow)
            const observations = [namespace.count, namespace.value, namespace.unset]
            observations.push(prefix(), namespace.count, namespace.value)
            observations.push(postfix(), namespace.count, namespace.value)
            observations.push(assign(9), namespace.count, namespace.value)
            observations.push(shadow(), namespace.count, namespace.value)
            return observations
        },
        undefined
    )
})

test('matches ESM across compound, logical, nested, prefix, and postfix export writes', async () => {
    const code = await buildFinalChunk(`
        let value = 1
        function mutate() {
            const results = []
            results.push(value += 2)
            results.push(value *= 3)
            results.push(value &&= 4)
            results.push(value ||= 5)
            results.push(value ??= 6)
            results.push(--value)
            results.push(value--)
            results.push((value = 8) + (value = 9))
            return results
        }
        function shadow(value) { value += 100; return value }
        export { mutate, shadow, value, value as alias }
    `)

    await compareEsm(code, (namespace) => {
        const mutate = requireFunction(namespace.mutate)
        const shadow = requireFunction(namespace.shadow)
        return [mutate(), namespace.value, namespace.alias, shadow(2), namespace.value]
    })
})

test('matches Babel for property updates without republishing exported objects', async () => {
    const code = await buildFinalChunk(`
        const state = { value: 1 }
        function mutate() {
            for (state.value of [1]) {}
            return [state.value++, ++state.value, state['value']--, --state['value']]
        }
        export { mutate, state }
    `)

    await compareOracle(
        code,
        async ({ namespace }) => {
            const mutate = requireFunction(namespace.mutate)
            const results = mutate()
            assert.deepEqual(results, [1, 3, 3, 1])
            assert.deepEqual(namespace.state, { value: 1 })
            return [results, namespace.state]
        },
        undefined
    )
})

test('matches ESM for module var declarations nested in control flow', async () => {
    const code = `
        if (true) { var count = 1; }
        for (var index = 0; index < 2; index++) { count += index; }
        for (var key in { a: 1 }) { count += key.length; }
        for (var item of [2]) { count += item; }
        function read() { return [count, index, key, item]; }
        export { count, index, item, key, read };
    `

    await compareEsm(code, (namespace) => {
        const read = requireFunction(namespace.read)
        return [read(), namespace.count, namespace.index, namespace.key, namespace.item]
    })
})

for (const sourcemap of [false, true]) {
    test(`indexes direct and nested declarations without changing export timing or order (maps: ${sourcemap})`, async () => {
        const code = [
            'var first;',
            'if (true) { var nestedBefore; var nestedValue = 2; }',
            'let second;',
            'var directValue = 3, sibling = directValue + nestedValue;',
            'if (true) { var nestedAfter; }',
            'const fixed = sibling * 2;',
            'for (var index = 0; index < 1; index++) { var loopValue = index; }',
            'function read() { var first = 99; return [nestedValue, directValue, sibling, fixed, first]; }',
            'export { first, first as alias, nestedBefore, second, nestedAfter, directValue, nestedValue, sibling, fixed, index, loopValue, read };'
        ].join('\n')
        const filename = 'assets/declarations.js'
        const result = transformSystemJs({
            code,
            filename,
            format: 'commonjs-registration',
            sourcemap,
            resolveReference: (reference) => reference
        })
        const actual = await instantiate(evaluateCommonJsRegistration(result.code), new Map())
        assert.deepEqual(Object.keys(actual.beforeExecute), ['read', 'first', 'alias', 'nestedBefore', 'nestedAfter'])
        assert.deepEqual(actual.publications.slice(5), [
            'nestedValue',
            'second',
            'directValue',
            'sibling',
            'fixed',
            'index',
            'loopValue',
            'index'
        ])
        assert.deepEqual(requireFunction(actual.namespace.read)(), [2, 3, 5, 10, 99])
        assert.equal(actual.namespace.first, undefined)
        assert.equal(actual.namespace.alias, undefined)
        assert.equal(actual.namespace.index, 1)
        assert.equal(actual.namespace.loopValue, 0)

        if (!sourcemap) {
            assert.equal(result.map, null)
            return
        }
        assert.ok(result.map)
        assert.deepEqual(result.map.sources, [filename])
        assert.deepEqual(result.map.sourcesContent, [code])
        const map = new SourceMap({
            file: filename,
            version: 3,
            sources: [filename],
            sourcesContent: [code],
            names: [],
            mappings: result.map.mappings,
            sourceRoot: ''
        })
        for (const text of ['nestedValue = 2', 'directValue = 3', 'directValue + nestedValue', 'first = 99']) {
            const entry = map.findEntry(...position(result.code, text))
            assert.ok('originalLine' in entry)
            assert.equal(entry.originalSource, filename)
            assert.deepEqual([entry.originalLine, entry.originalColumn], position(code, text))
        }
    })
}

test('indexes a large interleaved declaration set without duplicate initialization or publication', async () => {
    const declarations = Array.from({ length: 512 }, (_, value) => ({
        direct: `direct${value}`,
        nested: `nested${value}`,
        value
    }))
    const names = declarations.flatMap(({ direct, nested }) => [direct, nested])
    // Generate and execute all fixture source in memory; no disk fixtures or timing-sensitive assertions are needed.
    const code = `${declarations
        .map(({ direct, nested, value }) => `var ${direct} = ${value}; if (true) { var ${nested} = ${direct} + 1; }`)
        .join('\n')}\nexport { ${names.join(',')} };`
    const actual = await instantiate(evaluateCommonJsRegistration(compile(code).code), new Map())
    assert.deepEqual(actual.beforeExecute, {})
    assert.deepEqual(actual.publications, names)
    assert.deepEqual(
        actual.namespace,
        Object.fromEntries(
            declarations.flatMap(({ direct, nested, value }) => [
                [direct, value],
                [nested, value + 1]
            ])
        )
    )
})

for (const sourcemap of [false, true]) {
    for (const format of ['commonjs-registration', 'system-register'] as const) {
        test(`collects declaration order across blocks and loops without leaking nested scopes (${format}, maps: ${sourcemap})`, async () => {
            const code = [
                'var first;',
                'if (true) { let last; var branch, initialized = 2; }',
                'let second;',
                'for (var index = 0; index < 1; index++) { var loop; }',
                'for (var key in { entry: 1 }) { var fromIn; }',
                'for (var item of [3]) { var fromOf; }',
                'switch (1) { case 1: var switched; break; default: var skipped; }',
                'try { var tried; } catch (error) { var caught; } finally { var finished; }',
                'function read() { var last; return [initialized, index, key, item]; }',
                'const arrow = () => { var last; };',
                'class Local { static { var last; } method() { var last; } };',
                'var repeated;',
                'if (false) { var repeated; }',
                'var last;',
                'export { last, repeated, finished, caught, tried, skipped, switched, fromOf, item, fromIn, key, loop, index, second, branch, initialized, first as alias, first, read as get, read };'
            ].join('\n')
            const result = transformSystemJs({
                code,
                filename: 'assets/declarations.js',
                format,
                sourcemap,
                resolveReference: (reference) => reference
            })
            const actual = await instantiate(
                format === 'commonjs-registration'
                    ? evaluateCommonJsRegistration(result.code)
                    : evaluateSystemRegistration(result.code),
                new Map()
            )
            // Export-list order is deliberately reversed; variable availability must follow declaration source order.
            assert.deepEqual(Object.keys(actual.beforeExecute), [
                'get',
                'read',
                'alias',
                'first',
                'branch',
                'loop',
                'key',
                'fromIn',
                'item',
                'fromOf',
                'switched',
                'skipped',
                'tried',
                'caught',
                'finished',
                'repeated',
                'last'
            ])
            assert.deepEqual(requireFunction(actual.namespace.read)(), [2, 1, 'entry', 3])
            assert.equal(actual.namespace.get, actual.namespace.read)
            if (sourcemap) {
                assert.deepEqual(result.map?.sourcesContent, [code])
                assert.ok(result.map?.mappings)
            } else {
                assert.equal(result.map, null)
            }
        })
    }

    test(`does not sort a large interleaved module declaration list (maps: ${sourcemap})`, async () => {
        const declarations = Array.from({ length: 1024 }, (_, index) => ({
            direct: `direct${index}`,
            nested: `nested${index}`
        }))
        const names = declarations.flatMap(({ direct, nested }) => [direct, nested])
        // The fixture and observations stay entirely in memory, including the 2,048 declaration-time exports.
        const code = `${declarations
            .map(({ direct, nested }) => `var ${direct}; if (false) { var ${nested}; }`)
            .join('\n')}\nexport { ${names.toReversed().join(',')} };`
        const { output, sortedDeclarations } = compileWithDeclarationSortStats(code, sourcemap)
        const actual = await instantiate(evaluateCommonJsRegistration(output.code), new Map())
        assert.deepEqual(Object.keys(actual.beforeExecute), names)
        assert.deepEqual(actual.publications, names)
        assert.deepEqual(actual.namespace, Object.fromEntries(names.map((name) => [name, undefined])))
        assert.equal(sortedDeclarations, 0)
    })
}

test('matches Babel for imports, dynamic imports, and import.meta', async () => {
    const code = `
        import defaultValue, * as all from './dependency.js';
        import { named as local } from './dependency.js';
        const read = () => [defaultValue, all.named, local];
        const load = () => import('./lazy.js');
        const url = import.meta.url;
        export { load, read, url };
    `
    const dependencies = new Map<string, ModuleNamespace>([
        ['./dependency.js', { default: 3, named: 7 }],
        ['./lazy.js', { value: 11 }]
    ])

    await compareOracle(
        code,
        async ({ namespace }) => {
            const read = requireFunction(namespace.read)
            const load = requireFunction(namespace.load)
            return [read(), namespace.url, await load()]
        },
        dependencies
    )
})

test('forwards live imports in a real Rolldown graph with the same values as native ESM', async () => {
    const sources = new Map([
        ['state', 'export let n = 1; export function set(value) { [n] = [value]; }'],
        ['entry', 'import { n, set } from "state"; export { n, n as alias, set }; export function read() { return n; }']
    ])
    const { output } = await build({
        input: [...sources.keys()],
        preserveEntrySignatures: 'strict',
        plugins: [
            {
                name: 'test:forwarded-imports',
                resolveId: (id) => (sources.has(id) ? id : null),
                load: (id) => sources.get(id)
            }
        ],
        output: { format: 'es', entryFileNames: '[name].js' },
        write: false
    })
    const chunks = new Map(output.filter((file) => file.type === 'chunk').map((chunk) => [chunk.fileName, chunk.code]))
    const state = chunks.get('state.js')
    const entry = chunks.get('entry.js')
    assert.ok(state && entry)
    const moduleUrl = (source: string) => `data:text/javascript;base64,${Buffer.from(source).toString('base64')}`
    const native: ModuleNamespace = await import(
        moduleUrl(entry.replace('"./state.js"', JSON.stringify(moduleUrl(state))))
    )
    const loader = installCapsuleGraph('live-import/', chunks)
    const capsule = loader.importSync('live-import/entry.js')
    const observe = (ns: System.Module) => [ns.n, ns.alias, requireFunction(ns.read)()]
    assert.deepEqual(observe(capsule), observe(native))
    for (const value of [2, undefined, NaN, 0]) {
        requireFunction(native.set)(value)
        requireFunction(capsule.set)(value)
        assert.deepEqual(observe(capsule), observe(native))
    }
})

test('matches Babel namespace setter and export timing, including aliases around executable statements', () => {
    const source = `
        export { ns as preceding };
        import * as ns from 'dep';
        export { ns as first };
        const saved = ns;
        export { saved, ns as second, ns as "third-alias" };
    `
    const dependency = { value: 1 }
    function trace([, declare]: Registration) {
        // Capture the public declaration and each publication across setter and execution boundaries.
        const calls: unknown[] = []
        const declaration = declare((name, value) => calls.push([name, value]), {
            import: async () => dependency,
            meta: { url: 'entry' }
        })
        const setter = declaration.setters?.[0]
        assert.ok(setter)
        setter(dependency)
        calls.push('execute')
        declaration.execute()
        calls.push('update')
        setter(dependency)
        return { keys: Object.keys(declaration).sort(), calls }
    }
    const babel = trace(evaluateSystemRegistration(compileWithBabel(source)))
    assert.deepEqual(babel.calls, [
        'execute',
        ['first', dependency],
        ['saved', dependency],
        ['second', dependency],
        ['third-alias', dependency],
        'update'
    ])
    assert.deepEqual(trace(evaluateCommonJsRegistration(compile(source).code)), babel)
})

for (const mode of ['sync', 'async'] as const) {
    for (const [compiler, register] of [
        ['VPT', (source: string) => evaluateCommonJsRegistration(compile(source).code)],
        ['Babel', (source: string) => evaluateSystemRegistration(compileWithBabel(source))]
    ] as const) {
        test(`${compiler} reads a cyclic namespace before and after its setter runs (${mode})`, async () => {
            const prefix = `namespace-cycle/${compiler}/${mode}/`
            const provider = `${prefix}provider`
            const consumer = `${prefix}consumer`
            const load = installRegistrations(
                new Map([
                    [provider, register(`import "${consumer}"; const n = 1; export { n };`)],
                    [
                        consumer,
                        register(
                            `import * as ns from "${provider}"; const captured = ns; function read() { return ns; } export { captured, read };`
                        )
                    ]
                ]),
                mode
            )
            const namespace = await load(provider)
            const view = await load(consumer)
            assert.ok(Object.hasOwn(view, 'captured'))
            assert.equal(view.captured, undefined)
            assert.equal(requireFunction(view.read)(), namespace)
        })
    }

    test(`links forwarded imports in a cycle before execute and propagates updates (${mode})`, async () => {
        const prefix = `forward-cycle/${mode}/`
        const loader = installCapsuleGraph(
            prefix,
            new Map([
                [
                    'state',
                    `
                import * as view from 'barrel';
                import { n as mirrored } from 'barrel';
                function set(v) { n = v; }
                const before = ['late' in view, view.set === set];
                let late;
                let n = 1;
                export { before, set, late, n as default, mirrored };
            `
                ],
                [
                    'barrel',
                    `
                import value, { late, set } from 'state';
                import * as source from 'state';
                export { value as n, value as "__proto__", late, set, source };
            `
                ]
            ])
        )
        const load = (id: string) => (mode === 'sync' ? loader.importSync(prefix + id) : loader.import(prefix + id))
        const view = await load('barrel')
        const state = await load('state')
        assert.deepEqual(state.before, [false, true])
        assert.equal(view.source, state)
        assert.ok(Object.hasOwn(view, 'late'))
        assert.equal(view.late, undefined)
        for (const value of [0, NaN, NaN, undefined, 42]) {
            requireFunction(view.set)(value)
            assert.deepEqual([view.n, Reflect.get(view, '__proto__'), state.mirrored], [value, value, value])
        }
    })
}

test('publishes only changed forwarded bindings with all their aliases and current import values', () => {
    const code = `
        import { a as __systemForwarded, b, noise as Object } from 'state';
        function read() { return [__systemForwarded, b, Object]; }
        export { __systemForwarded as first, __systemForwarded as second, b as third, read };
    `
    const [, declare] = evaluateCommonJsRegistration(compile(code).code)
    // Capture the packet and reenter the module exactly when its importer is notified.
    const observations: unknown[] = []
    let read: unknown
    const declaration = declare(
        (names, value) => {
            if (names === 'read') {
                read = value
            } else {
                observations.push([names, requireFunction(read)()])
            }
        },
        { import: async () => ({}), meta: { url: 'barrel' } }
    )
    const setter = declaration.setters?.[0]
    assert.ok(setter)
    setter({ noise: 0 })
    setter({ a: undefined, noise: 1 })
    setter({ a: undefined, noise: 2 })
    setter({ a: NaN, b: 2, noise: 3 })
    setter({ a: NaN, b: 2, noise: 4 })
    assert.deepEqual(requireFunction(read)(), [NaN, 2, 4])
    setter({ a: NaN, b: 0, noise: 5 })
    setter({ a: NaN, b: -0, noise: 6 })
    assert.deepEqual(observations, [
        [Object.assign(Object.create(null), { first: undefined, second: undefined }), [undefined, undefined, 1]],
        [Object.assign(Object.create(null), { first: NaN, second: NaN, third: 2 }), [NaN, 2, 3]],
        [Object.assign(Object.create(null), { third: 0 }), [NaN, 0, 5]],
        [Object.assign(Object.create(null), { third: -0 }), [NaN, -0, 6]]
    ])
})

test('matches Babel for classes, destructured initialization, and collision-prone helper names', async () => {
    const code = `
        const __systemExport = 1;
        const __systemContext = 2;
        const __systemDependency0 = 3;
        const { first, nested: { second = 5 } } = { first: 4, nested: {} };
        class Counter { static value = first + second; }
        export { Counter, __systemContext, __systemDependency0, __systemExport, first, second };
    `

    await compareOracle(
        code,
        async ({ namespace }) => {
            const Counter = requireClass(namespace.Counter)
            return [
                namespace.__systemExport,
                namespace.__systemContext,
                namespace.__systemDependency0,
                namespace.first,
                namespace.second,
                Counter.value
            ]
        },
        undefined
    )
})

test('matches Babel for array holes and rest declarations', async () => {
    const code = `
        const [first, , ...rest] = [1, 2, 3, 4];
        export { first, rest };
    `

    await compareOracle(code, async ({ namespace }) => [namespace.first, namespace.rest], undefined)
})

test('checks a wide shadowing parameter list once and keeps free reads in its defaults', async () => {
    const names = Array.from({ length: 256 }, (_, index) => `shadow${index}`)
    const code = [
        `function first(${names.join(',')}, result = free) { return [shadow0, result]; }`,
        `let ${names.join(',')}, free = 42;`,
        'export { first };'
    ].join('\n')
    const iterate = Array.prototype[Symbol.iterator]
    // Count iterations of this AST parameter list, not elapsed time or iterations of unrelated walker arrays.
    let scans = 0
    Array.prototype[Symbol.iterator] = function (this: unknown[]) {
        const first: unknown = this[0]
        if (
            this.length === names.length + 1 &&
            typeof first === 'object' &&
            first !== null &&
            'name' in first &&
            first.name === 'shadow0'
        ) {
            scans++
        }
        return iterate.call(this)
    }
    const output = (() => {
        try {
            return compile(code)
        } finally {
            Array.prototype[Symbol.iterator] = iterate
        }
    })()
    assert.equal(scans, 1)
    const instance = await instantiate(evaluateCommonJsRegistration(output.code), new Map())
    assert.deepEqual(requireFunction(instance.namespace.first)(1), [1, 42])
})

test('publishes each bare var alias once regardless of redeclarations', async () => {
    const code = 'var x; var x; var x; export { x as first, x as second };'
    const output = compile(code)
    assert.equal(output.code.match(/\["first"\]:void 0/g)?.length, 1)
    assert.equal(output.code.match(/\["second"\]:void 0/g)?.length, 1)
    const instance = await instantiate(evaluateCommonJsRegistration(output.code), new Map())
    assert.deepEqual(instance.beforeExecute, { first: undefined, second: undefined })
})

const nameAllocationCases = [
    {
        name: 'no dependencies',
        dependencies: 0,
        reserved: ['__systemDependency0', '__systemDependency10'],
        exportBinding: '__systemExport',
        context: '__systemContext',
        dependencyParameter: '__systemDependency'
    },
    {
        name: 'reserved setter name and sparse helper suffixes',
        dependencies: 1,
        reserved: ['__systemDependency', '__systemContext1', '__systemExport1'],
        exportBinding: '__systemExport',
        context: '__systemContext',
        dependencyParameter: '__systemDependency1'
    },
    {
        name: 'consecutive helper-name collisions',
        dependencies: 3,
        reserved: [
            '__systemContext',
            '__systemContext1',
            '__systemExport',
            '__systemExport1',
            '__systemDependency2',
            '__systemDependency',
            '__systemDependency1'
        ],
        exportBinding: '__systemExport2',
        context: '__systemContext2',
        dependencyParameter: '__systemDependency3'
    },
    {
        name: '1024 sibling setters with one shared collision search',
        dependencies: 1024,
        reserved: ['__systemDependency', '__systemDependency1', '__systemDependency2', '__systemDependency1023'],
        exportBinding: '__systemExport',
        context: '__systemContext',
        dependencyParameter: '__systemDependency3'
    }
]

for (const scenario of nameAllocationCases) {
    for (const sourcemap of [false, true]) {
        test(`allocates one collision-free parameter for all dependency setters: ${scenario.name} (maps: ${sourcemap})`, async () => {
            const indices = Array.from({ length: scenario.dependencies }, (_, index) => index)
            const code = [
                ...indices.map((index) => `import { value as value${index} } from './dependency-${index}.js';`),
                ...scenario.reserved.map((name, index) => `const ${name} = 'authored-${index}';`),
                // Only the source identifier index contains this property key.
                'const marker = { __systemNameAllocationSentinel: true };',
                `const values = [${indices.map((index) => `value${index}`).join(',')}];`,
                `const authored = [${scenario.reserved.join(',')}];`,
                'const url = import.meta.url;',
                "const load = () => import('./lazy.js');",
                'export { values, authored, url, load };'
            ].join('\n')
            const { output, probes } = compileWithDependencyProbeCount(code, sourcemap)
            assert.ok(output.code.includes(`function(${scenario.exportBinding},${scenario.context})`))
            const setterNames = [...output.code.matchAll(/function\((__systemDependency\d*)\)\{/g)].map(
                (match) => match[1]
            )
            assert.deepEqual(
                setterNames,
                indices.map(() => scenario.dependencyParameter)
            )

            const lazy = { value: 'lazy' }
            const dependencies = new Map<string, ModuleNamespace>([
                ...indices.map((index): [string, ModuleNamespace] => [`./dependency-${index}.js`, { value: index }]),
                ['./lazy.js', lazy]
            ])
            const registration = evaluateCommonJsRegistration(output.code)
            assert.deepEqual(
                registration[0],
                indices.map((index) => `./dependency-${index}.js`)
            )
            const instance = await instantiate(registration, dependencies)
            assert.deepEqual(instance.namespace.values, indices)
            assert.deepEqual(
                instance.namespace.authored,
                scenario.reserved.map((_, index) => `authored-${index}`)
            )
            assert.equal(instance.namespace.url, 'assets/chunk.js')
            assert.equal(await requireFunction(instance.namespace.load)(), lazy)
            if (sourcemap) {
                assert.deepEqual(output.map?.sourcesContent, [code])
                assert.ok(output.map?.mappings)
            } else {
                assert.equal(output.map, null)
            }
            assert.ok(probes <= scenario.reserved.length + 1, `unexpected setter-name probes: ${probes}`)
        })
    }
}

test('avoids imported setter names and nested context/export bindings without changing published values', async () => {
    const code = [
        "import { value as __systemDependency } from './dependency.js';",
        'function inspect(__systemContext, __systemExport) {',
        '    return [__systemDependency, import.meta.url, __systemContext, __systemExport];',
        '}',
        "const load = (__systemContext1) => import('./lazy.js');",
        'export { __systemDependency, inspect, load };'
    ].join('\n')
    const output = compile(code)
    assert.match(output.code, /function\(__systemExport1,__systemContext2\)/)
    assert.match(output.code, /function\(__systemDependency1\)/)
    const lazy = { value: 9 }
    const instance = await instantiate(
        evaluateCommonJsRegistration(output.code),
        new Map([
            ['./dependency.js', { value: 7 }],
            ['./lazy.js', lazy]
        ])
    )
    assert.equal(instance.namespace.__systemDependency, 7)
    assert.deepEqual(requireFunction(instance.namespace.inspect)('context', 'export'), [
        7,
        'assets/chunk.js',
        'context',
        'export'
    ])
    assert.equal(await requireFunction(instance.namespace.load)('unused'), lazy)
})

test('matches Babel for unexported object rest bindings consumed by a hoisted function', async () => {
    const code = `
        const { first, ...rest } = { first: 1, second: 2 };
        function read() { return [first, rest]; }
        export { read };
    `

    await compareOracle(
        code,
        async ({ namespace }) => Reflect.apply(requireFunction(namespace.read), undefined, []),
        undefined
    )
})

test('supports quoted import and export names through bracket member access', async () => {
    const code = `
        import { 'kebab-name' as kebab } from './dependency.js';
        export { kebab as 'public-name' };
    `
    const dependencies = new Map<string, ModuleNamespace>([['./dependency.js', { 'kebab-name': 42 }]])

    const instance = await instantiate(evaluateCommonJsRegistration(compile(code).code), dependencies)
    assert.deepEqual(instance.beforeExecute, { 'public-name': 42 })
    assert.deepEqual(instance.publications, ['public-name'])
})

test('matches Babel for top-level this and lexical versus dynamic this', async () => {
    const code = `
        const moduleThis = this;
        const lexical = () => this;
        function dynamic() { return this; }
        export { dynamic, lexical, moduleThis };
    `

    await compareOracle(
        code,
        async ({ namespace }) => {
            const lexical = requireFunction(namespace.lexical)
            const dynamic = requireFunction(namespace.dynamic)
            const receiver = { marker: true }
            return [namespace.moduleThis, lexical(), Reflect.apply(dynamic, receiver, [])]
        },
        undefined
    )
})

test('matches ESM for top-level await', async () => {
    const code = `
        let value;
        value = await Promise.resolve(42);
        export { value };
    `

    await compareEsm(code, (namespace) => [namespace.value])
})

test('renders empty and local-only chunks without export notifications', () => {
    const empty = compile('')
    const localOnly = compile('const local = 1; class Local {}; void [local, Local]')

    assert.doesNotMatch(empty.code, /\bvar\s/)
    assert.doesNotMatch(localOnly.code, /__systemExport\(["']/)
})

test('closes mapped and unmapped registrations after a trailing line comment', async () => {
    for (const format of ['commonjs-registration', 'system-register'] as const) {
        for (const sourcemap of [false, true]) {
            const result = transformSystemJs({
                code: 'const value = 42; export { value };\n//#endregion',
                filename: 'assets/chunk.js',
                format,
                sourcemap,
                resolveReference(reference) {
                    return reference
                }
            })
            const registration =
                format === 'commonjs-registration'
                    ? evaluateCommonJsRegistration(result.code)
                    : evaluateSystemRegistration(result.code)
            const instance = await instantiate(registration, new Map())
            assert.equal(instance.namespace.value, 42)
        }
    }
})

test('resolves static and literal dynamic references by kind', () => {
    const references: Array<readonly [string, string]> = []
    const result = transformSystemJs({
        code: `import { value } from './dependency.js'; const load = () => import('./lazy.js'); export { load, value };`,
        filename: 'assets/root.js',
        format: 'commonjs-registration',
        sourcemap: false,
        resolveReference(reference, kind) {
            references.push([reference, kind])
            return reference.slice(2)
        }
    })
    const registration = evaluateCommonJsRegistration(result.code)

    assert.deepEqual(registration[0], ['dependency.js'])
    assert.match(result.code, /\.import\(["']lazy\.js["']\)/)
    assert.deepEqual(references, [
        ['./lazy.js', 'dynamic'],
        ['./dependency.js', 'static']
    ])
})

test('emits composable source maps while preserving hoisted function edits', async () => {
    const result = transformSystemJs({
        code: `let value = 1; function increment() { return value++; } export { increment, value };`,
        filename: 'assets/root.js',
        format: 'system-register',
        sourcemap: true,
        resolveReference(reference) {
            return reference
        }
    })

    const map = result.map
    assert.ok(map)
    assert.deepEqual(map.sources, ['assets/root.js'])
    assert.ok(map.mappings)
    const instance = await instantiate(evaluateSystemRegistration(result.code), new Map())
    const increment = requireFunction(instance.namespace.increment)
    assert.equal(increment(), 1)
    assert.equal(instance.namespace.value, 2)
})

test('emits identical registrations across map modes with adjacent declarations and a function at EOF', async () => {
    const code =
        "function first(){return ++count}function second(){return count++}import{value}from'./dependency.js';let count=value;export{count,first,second,Marker,last};function base(){}class Marker extends base{static value=count}function last(){return count+=value}"
    const options = {
        code,
        filename: 'assets/chunk.js',
        format: 'commonjs-registration',
        resolveReference: (reference: string) => reference
    } as const
    const mapped = transformSystemJs({ ...options, sourcemap: true })
    const unmapped = transformSystemJs({ ...options, sourcemap: false })
    assert.equal(unmapped.code, mapped.code)
    assert.equal(unmapped.map, null)
    assert.deepEqual(mapped.map?.sourcesContent, [code])

    const dependencies = new Map([['./dependency.js', { value: 2 }]])
    const instance = await instantiate(evaluateCommonJsRegistration(unmapped.code), dependencies)
    assert.equal(instance.beforeExecute.first, 'function')
    assert.equal(instance.beforeExecute.second, 'function')
    assert.equal(instance.beforeExecute.last, 'function')
    assert.ok(!('Marker' in instance.beforeExecute))
    assert.equal(requireClass(instance.namespace.Marker).value, 2)
    assert.equal(instance.namespace.count, 2)
    assert.equal(requireFunction(instance.namespace.first)(), 3)
    assert.equal(requireFunction(instance.namespace.second)(), 3)
    assert.equal(requireFunction(instance.namespace.last)(), 6)
    assert.equal(instance.namespace.count, 6)
})

for (const format of ['system-register', 'commonjs-registration'] as const) {
    for (const sourcemap of [false, true]) {
        test(`matches Babel for minified hoisted component names: ${format}, maps ${sourcemap}`, async () => {
            const code = 'let count = 0; function CounterPanel() { return ++count } export { CounterPanel, count };'
            const minify = (source: string) =>
                minifySync('assets/component.js', source, {
                    compress: { keepNames: { function: true, class: true } },
                    mangle: { toplevel: true, keepNames: { function: true, class: true } }
                }).code
            const babel = await instantiate(evaluateSystemRegistration(minify(compileWithBabel(code))), new Map())
            const result = transformSystemJs({
                code,
                filename: 'assets/component.js',
                format,
                sourcemap,
                resolveReference: (reference) => reference
            })
            const minified = minify(result.code)
            const registration =
                format === 'system-register'
                    ? evaluateSystemRegistration(minified)
                    : evaluateCommonJsRegistration(minified)
            const actual = await instantiate(registration, new Map())
            for (const instance of [babel, actual]) {
                assert.equal(instance.beforeExecute.CounterPanel, 'function')
                const component = instance.namespace.CounterPanel
                assert.ok(typeof component === 'function')
                assert.equal(component.name, 'CounterPanel')
                assert.equal(component(), 1)
                assert.equal(instance.namespace.count, 1)
            }
            assert.deepEqual(actual.publications, babel.publications)
        })
    }
}

test('renders a large hoisted function set without losing declaration-time exports or nested edits', async () => {
    const names = Array.from({ length: 512 }, (_, index) => `increment${index}`)
    const code = `let count = 0;${names.map((name) => `function ${name}() { return ++count; }`).join('')}export { count, ${names.join(',')} };`
    const instance = await instantiate(evaluateCommonJsRegistration(compile(code).code), new Map())
    for (const [index, name] of names.entries()) {
        assert.equal(instance.beforeExecute[name], 'function')
        assert.equal(requireFunction(instance.namespace[name])(), index + 1)
    }
    assert.equal(instance.namespace.count, names.length)
})

for (const sourcemap of [false, true]) {
    test(`composes initialization and inferred names at a shared expression boundary (maps: ${sourcemap})`, async () => {
        const code = 'let f; const r = f = () => 1; export {f,r};'
        const { code: output } = transformSystemJs({
            code,
            filename: 'names.js',
            format: 'commonjs-registration',
            sourcemap,
            resolveReference: (id) => id
        })
        const { namespace } = await instantiate(evaluateCommonJsRegistration(output), new Map())
        assert.equal(namespace.f, namespace.r)
        assert.ok(typeof namespace.f === 'function')
        assert.equal(namespace.f.name, 'f')
    })
}

test('matches native ESM when final Rolldown output writes before lexical initialization', async () => {
    const code = await buildFinalChunk(`
        let observed;
        try { [x] = [2]; observed = 'assigned'; } catch (e) { observed = e.name; }
        let x = 1;
        export { observed, x };
    `)
    await compareEsm(code, ({ observed, x }) => {
        assert.equal(observed, 'ReferenceError')
        return x
    })
})

for (const sourcemap of [false, true]) {
    test(`hoisted functions respect cell creation, initialization and mutation (maps: ${sourcemap})`, async () => {
        const code = `
            function get() { return { x }; }
            function type() { return typeof x; }
            function put(rhs) { return x = rhs(); }
            function add(rhs) { return x += rhs(); }
            function update() { return x++; }
            function unpack(rhs) { return [x] = rhs(); }
            function constant(rhs) { return c = rhs(); }
            function unpackConst(rhs) { return [c] = rhs(); }
            function localConst(rhs) { return local = rhs(); }
            function construct() { return new C(); }
            function readFn() { return fn(); }
            let x;
            const c = 4, local = 5;
            class C { static inner() { [C] = []; } }
            const fn = function() { return this; };
            const ReferenceError = null, TypeError = null;
            export { x, x as alias, c, C, get, type, put, add, update, unpack, constant, unpackConst, localConst, construct, readFn };
        `
        const { code: output } = transformSystemJs({
            code,
            filename: 'binding.js',
            format: 'commonjs-registration',
            sourcemap,
            resolveReference: (id) => id
        })
        const [, declare] = evaluateCommonJsRegistration(output)
        // This consumer can invoke hoisted exports between link and execute, as in a module cycle.
        const ns: ModuleNamespace = Object.create(null)
        const record: string[] = []
        const { execute } = declare(
            (names, value) => {
                if (typeof names === 'string') {
                    record.push(names)
                    ns[names] = value
                } else {
                    record.push(...Object.keys(names))
                    Object.assign(ns, names)
                }
                return value
            },
            { import: async () => ({}), meta: { url: 'binding.js' } }
        )
        const invoke = (name: string, ...args: unknown[]) => requireFunction(ns[name])(...args)
        // A plain assignment evaluates the RHS before PutValue; a compound assignment reads first.
        let calls = 0
        const rhs = () => {
            calls++
            return 12
        }
        const iterable = () => {
            calls++
            return [12]
        }
        record.length = 0
        for (const name of ['get', 'type', 'update', 'construct', 'readFn']) {
            assert.throws(() => invoke(name), ReferenceError)
        }
        assert.throws(() => invoke('add', rhs), ReferenceError)
        assert.equal(calls, 0)
        assert.throws(() => invoke('put', rhs), ReferenceError)
        assert.throws(() => invoke('unpack', iterable), ReferenceError)
        assert.throws(() => invoke('constant', rhs), ReferenceError)
        assert.equal(calls, 3)
        assert.deepEqual(record, [])
        await execute()
        assert.ok(Object.hasOwn(ns, 'x'))
        assert.deepEqual(invoke('get'), { x: undefined })
        assert.equal(invoke('readFn'), undefined)
        assert.equal(
            invoke('put', () => 6n),
            6n
        )
        assert.equal(invoke('update'), 6n)
        assert.equal(ns.alias, 7n)
        const C = ns.C
        assert.ok(typeof C === 'function')
        assert.ok(invoke('construct') instanceof C)
        record.length = 0
        assert.throws(requireFunction(Reflect.get(C, 'inner')), TypeError)
        assert.throws(() => invoke('constant', rhs), TypeError)
        assert.throws(() => invoke('unpackConst', iterable), TypeError)
        assert.throws(() => invoke('localConst', rhs), TypeError)
        assert.equal(ns.c, 4)
        assert.deepEqual(record, [])
    })
}

test('initializes declaration patterns one binding at a time and preserves shadowing', async () => {
    const code = `
        function read() { return a; }
        function before() { try { return typeof b } catch (e) { return e.name; } }
        const { a = 1, b = [read(), before()] } = {};
        let fn; fn ||= () => {};
        function shadow(a) { return [a] = [3]; }
        function iterate(items) { for ({ f: fn } of items) {} }
        export { a, b, fn, shadow, iterate };
    `
    await compareEsm(code, (ns) => {
        assert.deepEqual(ns.b, [1, 'ReferenceError'])
        assert.ok(typeof ns.fn === 'function')
        assert.equal(ns.fn.name, 'fn')
        requireFunction(ns.iterate)([{ f: 2 }])
        return [requireFunction(ns.shadow)(), ns.a, ns.fn]
    })
})

test('resolves module writes in parameters and switch discriminants outside the body bindings', async () => {
    const code = await buildFinalChunk(`
        export let x = 0;
        export function parameter(arg = [x] = [1]) { var x = arg.length; return () => ++x; }
        export function dispatch(n) { switch (([x] = [n])[0]) { case 2: let x = n; return () => ++x; default: return () => x; } }
    `)
    await compareEsm(code, (ns) => {
        const local = requireFunction(ns.parameter)()
        return [ns.x, requireFunction(local)(), requireFunction(requireFunction(ns.dispatch)(2))(), ns.x]
    })
})

test('preserves mutable private cells, alias initializer names and var writes inside catch', async () => {
    const code = `
        var counter = 1;
        try { throw 0 } catch (counter) { var counter = 5; }
        function writePrivate(value) { return [hidden] = [value]; }
        function attempt() { try { writePrivate(2); } catch (e) { return e.name; } }
        const early = attempt();
        let hidden;
        writePrivate(3);
        const named = function() {};
        const after = hidden;
        export { early, after, named, named as alias, counter };
    `
    await compareEsm(code, (ns) => {
        assert.ok(typeof ns.named === 'function')
        return [ns.early, ns.after, ns.named.name, ns.alias === ns.named, ns.counter]
    })
})

test('publishes each successful assignment in an async iteration head', async () => {
    const code = `let x; let sum = 0; for await ({x} of [{x:1},{x:2}]) { sum += x; } export {x,sum};`
    await compareEsm(code, (ns) => [ns.x, ns.sum])
})

test('publishes the decorated class from the SWC 2022-03 shared chunk at initialization', async () => {
    // Reduced from the WX production chunk: Rolldown exports the result cell, not the input class.
    const code = `
        var _Shared, _initClass, initialized;
        var Shared = class Original {};
        function decorate(input) { return { c: [class extends input {}, () => { initialized = _Shared; }] }; }
        ({c: [_Shared, _initClass]} = decorate(Shared));
        _initClass();
        export { _Shared as t, initialized, Shared as input };
    `
    await compareOracle(
        code,
        async ({ namespace }) => {
            assert.equal(namespace.t, namespace.initialized)
            assert.notEqual(namespace.t, namespace.input)
            return typeof namespace.t
        },
        undefined
    )
})

for (const sourcemap of [false, true]) {
    test(`matches ESM for pattern results, partial writes and inferred names (maps: ${sourcemap})`, async () => {
        const code = `
            let value, rest, tail;
            function assign(source, key, __systemTargets) {
                return ({ [key]: [value, , ...rest], value = (class { static inferred = this.name }), ...tail } = source());
            }
            function partial(iter, fail) { [value, tail = fail()] = iter; }
            function shadow(value, obj) { [value, obj.value] = [8, 9]; return value; }
            function defaults() { [value = () => tail++] = []; [(tail) = function(){}] = []; return [value.name, tail.name]; }
            export { value, value as alias, rest, tail, assign, partial, shadow, defaults };
        `
        const result = transformSystemJs({
            code,
            filename: 'common/shared.js',
            sourcemap,
            format: 'commonjs-registration',
            resolveReference: (id) => id
        })
        const actual = await instantiate(evaluateCommonJsRegistration(result.code), new Map())
        const esm: ModuleNamespace = await import(`data:text/javascript,${encodeURIComponent(code)}#${sourcemap}`)
        for (const ns of [esm, actual.namespace]) {
            const rhs = {
                c: [1, 2, 3],
                get value() {
                    assert.equal(ns.value, 1)
                    assert.equal(ns.alias, 1)
                    return undefined
                },
                extra: 4
            }
            // Observe evaluation counts and iterator closing across a later throwing default.
            let evaluations = 0
            let closed = false
            const result = requireFunction(ns.assign)(
                () => {
                    evaluations++
                    return rhs
                },
                'c',
                null
            )
            assert.equal(evaluations, 1)
            assert.equal(result, rhs)
            assert.ok(typeof ns.value === 'function')
            assert.equal(Reflect.get(ns.value, 'inferred'), 'value')
            assert.equal(ns.value, ns.alias)
            assert.deepEqual(ns.rest, [3])
            assert.deepEqual(ns.tail, { extra: 4 })
            function* items() {
                try {
                    yield 5
                    yield undefined
                } finally {
                    closed = true
                }
            }
            assert.throws(
                () =>
                    requireFunction(ns.partial)(items(), () => {
                        throw new Error('stop')
                    }),
                /stop/
            )
            assert.ok(closed)
            const member = { value: 0 }
            assert.equal(requireFunction(ns.shadow)(null, member), 8)
            assert.equal(member.value, 9)
            assert.equal(ns.value, 5)
            assert.equal(ns.alias, 5)
            assert.deepEqual(requireFunction(ns.defaults)(), ['value', ''])
        }
    })
}

test('shares one setter across repeated writes and publishes aliases in one notification per write', async () => {
    const writes = 64
    const code = `let x; function run() { ${Array.from({ length: writes }, (_, i) => `[x] = [${i}];`).join('')} } export { x, x as alias, x as "__proto__", run };`
    const result = compile(code)
    assert.equal(result.code.match(/set x\(__systemTargets\)/g)?.length, 1)
    const registration = evaluateCommonJsRegistration(result.code)
    // Record actual publisher invocations rather than counting exported keys after the fact.
    const batches: unknown[] = []
    const instance = await instantiate(
        [
            registration[0],
            (publish, context) =>
                registration[1]((names, value) => {
                    batches.push(names)
                    return publish(names, value)
                }, context)
        ],
        new Map()
    )
    batches.length = 0
    requireFunction(instance.namespace.run)()
    assert.deepEqual(
        batches,
        Array.from({ length: writes }, (_, i) =>
            Object.assign(Object.create(null), { x: i, alias: i, ['__proto__']: i })
        )
    )
})

test('omits pattern setters for local and shadowed targets', () => {
    const shadowed = 'let x; function f(x) { [x] = [1]; } export { x, f };'
    for (const code of [shadowed, 'let x; [x] = [1];']) {
        assert.doesNotMatch(compile(code).code, /__systemTargets/)
    }
})

test('rejects source-level module forms outside final Rolldown chunk grammar', () => {
    assert.throws(() => compile(`export const value = 1;`), /declaration exports/)
    assert.throws(() => compile(`export default 1;`), /source-level ExportDefaultDeclaration/)
    assert.throws(() => compile(`export * from './dependency.js';`), /source-level ExportAllDeclaration/)
    assert.throws(() => compile(`export { value } from './dependency.js';`), /re-exports/)
    assert.throws(
        () => compile(`import value from './dependency.json' with { type: 'json' }; export { value };`),
        /import phases, attributes, or type-only imports/
    )
    assert.throws(() => compile(`export { missing };`), /export of non-module binding/)
    assert.throws(
        () => compile(`const load = () => import('./lazy.js', { with: { type: 'json' } }); export { load };`),
        /dynamic import options or phases/
    )
    assert.throws(() => compile(`using value = resource; export { value };`), /using or ambient variable declaration/)
    assert.throws(() => compile(`const value = eval('1'); export { value };`), /direct eval/)
    assert.throws(() => compile(`export {`), /Failed to parse assets\/chunk\.js with Oxc/)
})

/** Executes Babel and Oxc registrations through the same runtime model and compares every observable phase. */
async function compareOracle(
    code: string,
    observe: (instance: Instance) => Promise<unknown>,
    dependencies: ReadonlyMap<string, ModuleNamespace> | undefined
): Promise<void> {
    const dependencyModules = dependencies ?? new Map<string, ModuleNamespace>()
    const babel = await instantiate(evaluateSystemRegistration(compileWithBabel(code)), dependencyModules)
    const oxc = await instantiate(evaluateCommonJsRegistration(compile(code).code), dependencyModules)

    assert.deepEqual(oxc.beforeExecute, babel.beforeExecute)
    assert.deepEqual(oxc.publications, babel.publications)
    const oxcObservation = await observe(oxc)
    const babelObservation = await observe(babel)
    assert.deepEqual(oxcObservation, babelObservation)
    assert.deepEqual(oxc.publications, babel.publications)
}

/** Compare source-level observations with an actual ESM module, independently of notification protocol. */
async function compareEsm(code: string, observe: (namespace: ModuleNamespace) => unknown): Promise<void> {
    const esm: ModuleNamespace = await import(`data:text/javascript,${encodeURIComponent(code)}`)
    const actual = await instantiate(evaluateCommonJsRegistration(compile(code).code), new Map())
    assert.deepEqual(await observe(actual.namespace), await observe(esm))
}

/** Compiles the fixture through the production final-chunk path. */
function compile(code: string) {
    return transformSystemJs({
        code,
        filename: 'assets/chunk.js',
        format: 'commonjs-registration',
        sourcemap: false,
        resolveReference(reference) {
            return reference
        }
    })
}

/** Count setter-name membership probes during this synchronous transform, independently of dependency count. */
function compileWithDependencyProbeCount(code: string, sourcemap: boolean) {
    const has = Set.prototype.has
    // Instrument only the generated name family and restore before running module code.
    let probes = 0
    Set.prototype.has = function (this: Set<unknown>, key: unknown) {
        if (
            typeof key === 'string' &&
            key.startsWith('__systemDependency') &&
            has.call(this, '__systemNameAllocationSentinel')
        ) {
            probes++
        }
        return has.call(this, key)
    }
    try {
        const output = transformSystemJs({
            code,
            filename: 'assets/chunk.js',
            format: 'commonjs-registration',
            sourcemap,
            resolveReference: (reference) => reference
        })
        return { output, probes }
    } finally {
        Set.prototype.has = has
    }
}

/** Counts declaration sorting only during one synchronous transform, restoring the builtin before async execution. */
function compileWithDeclarationSortStats(code: string, sourcemap: boolean) {
    const originalSort = Array.prototype.sort
    // This invocation-local counter observes work, not elapsed time or retained mock-call histories.
    let sortedDeclarations = 0
    Array.prototype.sort = new Proxy(originalSort, {
        apply(target, thisArgument: unknown, argumentsList: unknown[]) {
            if (Array.isArray(thisArgument)) {
                const first: unknown = thisArgument[0]
                if (
                    typeof first === 'object' &&
                    first !== null &&
                    'type' in first &&
                    first.type === 'VariableDeclaration'
                ) {
                    sortedDeclarations += thisArgument.length
                }
            }
            return Reflect.apply(target, thisArgument, argumentsList)
        }
    })
    try {
        const output = transformSystemJs({
            code,
            filename: 'assets/declarations.js',
            format: 'commonjs-registration',
            sourcemap,
            resolveReference: (reference) => reference
        })
        return { output, sortedDeclarations }
    } finally {
        Array.prototype.sort = originalSort
    }
}

/** Compiles the same fixture through Babel's generic SystemJS implementation as the correctness baseline. */
function compileWithBabel(code: string): string {
    const result = transformSync(code, {
        babelrc: false,
        comments: false,
        compact: true,
        configFile: false,
        filename: 'assets/chunk.js',
        plugins: babelPlugins,
        sourceMaps: false,
        sourceType: 'module'
    })
    const transformedCode = result?.code
    assert.ok(transformedCode)
    return transformedCode
}

function evaluateSystemRegistration(code: string): Registration {
    // The callback writes exactly once while evaluating Babel's one anonymous System.register expression.
    let registration: Registration | undefined
    const System = {
        register(dependencies: readonly string[], declaration: RegistrationDeclaration) {
            registration = [dependencies, declaration]
        }
    }
    Function('System', code)(System)
    if (!registration) assert.fail('Babel did not emit a System registration')
    return registration
}

function evaluateCommonJsRegistration(code: string): Registration {
    const commonJsModule: { exports?: unknown } = {}
    Function('module', code)(commonJsModule)
    assertRegistration(commonJsModule.exports)
    return commonJsModule.exports
}

/** Simulates the synchronous declaration/setter phases and potentially asynchronous execute phase used by our runtime. */
async function instantiate(
    registration: Registration,
    dependencies: ReadonlyMap<string, ModuleNamespace>
): Promise<Instance> {
    // Namespace and publication order are the observable mutable SystemJS state reduced by this one registration.
    const namespace: ModuleNamespace = {}
    const publications: string[] = []
    const exportBinding: ExportBinding = (nameOrValues, value) => {
        if (typeof nameOrValues === 'string') {
            namespace[nameOrValues] = value
            publications.push(nameOrValues)
            return value
        }
        Object.assign(namespace, nameOrValues)
        publications.push(...Object.keys(nameOrValues))
        return nameOrValues
    }
    const declaration = registration[1](exportBinding, {
        import(reference) {
            return Promise.resolve(requireDependency(dependencies, reference))
        },
        meta: { url: 'assets/chunk.js' }
    })
    const setters = declaration.setters ?? []
    assert.equal(setters.length, registration[0].length)
    setters.forEach((setter, index) => {
        setter(requireDependency(dependencies, registration[0][index] ?? ''))
    })
    const beforeExecute = Object.fromEntries(
        Object.entries(namespace).map(([name, value]) => [name, typeof value === 'function' ? 'function' : value])
    )
    await declaration.execute()
    return { beforeExecute, namespace, publications }
}

/** Use the same runtime and loading mode for registrations emitted by either compiler. */
function installRegistrations(registrations: ReadonlyMap<string, Registration>, mode: 'sync' | 'async') {
    const loader: System.Loader = capsuleSystem
    loader.instantiate = (id) => {
        const registration = registrations.get(id)
        assert.ok(registration, id)
        return registration
    }
    return (id: string) => (mode === 'sync' ? loader.importSync(id) : loader.import(id))
}

/** Load final chunks through the actual Mini Program linker with registry IDs isolated to one graph. */
function installCapsuleGraph(prefix: string, chunks: ReadonlyMap<string, string>): System.Loader {
    const loader: System.Loader = capsuleSystem
    loader.instantiate = (id) => {
        const code = chunks.get(id.slice(prefix.length))
        assert.ok(code !== undefined, id)
        return evaluateCommonJsRegistration(
            transformSystemJs({
                code,
                filename: id,
                format: 'commonjs-registration',
                sourcemap: false,
                resolveReference: (reference) => prefix + reference.replace(/^\.\//, '')
            }).code
        )
    }
    return loader
}

/** Normalizes source through Rolldown when a test specifically depends on final emitted-chunk shape. */
async function buildFinalChunk(source: string): Promise<string> {
    const result = await build({
        input: 'entry.js',
        plugins: [
            {
                name: 'test:virtual-entry',
                resolveId(id) {
                    return id === 'entry.js' ? id : null
                },
                load(id) {
                    return id === 'entry.js' ? source : null
                }
            }
        ],
        output: { format: 'es' },
        write: false
    })
    const [chunk] = result.output
    assert.equal(chunk?.type, 'chunk')
    return chunk.code
}

function requireDependency(dependencies: ReadonlyMap<string, ModuleNamespace>, reference: string): ModuleNamespace {
    const dependency = dependencies.get(reference)
    if (!dependency) assert.fail(`Missing dependency ${reference}`)
    return dependency
}

function assertRegistration(value: unknown): asserts value is Registration {
    assert.ok(Array.isArray(value))
    assert.equal(value.length, 2)
    assert.ok(Array.isArray(value[0]))
    assert.equal(typeof value[1], 'function')
}

function requireFunction(value: unknown): (...args: unknown[]) => unknown {
    if (typeof value !== 'function') assert.fail('Expected a function export')
    return function invoke(this: unknown, ...args: unknown[]): unknown {
        return Reflect.apply(value, this, args)
    }
}

function requireClass(value: unknown): { value: unknown } {
    if (typeof value !== 'function') assert.fail('Expected a class export')
    return { value: Reflect.get(value, 'value') }
}

function position(code: string, text: string): readonly [number, number] {
    const offset = code.indexOf(text)
    assert.notEqual(offset, -1, `Expected ${text} in generated or original source`)
    const prefix = code.slice(0, offset)
    return [prefix.split('\n').length - 1, offset - prefix.lastIndexOf('\n') - 1]
}
