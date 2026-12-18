/*
 * Shared Mini Program HMR runtime, bundled into the mode-selected entry and injected into Rolldown's generated runtime chunk.
 * The exported Rolldown `DevRuntime` is bundled with this adapter instead of relying on an implicitly injected base class.
 *
 * Concrete modes decide how executable registrations arrive—native project JavaScript or interpreted source—and provide only a
 * synchronous installer. This class owns the invariant that installation, graph propagation, cache eviction, boundary execution,
 * and ACK form one application transaction; it has no file-delivery or interpreter policy of its own.
 */

import { DevRuntime } from 'rolldown/experimental/runtime'
import {
    type HmrInfo,
    type PatchBatch,
    type RuntimeControlMessage,
    type RuntimePatch,
    type RuntimeReport,
    runtimeControlEvent,
    runtimeReportEvent
} from './hmr-protocol.ts'
import { polyfillQueueMicrotask } from './polyfill/polyfill-queue-microtask.ts'

/** HMR identity for one running App; only the committed application frontier mutates. */
type HmrSession = {
    /** Rejects delayed patch delivery and identifies reports after a newer full build exists. */
    readonly buildId: string
    // Commit only after the synchronous acceptance callbacks succeed.
    appliedSeq: number
}

type RuntimeReportData =
    | Readonly<{ kind: 'startup' }>
    | Readonly<{ kind: 'applied'; seq: number }>
    | Readonly<{ kind: 'rebuild'; reason: string }>

type HmrUpdate = Readonly<{
    boundaries: readonly string[]
    updateSet: ReadonlySet<string>
}>

type AcceptCallback = (moduleExports: unknown) => void

/**
 * Per-module hot state, mirroring Rolldown's web runtime: accept is a passive registration;
 * the propagation invokes the previous execution's callbacks with the fresh exports.
 */
class MiniHotContext {
    /**
     * Callbacks registered by this module execution. The array is allocated on first accept,
     * remains attached to the old execution across cache eviction, and is invoked by the next
     * boundary execution. Undefined means this context stays passive.
     */
    private acceptCallbacks: Array<AcceptCallback | undefined> | undefined

    /** Stable module identity and shared sparse index used only when this context accepts. */
    private readonly moduleId: string
    private readonly acceptingContexts: Map<string, MiniHotContext>
    private readonly disposeCallbacks: Map<string, Array<() => void>>

    constructor(
        moduleId: string,
        acceptingContexts: Map<string, MiniHotContext>,
        disposeCallbacks: Map<string, Array<() => void>>
    ) {
        this.moduleId = moduleId
        this.acceptingContexts = acceptingContexts
        this.disposeCallbacks = disposeCallbacks
    }

    /** Cleanup registration is independent of accepting updates; passive dependencies ay own native listenemrs. */
    dispose(callback: () => void): void {
        const callbacks = this.disposeCallbacks.get(this.moduleId)
        if (callbacks) {
            callbacks.push(callback)
        } else {
            this.disposeCallbacks.set(this.moduleId, [callback])
        }
    }

    accept(callback?: AcceptCallback): void {
        if (!this.acceptCallbacks) {
            this.acceptCallbacks = [callback]
            this.acceptingContexts.set(this.moduleId, this)
            return
        }
        this.acceptCallbacks.push(callback)
    }

    /** Invokes this old context's callbacks; invalidation aborts the update synchronously. */
    runAccept(moduleExports: unknown): void {
        const callbacks = this.acceptCallbacks
        if (!callbacks) {
            throw new Error(`passive hot context reached as boundary: ${this.moduleId}`)
        }

        for (const callback of callbacks) {
            callback?.(moduleExports)
        }
    }

    invalidate(reason?: string): never {
        throw new Error(reason ?? 'the accepting module invalidated the update')
    }

    // Vite's generated CSS module calls hot.prune with its style teardown; the physical
    // rebuild replaces styles wholesale, so it is a no-op.
    prune(_callback?: () => void): void {}
}

/** Task-scoped transport shared by Mini Program HMR adapters, retaining native terminal diagnostics. */
export type MiniSocketTask = Readonly<{
    send(options: Readonly<{ data: string }>): void
    close(options: Readonly<{ code: number; reason: string }>): void
    onOpen(listener: () => void): void
    onClose(listener: (details?: unknown) => void): void
    onError(listener: (details?: unknown) => void): void
    onMessage(listener: (result: Readonly<{ data: unknown }>) => void): void
}>

/** Connects one App-level HMR socket using the active platform API. */
export type ConnectMiniSocket = (endpoint: string) => MiniSocketTask

/** Shared Mini Program host mechanics extending the Rolldown contract instead of reimplementing it. */
export class MiniHmrRuntime extends DevRuntime {
    /** Shared host object supplied to the runtime bundle and exposed to HMR factories. */
    readonly vptGlobal = globalThis

    /**
     * One session for the running App. Undefined only before the mode-selected entry initializes the runtime; its identity then
     * stays fixed while appliedSeq records the committed frontier.
     */
    private session: HmrSession | undefined

    // Set only by native OPEN and cleared on close/error: this reference is the authority for whether reports can be sent.
    private socket: MiniSocketTask | undefined

    // One socket belongs to this App runtime. Its first failure or deliberate stop silences subsequent error/close warnings.
    private disconnectWarningHandled = false

    /**
     * Sparse current-generation accepting boundaries keyed by module id. Entries alone must
     * outlive Rolldown module-cache eviction so old callbacks can receive fresh exports.
     * createModuleHotContext removes the prior generation immediately; first accept inserts
     * the new one. Passive contexts are never retained, so space is O(number of boundaries).
     */
    private readonly moduleHotContexts = new Map<string, MiniHotContext>()

    // Retain only modules that registered cleanup; eviction consumes their callbacks before replacement factories execute.
    private readonly moduleDisposeCallbacks = new Map<string, Array<() => void>>()

    /** Immutable platform socket constructor retained until the running App initializes. */
    private readonly connectSocket: ConnectMiniSocket

    constructor(connectSocket: ConnectMiniSocket) {
        super()

        // Generated React Refresh boundaries need this host primitive before any application factory runs.
        // Installing it in the shared development runtime covers every Mini target and mode without production overhead.
        polyfillQueueMicrotask(this.vptGlobal)

        this.connectSocket = connectSocket
    }

    /**
     * Generated code calls this before registerModule. Each execution immediately retires its previous accepting boundary;
     * calling accept registers the new context after the apply plan captured old callbacks.
     */
    override createModuleHotContext(moduleId: string): MiniHotContext {
        // A new execution supersedes the old boundary before it decides whether to accept.
        this.disposeModule(moduleId)
        this.moduleHotContexts.delete(moduleId)
        return new MiniHotContext(moduleId, this.moduleHotContexts, this.moduleDisposeCallbacks)
    }

    /** Native listener cleanup runs before the old exports are evicted, including dependencies below a Refresh boundary. */
    override removeModuleCache(moduleId: string): void {
        this.disposeModule(moduleId)
        super.removeModuleCache(moduleId)
    }

    private disposeModule(moduleId: string): void {
        const callbacks = this.moduleDisposeCallbacks.get(moduleId)
        this.moduleDisposeCallbacks.delete(moduleId)
        for (const callback of callbacks ?? []) {
            callback()
        }
    }

    // Each package shares a single in-flight native require across all of its dynamic roots.
    private readonly packages = new Map<string, () => Promise<void>>()

    registerPackage(ids: readonly string[], load: () => Promise<(runtime: MiniHmrRuntime) => void>): void {
        // A failed native download leaves the archive eligible for the next import.
        let pending: Promise<void> | undefined
        const prepare = () => {
            pending ??= load()
                .then((install) => install(this))
                .catch((error: unknown) => {
                    pending = undefined
                    throw error
                })
            return pending
        }
        for (const id of ids) {
            this.packages.set(id, prepare)
        }
    }

    /** Rolldown calls this only when a dynamic target or one of its static dependencies is missing. */
    override async pullPatch(updateIds: Set<string>, lazyIds?: Set<string>): Promise<number> {
        const closure = new Set([...updateIds, ...(lazyIds ?? [])])
        const loads = new Set<Promise<void>>()
        for (const id of closure) {
            if (this.isExecuted(id)) {
                continue
            }
            if (!this.hasFactory(id)) {
                const load = this.packages.get(id)
                if (!load) {
                    throw new Error(`Missing factory for ${id}`)
                }
                loads.add(load())
            }
            for (const dep of this.staticImports.get(id)?.edges ?? []) {
                closure.add(dep)
            }
        }
        await Promise.all(loads)
        return loads.size
    }

    /** Computes accepting boundaries and every executed module that must be re-armed. */
    private computeHmrUpdate(changedIds: Iterable<string>): HmrUpdate | undefined {
        // Mutable traversal accumulators are confined to one synchronous update plan.
        const boundaries: string[] = []
        const updateSet = new Set<string>()

        for (const changedId of changedIds) {
            if (!this.isExecuted(changedId)) continue

            // Mutable only for the current DFS path, providing O(1) cycle checks.
            const path = new Set([changedId])
            const fullReloadReason = this.bubble(changedId, path, updateSet, boundaries)
            if (fullReloadReason) {
                throw new Error(fullReloadReason)
            }
        }

        return boundaries.length > 0 ? { boundaries, updateSet } : undefined
    }

    /** Walks executed importers until an accepting boundary is found. */
    private bubble(
        moduleId: string,
        path: Set<string>,
        updateSet: Set<string>,
        boundaries: string[]
    ): string | undefined {
        if (updateSet.has(moduleId)) return undefined
        updateSet.add(moduleId)

        if (this.moduleHotContexts.has(moduleId)) {
            boundaries.push(moduleId)
            return undefined
        }

        // A Page wrapper can import itself in Rolldown's graph. That edge makes no progress toward an accepting boundary;
        // excluding it preserves real multi-module cycle detection below without rejecting an otherwise valid Page update.
        const importers = this.getImporters(moduleId).filter(
            (importer) => importer !== moduleId && this.isExecuted(importer)
        )

        if (importers.length === 0) {
            return `no HMR boundary found for module ${moduleId}`
        }

        for (const importer of importers) {
            if (path.has(importer)) {
                return `circular HMR propagation between ${moduleId} and ${importer}`
            }

            path.add(importer)
            const fullReloadReason = this.bubble(importer, path, updateSet, boundaries)
            path.delete(importer)
            if (fullReloadReason) return fullReloadReason
        }
        return undefined
    }

    /**
     * Applies one patch in three phases: capture old contexts, evict the whole update set,
     * then re-run accepting modules and pass their fresh exports to the old contexts.
     */
    private applyHmrUpdate(changedIds: Iterable<string>): void {
        const update = this.computeHmrUpdate(changedIds)
        if (!update) return

        for (const moduleId of update.updateSet) {
            if (!this.hasFactory(moduleId)) {
                throw new Error(`no HMR factory for module ${moduleId}`)
            }
        }

        const applies = update.boundaries.map((moduleId) => ({
            moduleId,
            hotContext: this.moduleHotContexts.get(moduleId)
        }))

        // This eviction must happen before initModule: otherwise its cache gate returns the
        // old exports and the freshly registered factory never executes.
        for (const moduleId of update.updateSet) {
            this.removeModuleCache(moduleId)
        }

        for (const { moduleId, hotContext } of applies) {
            hotContext?.runAccept(this.initModule(moduleId))
        }
    }

    /**
     * Initializes exactly once each time DevTools loads the App. Repeated entry evaluation must not replace the identity or reset `appliedSeq`, because
     * the new Page registration must observe the same build and committed sequence.
     */
    initialize(info: HmrInfo): void {
        if (this.session) {
            return
        }

        this.session = { buildId: info.buildId, appliedSeq: 0 }

        const socket = this.connectSocket(info.endpoint)
        const handleDisconnect = (details?: unknown) => {
            this.socket = undefined
            if (this.disconnectWarningHandled) {
                return
            }
            this.disconnectWarningHandled = true
            console.warn(
                '[vpt] HMR disconnected. Ensure the Vite dev server is running, then reload the Mini Program in DevTools.',
                ...(details === undefined ? [] : [details])
            )
        }
        socket.onClose(handleDisconnect)
        socket.onError(handleDisconnect)
        socket.onOpen(() => {
            this.socket = socket
            this.sendReport({ kind: 'startup' })
        })

        socket.onMessage(({ data }) => {
            if (typeof data !== 'string') return
            const message = JSON.parse(data) as Readonly<{
                type: string
                event?: string
                data?: unknown
            }>
            if (message.type !== 'custom' || !message.event) return
            if (message.event === runtimeControlEvent) {
                const control = message.data as RuntimeControlMessage
                this.stopSocket(control.reason)
                return
            }
            this.onSocketEvent(info, message.event, message.data)
        })
    }

    /** Receives mode-specific Vite custom events after shared control messages have been handled. */
    protected onSocketEvent(_info: HmrInfo, _event: string, _data: unknown): void {}

    /** Closes the sole socket after terminal host control or patch failure in either mode. */
    protected stopSocket(reason: string): void {
        if (!this.session) {
            throw new Error('Mini Program HMR socket is not initialized')
        }
        const socket = this.socket
        // Mark intentional shutdown before invoking the native API, which may immediately emit close or error.
        this.disconnectWarningHandled = true
        this.socket = undefined
        socket?.close({ code: 1000, reason: reason })
    }

    /** Install only the unseen suffix, then refresh the union of its changes once. */
    protected applyPatchPayload<Patch extends RuntimePatch>(
        { buildId, patches }: PatchBatch<Patch>,
        install: (patch: Patch) => void
    ): void {
        const session = this.session
        if (!session || buildId !== session.buildId) {
            console.warn('[vpt] patches for a stale build')
            return
        }
        if (!this.socket) {
            return
        }
        if (session.appliedSeq === 0 && patches[0].seq > 1) {
            this.sendReport({ kind: 'startup' })
            return
        }

        // Keep the committed sequence fixed until every factory and acceptance callback succeeds.
        let seq = session.appliedSeq
        const changedIds = new Set<string>()
        try {
            for (const patch of patches) {
                if (patch.seq <= session.appliedSeq) {
                    continue
                }
                if (patch.seq !== seq + 1) {
                    throw new Error(`missing patch sequence ${seq + 1}`)
                }
                install(patch)
                for (const id of patch.changedIds) {
                    changedIds.add(id)
                }
                seq = patch.seq
            }
            if (seq === session.appliedSeq) {
                return
            }
            this.applyHmrUpdate(changedIds)
            session.appliedSeq = seq
        } catch (error) {
            // A partial installation can only be recovered from a complete disk baseline.
            console.warn('[vpt] patch batch failed; apply stopped', error)
            this.sendReport({ kind: 'rebuild', reason: error instanceof Error ? error.message : String(error) })
            this.stopSocket('patch application stopped')
            return
        }
        this.sendReport({ kind: 'applied', seq })
    }

    /** Sends one application-frontier or rebuild report through the shared Vite WebSocket. */
    private sendReport(data: RuntimeReportData): void {
        const session = this.session
        if (!session) {
            // A report without initialize is a programming error; fail loudly instead of
            // silently dropping the sync traffic.
            throw new Error('Mini Program dev runtime is not initialized')
        }
        const report: RuntimeReport = { buildId: session.buildId, ...data }
        this.socket?.send({ data: JSON.stringify({ type: 'custom', event: runtimeReportEvent, data: report }) })
    }
}
