import type { BindingPatchResponse } from 'rolldown/experimental'

/** Shared Vite WebSocket path for runtime reports and mode-specific HMR events. */
export const hmrEndpointPath = '/__vpt_hmr__'

export type { HmrInfo, RuntimeReport } from '../../../../runtime/mini/dev/hmr-protocol.ts'

/** Native delivery associates each rendered patch with its change roots and build-local sequence. */
export type PatchUpdate = Extract<BindingPatchResponse, { type: 'Patch' }> & {
    filename: string
    changedIds: string[]
    seq: number
}

/**
 * One cumulative patch suffix coupled to its build identity. Delivery receives this structured value instead of reading journal
 * state, keeping physical rendering stateless and making stale-build rejection part of the payload the runtime actually sees.
 */
export type PatchPublication = Readonly<{
    buildId: string
    patches: readonly PatchUpdate[]
}>
