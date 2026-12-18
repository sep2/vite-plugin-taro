import type { Plugin } from 'rolldown'
import type { DevEngine } from 'rolldown/experimental'
import type { ModuleGraphDelta } from 'rolldown/experimental/runtime'

export type FactoryRow = Readonly<{ id: string; imports: string[]; dynamicImports: string[] }>
export type FactoryPacket = Readonly<{ code: string; filename: string; rows: FactoryRow[]; importsChanged: boolean }>

type CompilerGraph = ModuleGraphDelta & { nums: number[] }

// Rolldown emits one line of JSON literals with bare field names and sparse numeric keys.
// Skip quoted IDs and binding names verbatim, even when they contain key-like text.
function readGraph(code: string, receiver: string): CompilerGraph | undefined {
    const prefix = `${receiver}.registerGraph(`
    const start = code.indexOf(prefix)
    if (start < 0) {
        return
    }
    const end = code.indexOf('\n', start)
    const literal = code.slice(start + prefix.length, end < 0 ? -2 : end - 2)
    const json = literal.replace(/"(?:[^"\\]|\\.)*"|(?<=[{,])\w+(?=:)/g, (token) =>
        token.startsWith('"') ? token : `"${token}"`
    )
    const graph: CompilerGraph = JSON.parse(json)
    if (!Array.isArray(graph?.ids) || !Array.isArray(graph.nums) || !Array.isArray(graph.edges)) {
        throw new Error('Invalid Rolldown module graph arrays')
    }
    return graph
}

// Rolldown numbers modules across the session. Its bitset wire format is little-endian.
function include(bytes: number[], num: number) {
    const index = num >>> 3
    bytes[index] = (bytes[index] ?? 0) | (1 << (num & 7))
}

function encode(key: string, bytes: number[]) {
    return bytes.length ? `&${key}=b${Buffer.from(bytes).toString('base64url')}` : ''
}

/** One complete output and its incremental additions share Rolldown's session numbers. */
export class FactoryGraph {
    // The shell supplies the epoch. Each delivered row extends the set of available definitions.
    private epoch: number | undefined
    private readonly numbers = new Map<string, number>()
    private readonly emitted: number[] = []
    // Reuse the wire representation across saves until the graph grows.
    private encodedBoundary: string | undefined
    // Pending dynamic targets are drained together before each pull.
    private readonly roots = new Set<number>()
    // Ordered session numbers let CSS invalidation compare only the rows in a patch.
    private readonly imports: number[][] = []

    recordShell(code: string) {
        const graph = readGraph(code, '__rolldown_runtime__')
        if (graph) {
            this.epoch ??= graph.epoch
            this.record(graph)
        }
    }

    private record({ ids, nums, edges, dynamicEdges }: CompilerGraph, rows?: FactoryRow[]) {
        // Accumulate changes across all carried rows, including new modules discovered through lazy imports.
        let importsChanged = false
        edges.forEach((edge, i) => {
            if (typeof ids[i] !== 'string' || !Number.isInteger(nums[i])) {
                throw new Error('Invalid Rolldown module ID or number')
            }
            if (!Array.isArray(edge)) {
                throw new Error('Invalid Rolldown module edges')
            }
            const num = nums[i]
            const previous = this.imports[num]
            if (!previous) {
                this.numbers.set(ids[i], num)
                include(this.emitted, num)
                this.encodedBoundary = undefined
            }
            const lazy = dynamicEdges?.[i]
            // Only complete outputs expand the local indices to module names for package placement.
            rows?.push({
                id: ids[i],
                imports: edge.map((index) => ids[index]),
                dynamicImports: lazy?.map((index) => ids[index]) ?? []
            })
            // Reuse the decoded array for the ordered session numbers. -1 separates static and dynamic edges.
            for (let j = 0; j < edge.length; j++) {
                edge[j] = nums[edge[j]]
            }
            if (lazy) {
                edge.push(-1)
                for (const target of lazy) {
                    const root = nums[target]
                    this.roots.add(root)
                    edge.push(root)
                }
            }
            if (!previous || previous.length !== edge.length || edge.some((target, j) => target !== previous[j])) {
                this.imports[num] = edge
                importsChanged = true
            }
        })
        return importsChanged
    }

    /** Initial output collects placement rows. Patches compare only the rows carried by the compiler. */
    async render(engine: Pick<DevEngine, 'renderPatch'>, generation: number, stale?: Iterable<string>) {
        const update: number[] = []
        for (const id of stale ?? []) {
            const num = this.numbers.get(id)
            if (num !== undefined) {
                include(update, num)
            }
        }
        // Every emitted row already has its static closure on disk or in cumulative patches.
        // Rolldown stops at 'e' except for explicit 'u' roots, including stale dependencies
        // behind unchanged parents. Only new definitions change the encoded boundary.
        let changes = encode('u', update)
        const packets: FactoryPacket[] = []
        for (;;) {
            const lazy: number[] = []
            for (const num of this.roots) {
                if (!this.imports[num]) {
                    include(lazy, num)
                }
            }
            this.roots.clear()
            const targets = encode('l', lazy)
            if (!changes && !targets) {
                return packets
            }
            this.encodedBoundary ??= encode('e', this.emitted)
            const query = `s=${this.epoch}&g=${generation}${changes}${targets}${this.encodedBoundary}`
            const response = await engine.renderPatch(query)
            if (response.type === 'Reload') {
                throw new Error(response.reason)
            }
            const graph = readGraph(response.code, '__rolldown_payload__')
            if (!graph) {
                throw new Error('Missing Rolldown factory graph')
            }
            const rows: FactoryRow[] = []
            const importsChanged = this.record(graph, stale === undefined ? rows : undefined)
            packets.push({ code: response.code, filename: 'hmr/factories.js', rows, importsChanged })
            changes = ''
        }
    }
}

/** Capture compiler metadata before the shell renderer or minifier rewrites it. */
export function createFactoryGraphPlugin() {
    // Each full render starts a distinct graph. Queued publications keep their own output's graph.
    let graph: FactoryGraph
    const plugin: Plugin = {
        name: 'vpt:factory-graph',
        renderStart() {
            graph = new FactoryGraph()
        },
        renderChunk: {
            order: 'pre',
            handler(code) {
                graph.recordShell(code)
            }
        },
        generateBundle: {
            order: 'pre',
            handler(_, bundle) {
                // The shell graph supplies lazy targets to renderPatch. Native loaders use the resulting factories.
                for (const [key, file] of Object.entries(bundle)) {
                    if (file.type === 'chunk' && file.facadeModuleId?.endsWith('?rolldown-lazy=1')) {
                        delete bundle[key]
                    }
                }
            }
        }
    }
    return {
        plugin,
        get graph() {
            return graph
        }
    }
}
