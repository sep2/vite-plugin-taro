import assert from 'node:assert/strict'
import test from 'node:test'
import { FactoryGraph } from './factory-graph.ts'

const graph = '__rolldown_runtime__.registerGraph'

test('rejects malformed compiler metadata before using module numbers', () => {
    const output = new FactoryGraph()
    for (const [source, reason] of [
        [`${graph}(`, SyntaxError],
        [`${graph}(null);`, /graph arrays/],
        [`${graph}({});`, /graph arrays/],
        [`${graph}({ids:[false],nums:[0],edges:[[]]});`, /ID or number/],
        [`${graph}({ids:["root"],nums:[null],edges:[[]]});`, /ID or number/],
        [`${graph}({ids:["root"],nums:[1],edges:[0]});`, /module edges/],
        [`${graph}({ids:[getId()],nums:[1],edges:[[]]});`, SyntaxError]
    ] as const) {
        assert.throws(() => output.recordShell(source), reason)
    }
})

test('decodes quoted IDs and sparse binding names as data', async () => {
    const output = new FactoryGraph()
    const id = 'src/"{ids:,0:},\\file\n😀.js'
    const quoted = JSON.stringify(id)
    output.recordShell(
        `${graph}({ids:["entry",${quoted}],localCount:1,edges:[[]],dynamicEdges:{0:[1]},nums:[0,9],epoch:3,entries:[0]});\n`
    )
    const code = `__rolldown_payload__.registerGraph({ids:[${quoted},"entry"],localCount:1,edges:[[1]],bindings:{0:[[${quoted}]]},nums:[9,0]});\n`
    const [packet] = await output.render({ renderPatch: async () => ({ type: 'Patch', code }) }, 1)
    assert.deepEqual(packet.rows, [{ id, imports: ['entry'], dynamicImports: [] }])
})

test('compares ordered session numbers across packets with different local indices', async () => {
    const output = new FactoryGraph()
    output.recordShell(
        `${graph}({ids:["entry","a","b","c"],nums:[0,2,3,4],edges:[[1,2],[],[],[]],dynamicEdges:{0:[3]},epoch:3});`
    )
    async function changed(edges: string, lazy: string) {
        const code = `__rolldown_payload__.registerGraph({ids:["entry","c","b","a"],nums:[0,4,3,2],edges:[${edges}],dynamicEdges:{0:${lazy}}});`
        const [packet] = await output.render(
            { renderPatch: async () => ({ type: 'Patch', code }) },
            2,
            new Set(['entry'])
        )
        assert.deepEqual(packet.rows, [])
        return packet.importsChanged
    }
    assert.equal(await changed('[3,2]', '[1]'), false)
    assert.equal(await changed('[2,3]', '[1]'), true)
    assert.equal(await changed('[2,3]', '[1]'), false)
    assert.equal(await changed('[2]', '[3,1]'), true)
    assert.equal(await changed('[2]', '[1,3]'), true)
    assert.equal(await changed('[2]', '[1]'), true)
    assert.equal(await changed('[2]', '[1]'), false)
})

test('uses the complete output as a dependency boundary and requests stale modules explicitly', async () => {
    const output = new FactoryGraph()
    output.recordShell(`${graph}({epoch:3,ids:["entry","lazy"],nums:[0,9],edges:[[]],dynamicEdges:{0:[1]}});`)
    // The target refers to itself, the shell and a static dependency with its own factory.
    const code =
        '__rolldown_payload__.registerGraph({ids:["lazy","dep","entry"],nums:[9,10,0],edges:[[1],[]],dynamicEdges:{0:[0,2]}});'
    const baseline = await output.render(
        {
            async renderPatch(query) {
                assert.equal(query, 's=3&g=1&l=bAAI&e=bAQ')
                return { type: 'Patch', code }
            }
        },
        1
    )
    assert.deepEqual(
        baseline.flatMap((packet) => packet.rows),
        [
            { id: 'lazy', imports: ['dep'], dynamicImports: ['lazy', 'entry'] },
            { id: 'dep', imports: [], dynamicImports: [] }
        ]
    )

    const patch = await output.render(
        {
            async renderPatch(query) {
                assert.equal(query, 's=3&g=2&u=bAAI&e=bAQY')
                return { type: 'Patch', code }
            }
        },
        2,
        ['lazy']
    )
    assert.deepEqual(patch, [{ code, filename: 'hmr/factories.js', rows: [], importsChanged: false }])
})

test('extends the dependency boundary when an edit introduces a new lazy subtree', async () => {
    const output = new FactoryGraph()
    output.recordShell(`${graph}({epoch:3,ids:["root"],nums:[0],edges:[[]]});`)
    const patch = (literal: string) => ({
        type: 'Patch' as const,
        code: `__rolldown_payload__.registerGraph(${literal});`
    })
    const requests: string[] = []
    await output.render(
        {
            async renderPatch(query) {
                requests.push(query)
                return requests.length === 1
                    ? patch('{ids:["root","new"],nums:[0,1],edges:[[]],dynamicEdges:{0:[1]}}')
                    : patch('{ids:["new","child"],nums:[1,2],edges:[[1],[]]}')
            }
        },
        2,
        ['root', 'new']
    )
    assert.deepEqual(requests, ['s=3&g=2&u=bAQ&e=bAQ', 's=3&g=2&l=bAg&e=bAQ'])
    await output.render(
        {
            async renderPatch(query) {
                assert.equal(query, 's=3&g=3&u=bBQ&e=bBw')
                return patch('{ids:["root","child","new"],nums:[0,2,1],edges:[[],[]],dynamicEdges:{0:[2]}}')
            }
        },
        3,
        ['root', 'child']
    )
})

test('stops a factory transaction on a reload response or an incomplete graph', async () => {
    const output = new FactoryGraph()
    output.recordShell(`${graph}({epoch:3,ids:["root"],nums:[1],edges:[[]]});`)
    const stale = new Set(['root'])
    await assert.rejects(
        output.render({ renderPatch: async () => ({ type: 'Reload', reason: 'different epoch' }) }, 2, stale),
        /different epoch/
    )
    await assert.rejects(
        output.render({ renderPatch: async () => ({ type: 'Patch', code: 'noop()' }) }, 2, stale),
        /Missing Rolldown factory graph/
    )
})
