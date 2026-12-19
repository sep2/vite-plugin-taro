import assert from 'node:assert/strict'
import path from 'node:path'
import type { Program } from '@oxc-project/types'
import type { Plugin, RenderedChunk } from 'rolldown'
import { normalizePath } from 'vite'
import { createExactModuleIdFilter } from '../../../utils/modules.ts'
import { miniPageCapsuleId, pageComponentId } from '../module/module.ts'
import type { HmrInfo } from './hmr-protocol.ts'
import { injectDevPageComponent } from './inject-dev-page-component.ts'
import { readModuleNumbers } from './read-module-numbers.ts'

export type PageCapsuleHmr = ReturnType<typeof createPageCapsuleHmr>

/** Share each Page's factory ID between its capsule and the App's initial HMR metadata. */
export function createPageCapsuleHmr() {
    // The compiler fixes its working directory before transforms, independently of Vite's project root.
    let compilerCwd: string
    // Cached transforms survive full renders. Keep the ID pair for each resolved component across those renders.
    const componentIds = new Map<string, string>()
    // Rolldown assigns fresh session numbers on each complete render.
    let numbers: HmrInfo['pages']
    const plugin = {
        name: 'vpt:mini-page-capsule-hmr',
        buildStart({ cwd }) {
            compilerCwd = cwd
        },
        transform: {
            order: 'pre',
            filter: { id: createExactModuleIdFilter(miniPageCapsuleId) },
            async handler(capsuleCode, capsuleId) {
                const component = await this.resolve(pageComponentId, capsuleId)
                if (!component) {
                    throw new Error(`Failed to resolve Page component imported by ${capsuleId}`)
                }
                const componentId = normalizePath(path.relative(compilerCwd, component.id))
                componentIds.set(component.id, componentId)
                return injectDevPageComponent({ capsuleCode, componentId, capsuleId })
            }
        },
        renderStart() {
            numbers = { ids: [], nums: [] }
        }
    } satisfies Plugin

    /** Consume the renderer's input AST synchronously. Only IDs and session numbers outlive the render. */
    function collect(chunk: Pick<RenderedChunk, 'fileName' | 'moduleIds'>, program: Program): void {
        // Only patch-mode DevEngines register Page components.
        if (componentIds.size === 0) {
            return
        }
        // Graph rows include dependencies from other chunks. Only publish this chunk's own Pages.
        const localPages = new Set<string>()
        for (const id of chunk.moduleIds) {
            const componentId = componentIds.get(id)
            if (componentId !== undefined) {
                localPages.add(componentId)
            }
        }
        if (localPages.size === 0) {
            return
        }

        const graph = readModuleNumbers(program)
        assert(graph, `Missing Rolldown graph registration in ${chunk.fileName}`)
        numbers.epoch = graph.epoch
        for (const [index, id] of graph.ids.entries()) {
            if (localPages.has(id)) {
                numbers.ids.push(id)
                numbers.nums.push(graph.nums[index])
            }
        }
    }

    return { plugin, collect, snapshot: () => numbers }
}
