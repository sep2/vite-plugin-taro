import path from 'node:path'
import type { Plugin } from 'rolldown'
import { normalizePath } from 'vite'
import { createExactModuleIdFilter } from '../../../utils/modules.ts'
import { miniPageCapsuleId, pageComponentId } from '../module/module.ts'
import type { HmrInfo } from './hmr-protocol.ts'
import { injectDevPageComponent } from './inject-dev-page-component.ts'
import { readModuleNumbers } from './read-module-numbers.ts'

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
        },
        renderChunk: {
            order: 'pre',
            handler(code, chunk) {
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
                const { ids, nums, epoch } = readModuleNumbers(code)
                numbers.epoch = epoch
                for (const [index, id] of ids.entries()) {
                    if (localPages.has(id)) {
                        numbers.ids.push(id)
                        numbers.nums.push(nums[index])
                    }
                }
            }
        }
    } satisfies Plugin
    return { plugin, snapshot: () => numbers }
}
