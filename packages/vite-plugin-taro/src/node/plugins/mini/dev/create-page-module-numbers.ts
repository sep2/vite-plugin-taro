import path from 'node:path'
import type { Plugin } from 'rolldown'
import { normalizePath } from 'vite'
import type { HmrInfo } from './hmr-protocol.ts'
import { readModuleNumbers } from './read-module-numbers.ts'

/** Only unopened Page components need numbers before their native capsules run. */
export function createPageModuleNumbers(components: ReadonlySet<string>) {
    // Each complete render starts a fresh set of compiler-assigned numbers, collected before native lowering.
    let numbers: HmrInfo['pages']
    let cwd: string
    const plugin: Plugin = {
        name: 'vpt:page-module-numbers',
        renderStart(_output, input) {
            cwd = input.cwd
            numbers = { ids: [], nums: [] }
        },
        renderChunk: {
            order: 'pre',
            handler(code, chunk) {
                if (!chunk.moduleIds.some((id) => components.has(id))) {
                    return
                }
                const { ids, nums, epoch } = readModuleNumbers(code)
                numbers.epoch = epoch
                for (const [index, id] of ids.entries()) {
                    if (components.has(normalizePath(path.resolve(cwd, id)))) {
                        numbers.ids.push(id)
                        numbers.nums.push(nums[index])
                    }
                }
            }
        }
    }
    return { plugin, snapshot: () => numbers }
}
