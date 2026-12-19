/** Host-to-App terminal control over the authenticated Vite socket owned by the running App. */
export const runtimeControlEvent = 'vpt:mini-hmr:control'
/** A change notification asks the App which of its factories need replacing. */
export const runtimeChangeEvent = 'vpt:mini-hmr:change'
export type RuntimeChange = Readonly<{
    buildId: string
    changedIds: string[]
    invalidations: { gen: number; staleIds: string[] }[]
}>

/** App requests and receipts share the same authenticated socket. */
export const runtimeReportEvent = 'vpt:mini-hmr:report'

/** Build identity and authenticated socket endpoint fixed for the lifetime of one running App. */
export type HmrInfo = Readonly<{
    buildId: string
    endpoint: string
    generation: number
    pages: { ids: string[]; nums: number[]; epoch?: number }
}>

export type RuntimeReportData =
    | Readonly<{ kind: 'startup' }>
    | Readonly<{ kind: 'pull'; gen: number; query: string }>
    | Readonly<{ kind: 'applied'; seq: number }>
    | Readonly<{ kind: 'rebuild'; reason: string }>

export type RuntimeReport = RuntimeReportData & Readonly<{ buildId: string }>

export type RuntimeControlMessage = Readonly<{ kind: 'close'; reason: string }>
