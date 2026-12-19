import assert from 'node:assert/strict'
import type { Plugin } from 'rolldown'
import type { BindingHmrUpdate, DevEngine } from 'rolldown/experimental'
import { DevRuntime } from 'rolldown/experimental/runtime'
import { type RuntimeChange, runtimeChangeEvent, runtimeReportEvent } from '../../runtime/mini/dev/hmr-protocol.ts'
import type { PatchUpdate } from '../plugins/mini/dev/hmr-protocol.ts'
import { readModuleNumbers } from '../plugins/mini/dev/read-module-numbers.ts'
import { parseMiniChunk } from '../plugins/mini/render/parse-mini-chunk.ts'

/** A fixture client with all baseline modules loaded, for compiler and transport tests without native shells. */
export function createTestHmrClient() {
    // Each full output supplies its own session numbers and starts a new delivery sequence.
    let runtime: DevRuntime
    let seq = 0
    const plugin: Plugin = {
        name: 'test:hmr-client',
        renderStart() {
            runtime = new DevRuntime()
            seq = 0
        },
        renderChunk: {
            order: 'pre',
            handler(code, chunk) {
                const graph = readModuleNumbers(parseMiniChunk(code, chunk.fileName))
                if (!graph) {
                    return
                }
                runtime.registerGraph({ ...graph, localCount: 0, edges: [] })
                for (const id of graph.ids) {
                    if (!runtime.isExecuted(id)) {
                        runtime.registerModule(id)
                    }
                }
            }
        }
    }

    function query({ changedIds, invalidations }: Pick<RuntimeChange, 'changedIds' | 'invalidations'>) {
        for (const { gen, staleIds } of invalidations) {
            runtime.markStale(staleIds, gen)
        }
        const gen = invalidations.at(-1)!.gen
        return { gen, query: runtime.encodeHave(new Set(changedIds)) }
    }

    return {
        plugin,
        listen(socket: WebSocket) {
            socket.addEventListener('message', (event: MessageEvent<string>) => {
                const message: { event: string; data: RuntimeChange } = JSON.parse(event.data)
                if (message.event === runtimeChangeEvent) {
                    const data = { kind: 'pull', buildId: message.data.buildId, ...query(message.data) }
                    socket.send(JSON.stringify({ type: 'custom', event: runtimeReportEvent, data }))
                }
            })
        },
        async pull(engine: DevEngine, update: Extract<BindingHmrUpdate, { type: 'Changed' }>): Promise<PatchUpdate> {
            const request = query({ changedIds: update.changedIds, invalidations: [update] })
            const response = await engine.renderPatch(request.query)
            assert.equal(response.type, 'Patch')
            seq++
            return { ...response, seq, changedIds: update.changedIds, filename: `patch-${seq}.js` }
        }
    }
}
