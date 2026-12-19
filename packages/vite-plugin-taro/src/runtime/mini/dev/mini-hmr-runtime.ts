/*
 * Shared Mini Program HMR runtime, bundled into the mode-selected entry and injected into Rolldown's generated runtime chunk.
 * The exported Rolldown `DevRuntime` is bundled with this adapter instead of relying on an implicitly injected base class.
 *
 * Concrete modes decide how executable registrations arrive—native project JavaScript or interpreted source—and provide only a
 * synchronous installer. This class owns the invariant that installation, graph propagation, cache eviction, boundary execution,
 * and ACK form one application transaction; it has no file-delivery or interpreter policy of its own.
 */

import type { ElementType } from 'react'
import { DevRuntime } from 'rolldown/experimental/runtime'
import {
    type HmrInfo,
    type RuntimeChange,
    type RuntimeControlMessage,
    type RuntimeReport,
    type RuntimeReportData,
    runtimeChangeEvent,
    runtimeControlEvent,
    runtimeReportEvent
} from './hmr-protocol.ts'
import { polyfillQueueMicrotask } from './polyfill/polyfill-queue-microtask.ts'

/** HMR identity for one running App; only the committed application frontier mutates. */
type HmrSession = {
    /** Rejects delayed patch delivery and identifies reports after a newer full build exists. */
    readonly buildId: string
    /**
     * Highest contiguous application sequence whose installation, graph propagation, and accept callbacks all succeeded.
     * Host-filtered native asset updates consume no sequence. Replayed mode deliveries read this watermark; it advances only
     * after an atomic batch succeeds and resets only when DevTools reloads the App.
     */
    appliedSeq: number
}

/** Mode-independent patch metadata consumed by the shared sequence and graph reducer. */
export type RuntimePatch = Readonly<{
    seq: number
    /** Stable ids of the changed modules; synchronous application walks the graph from these roots. */
    changedIds: readonly string[]
}>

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
    readonly moduleId: string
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
        super('')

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

    /** DevTools re-executes the native shell in place. Its previous hot context is disposed before registerModule. */
    trackPageShell(hot: MiniHotContext): void {
        hot.dispose(() => super.removeModuleCache(hot.moduleId))
    }

    /** Native listener cleanup runs before the old exports are evicted, including cold-capsule replacement. */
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

    /** Resolves a cold Page against patches installed before its physical capsule first executed. */
    resolvePageComponent(moduleId: string, baseline: ElementType): ElementType {
        if (!this.hasFactory(moduleId)) {
            return baseline
        }

        // An unopened native Page evaluates its original capsule after the patch has already been ACKed. That capsule
        // registers baseline exports in Rolldown's cache, shadowing the installed patch factory. Only evict that exact
        // baseline reference: an already-refreshed Page's current exports must not be re-executed on every render.
        if (this.isExecuted(moduleId) && this.loadExports(moduleId).default === baseline) {
            this.removeModuleCache(moduleId)
        }
        return this.initModule(moduleId).default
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
     * either change could acknowledge factories against another host client or replay already committed application generations.
     */
    initialize(info: HmrInfo): void {
        if (this.session) {
            return
        }

        this.session = { buildId: info.buildId, appliedSeq: 0 }
        this.setOutputGeneration(info.generation)
        // Expose unopened Pages to encodeHave without executing them or installing dependency rows.
        this.registerGraph({ ...info.pages, localCount: 0, edges: [] })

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
            if (message.event === runtimeChangeEvent) {
                const change = message.data as RuntimeChange
                if (change.buildId === info.buildId) {
                    this.requestPatch(change)
                }
                return
            }
            if (message.event === runtimeControlEvent) {
                const control = message.data as RuntimeControlMessage
                this.stopSocket(control.reason)
                return
            }
            this.onSocketEvent(info, message.event, message.data)
        })
    }

    /** The live App alone knows the executed importer paths and their accepting boundaries. */
    private requestPatch({ changedIds, invalidations }: RuntimeChange): void {
        try {
            for (const { staleIds, gen } of invalidations) {
                this.markStale(staleIds, gen)
            }
            // Include changed Pages even before first mount; only executed paths propagate to importers.
            const update = this.computeHmrUpdate(changedIds)
            // Roots start with the changed modules and grow only along the App's live importer paths.
            const roots = new Set(changedIds)
            for (const id of update?.updateSet ?? []) {
                roots.add(id)
            }
            const gen = invalidations[invalidations.length - 1].gen
            this.sendReport({ kind: 'pull', gen, query: this.encodeHave(roots) })
        } catch (error) {
            this.requestRebuild(error, 'patch request failed')
        }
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

    /**
     * Applies one mode-delivered cumulative payload through its mode-specific patch installer.
     *
     * Application is deliberately synchronous so every later message observes the committed module generation. The installer is
     * the only mode seam; sequence validation and ACK reporting stay here so no mode can mistake delivery for application.
     */
    protected applyPatchPayload<Patch extends RuntimePatch>(
        payload: Readonly<{ buildId: string; patches: readonly Patch[] }>,
        installPatch: (patch: Patch) => void
    ): void {
        const session = this.session
        if (!session || payload.buildId !== session.buildId) {
            console.warn('[vpt] patches for a stale build')
            return
        }

        if (!this.socket) {
            // Before OPEN the newly loaded App uses only the disk baseline. Startup requests a rebuild if patches were published;
            // do not replay their factories early or queue them for later. Closed connections likewise cannot acknowledge updates.
            return
        }

        if (session.appliedSeq === 0 && payload.patches.length > 0 && payload.patches[0].seq > 1) {
            // Compile starts from the original bundle, but the physical file can be an ACK-pruned suffix. Do not install it or
            // classify expected startup synchronization as patch corruption. OPEN reports startup automatically; if already
            // connected, ask the host to rebuild the baseline now.
            this.sendReport({ kind: 'startup' })
            return
        }

        const applied = this.applyPatchBatch(session, payload.patches, installPatch)
        if (applied) {
            // The host may publish later generations while synchronous application runs. Reporting only afterward makes this the
            // application frontier: journal history is never pruned merely because a delivery became observable.
            this.sendReport({ kind: 'applied', seq: session.appliedSeq })
        }
    }

    /**
     * Folds one cumulative mode delivery into a single logical HMR update.
     *
     * A delivery may contain several unacknowledged application patches and may be replayed by its mode—for DevTools, every
     * affected live Page evaluates the same physical file. The runtime therefore ignores old sequences, rejects a missing one,
     * and moves directly from the live module generation to the latest published one without intermediate renders.
     *
     * For an appliedSeq of 4:
     *
     * - [5, 6, 7] installs every patch, applies their unioned changedIds, commits appliedSeq 7, and reports 7;
     * - a replay of [5, 6, 7] leaves the latest factories untouched;
     * - [5, 7] fails at expected sequence 6, keeps appliedSeq 4, and requests a complete rebuild.
     */
    private applyPatchBatch<Patch extends RuntimePatch>(
        session: HmrSession,
        patches: readonly Patch[],
        installPatch: (patch: Patch) => void
    ): boolean {
        // Keep the initial watermark immutable throughout the fold. Comparing replays against a moving watermark would allow
        // a duplicate new sequence in the same payload to masquerade as an already-applied patch.
        const previousSeq = session.appliedSeq

        // Mutable only during this synchronous pass. `nextSeq` validates continuity while `changedIds` unions every incremental
        // patch's roots for the one final graph traversal; neither value escapes into persistent runtime state.
        let nextSeq = previousSeq + 1
        const changedIds = new Set<string>()

        try {
            for (const patch of patches) {
                // Replayed delivery prefixes must not let an old installation overwrite newer factories already stored in the
                // Rolldown runtime.
                if (patch.seq <= previousSeq) {
                    continue
                }

                // Every patch is incremental: if one delivery was missed, later patches cannot reconstruct modules changed only
                // by that missing sequence. Rebuilding is safer than silently running a mixed module generation.
                if (patch.seq !== nextSeq) {
                    throw new Error(`missing patch sequence ${nextSeq}`)
                }

                // Mode installation registers module graphs and factories without executing application modules. Running every
                // installer first leaves the registry at the latest generation while avoiding intermediate renders.
                installPatch(patch)

                for (const changedId of patch.changedIds) {
                    changedIds.add(changedId)
                }

                nextSeq++
            }

            // A payload containing only replayed sequences requires no graph work and must not alter the application watermark.
            if (nextSeq === previousSeq + 1) {
                return true
            }

            // A later socket notice can invalidate a factory before DevTools reads its file. Leave the
            // journal unacknowledged until the cumulative publication reaches the announced generation.
            if (this.pushedGen > Math.max(this.appliedGen, this.lastPayloadGen)) {
                return false
            }

            // Apply once after every factory is registered. React Refresh arms a newly executed module's hot.accept callback
            // in a microtask; applying consecutive patches separately would inspect that intermediate context too early and
            // incorrectly bubble through the accepting capsule as though no HMR boundary existed.
            this.applyHmrUpdate(changedIds)

            // Commit application only after graph propagation and boundary callbacks succeed. A failure leaves the old watermark
            // intact and requests a full rebuild below, so a partially applied batch is never acknowledged as healthy.
            this.appliedGen = Math.max(this.appliedGen, this.lastPayloadGen)
            session.appliedSeq = nextSeq - 1
            return true
        } catch (error) {
            // An installer may already have replaced some factories and the module registry has no inverse operation. Keep the
            // old application watermark unacknowledged and request a complete build, the only coherent rollback boundary.
            console.warn('[vpt] patch batch failed; apply stopped', error)
            this.requestRebuild(error, 'patch application stopped')
            return false
        }
    }

    private requestRebuild(error: unknown, reason: string): void {
        this.sendReport({ kind: 'rebuild', reason: error instanceof Error ? error.message : String(error) })
        this.stopSocket(reason)
    }

    /** Sends a pull request or lifecycle report through the shared Vite WebSocket. */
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
