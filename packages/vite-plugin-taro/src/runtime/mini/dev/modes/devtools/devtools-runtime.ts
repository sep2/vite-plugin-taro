/*
 * DevTools adapter injected into the App-global Rolldown runtime chunk. Every Page evaluates the inert `hmr/patches.js` payload
 * before its route capsule, while this singleton survives Page JavaScript hot reload as the App keeps running. That lifetime difference is
 * what allows module and React state to survive repeated native Page registration.
 */

import type { PatchBatch, RuntimePatch } from '../../hmr-protocol.ts'
import { type ConnectMiniSocket, MiniHmrRuntime } from '../../mini-hmr-runtime.ts'
import { injectPageHmr as injectDevtoolsPageHmr } from './inject-page-hmr.ts'

/**
 * One physical DevTools patch. DevTools compiles `factory` as native project JavaScript; invoking it registers updated Rolldown
 * factories but does not execute application modules, allowing the shared runtime to install every definition before rendering.
 */
type DevtoolsPatch = RuntimePatch & {
    readonly factory: (runtime: MiniHmrRuntime) => void
}

type HmrPageConfig = Parameters<typeof injectDevtoolsPageHmr>[0]

/** Adapts physical DevTools patch modules and Page replacement onto the shared Mini Program HMR runtime. */
class DevtoolsHmrRuntime extends MiniHmrRuntime {
    /** Applies one Page-delivered payload before the native shell imports its route capsule. */
    applyPatches(batch: PatchBatch<DevtoolsPatch> | undefined): void {
        if (batch) {
            this.applyPatchPayload(batch, (patch) => patch.factory(this))
        }
    }

    /** Preserves the mounted Page connection while DevTools re-registers its static config. */
    injectPageHmr(config: HmrPageConfig): HmrPageConfig {
        return injectDevtoolsPageHmr(config)
    }
}

/** Creates one platform-connected adapter for installation by a thin target runtime entry. */
export function createDevtoolsHmrRuntime(connectSocket: ConnectMiniSocket): DevtoolsHmrRuntime {
    return new DevtoolsHmrRuntime(connectSocket)
}
