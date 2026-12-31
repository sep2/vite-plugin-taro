import { resolveTaroRuntime } from '../../../utils/packages.ts'
import { miniTaroRuntimeId } from '../module/module.ts'

// @tarojs/shared needs animation frames before the Mini runtime finishes initializing its hooks.
const frameScheduler = resolveTaroRuntime('runtime/raf')

/** Taro's renderer-owned bindings. window stays native; portable APIs use native globals or explicit polyfills. */
export const miniBrowserBindings = {
    document: [miniTaroRuntimeId, 'document'],
    navigator: [miniTaroRuntimeId, 'navigator'],
    requestAnimationFrame: [frameScheduler, 'raf'],
    cancelAnimationFrame: [frameScheduler, 'caf'],
    Element: [miniTaroRuntimeId, 'TaroElement'],
    SVGElement: [miniTaroRuntimeId, 'SVGElement'],
    MutationObserver: [miniTaroRuntimeId, 'MutationObserver'],
    history: [miniTaroRuntimeId, 'history'],
    location: [miniTaroRuntimeId, 'location']
} satisfies Record<string, [string, string]>
