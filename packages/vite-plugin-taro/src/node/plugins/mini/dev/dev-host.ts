import path from 'node:path'
import colors from 'picocolors'
import type { DevEngine, DevOptions } from 'rolldown/experimental'
import { asyncScheduler } from 'rxjs'
import type { ViteDevServer } from 'vite'
import {
    type RuntimeChange,
    type RuntimeControlMessage,
    type RuntimeReport,
    runtimeChangeEvent,
    runtimeControlEvent,
    runtimeReportEvent
} from '../../../../runtime/mini/dev/hmr-protocol.ts'
import { dev } from '../../../utils/vite-rolldown.ts'
import type { MiniContract } from '../mini-contract.ts'
import type { MiniStyleService } from '../styles/create-mini-style-service.ts'
import { appStyleName, globalStyleName } from '../styles/mini-style-names.ts'
import { createHmrResultsStream, type HmrBatch } from './create-hmr-results-stream.ts'
import { createPageModuleNumbers } from './create-page-module-numbers.ts'
import { hmrInfoFileName, renderDevelopmentAppStyle, renderHmrInfo, writeDevelopmentFile } from './hmr-files.ts'
import type { MiniHmrAction, MiniHmrMode } from './hmr-mode.ts'
import { type HmrInfo, hmrEndpointPath, type PatchUpdate } from './hmr-protocol.ts'
import { createHostActions } from './host-actions.ts'
import { type BundledDev, createMiniDevOptionsPlugin, requireSingleOutput } from './mini-dev-options.ts'
import { PatchJournal } from './patch-journal.ts'

declare module 'vite' {
    interface CustomEventMap {
        'vpt:mini-hmr:change': RuntimeChange
        'vpt:mini-hmr:control': RuntimeControlMessage
        'vpt:mini-hmr:report': RuntimeReport
    }
}

export type MiniDevHost = Readonly<{
    close: () => Promise<void>
}>

type HmrUpdatesResult = Parameters<NonNullable<DevOptions['onHmrUpdates']>>[0]
type DevOutputResult = Parameters<NonNullable<DevOptions['onOutput']>>[0]
/** A complete build callback is a host action whether it carries durable output or an initial/later build failure. */
type OutputAction = Readonly<{ kind: 'output'; result: DevOutputResult }>

type HostAction =
    | Readonly<{ kind: 'change'; result: HmrBatch }>
    | Readonly<{ kind: 'error'; error: Error }>
    | Readonly<{ kind: 'report'; report: RuntimeReport }>
    | OutputAction
    | Readonly<{ kind: 'listening' }>

/**
 * Send one change notice per frame, preserving all invalidation generations for DevRuntime.markStale.
 */
const hmrBatchMilliseconds = 16

/**
 * Creates the Mini Program dev host: the adapter that owns the physical Rolldown DevEngine and selected update mode effects.
 * It replaces Vite's browser-oriented `bundledDev.listen()` because a Mini Program cannot execute Vite's browser module graph;
 * its engine must write a native project and either replace complete output or deliver environment-valid patches.
 *
 * The shared style service carries the resolver's immutable App/Page cascade policy while Rolldown remains authoritative for
 * every live import edge. Keeping those responsibilities in the same serialized host transaction prevents JavaScript factories,
 * physical native styles, and the patch journal from describing different source generations.
 */
export async function createMiniDevHost({
    server,
    contract,
    styles,
    hmrMode,
    pageComponents
}: {
    server: ViteDevServer
    contract: Pick<MiniContract, 'options' | 'styles'>
    styles: Pick<MiniStyleService, 'finalizeUpdate'>
    hmrMode: MiniHmrMode
    pageComponents: ReadonlySet<string>
}): Promise<MiniDevHost> {
    const bundledDev = getBundledDev(server)

    // Serialize physical writes, runtime messages and complete build boundaries through one action queue.
    const hostActions = createHostActions<HostAction>(applyHostAction, (action, error) =>
        logMiniError(server.config.logger, `${contract.options.target} HMR ${action.kind} failed`, error)
    )

    // Native files use Vite's project-relative output directory, independently of the process working directory.
    const outDir = path.resolve(server.config.root, server.config.build.outDir)
    // Modes return declarative effects; this host alone owns physical writes, event dispatch, and journal publication ordering.
    const writeFile = (fileName: string, source: string) => writeDevelopmentFile(outDir, fileName, source)

    const journal = new PatchJournal((publication) => dispatchModeAction(hmrMode.publish?.(publication)))

    server.ws.on(runtimeReportEvent, (report) => {
        hostActions.next({ kind: 'report', report: report })
    })

    const pages = createPageModuleNumbers(pageComponents)
    // The output includes changes up to its generation. A newer scan supersedes in-flight pulls even during batching.
    let outputGeneration = 0
    let latestGeneration = 0
    // One App build accumulates roots until a pull succeeds. Only rendered deliveries consume a sequence.
    let session: { buildId: string; seq: number; changedIds: Set<string> }
    const engine: DevEngine = await createEngine()

    const hmrResults = createHmrResultsStream(
        hmrBatchMilliseconds,
        asyncScheduler,
        (result) => {
            hostActions.next({ kind: 'change', result })
        },
        (error) => {
            /*
             * Invalid syntax is a normal intermediate editor generation. Rolldown produced no patch, so neither the published
             * nor applied runtime frontier needs repair. Triggering a complete build here would immediately compile the same
             * invalid source and empirically wedges that DevEngine generation. Admit only the diagnostic; when the user saves
             * valid source, the watch engine emits an ordinary successful callback and resumes the normal publication path.
             */
            hostActions.next({ kind: 'error', error: error })
        }
    )

    /*
     * BundledDev is Vite's mutable environment adapter. Transfer its engine slot to the one physical writer created above so
     * Vite middleware and close() address the same engine; leaving the slot untouched would make listen() create a second,
     * skip-write browser engine with a divergent graph.
     */
    bundledDev._devEngine = engine
    bundledDev.listen = async () => {
        /*
         * Subscribe before run because DevEngine intentionally fulfills run() after an initial plugin failure and emits that
         * Error through onOutput. Observing the existing action edge preserves the exact failure without a second buildEnd
         * Promise or forwarding Subject; waitForAction does not consume the action from concatMap's reducer subscription.
         */
        const initialOutput = hostActions.waitForAction((action): action is OutputAction => action.kind === 'output')
        await engine.run()
        const { result } = await initialOutput
        if (result instanceof Error) {
            throw result
        }
        await engine.ensureCurrentBuildFinish()
        // onOutput admission happens on Rolldown's callback stack, but its style publication runs asynchronously through
        // hostActions. Drain that transaction before returning control to Vite: otherwise the HTTP server can bind while the
        // initial output action is still finalizing styles, causing both that action and the later listening action to observe
        // the port and rotate the build identity twice.
        await hostActions.waitForIdle()
    }

    // Vite binds the port only after initServer (and therefore the initial build) completes, so
    // the actual port is not observable while onOutput runs for the first build. The App metadata
    // is written once the port is real; later full builds rewrite it from onOutput.
    if (hmrMode.rebuildStrategy === 'on-failure') {
        server.httpServer?.once('listening', () => {
            // Port availability is lifecycle data, so initial identity rotation follows prior output actions in the reducer.
            hostActions.next({ kind: 'listening' })
        })
    }

    installDevToolsPrinter(server)

    return {
        close: async () => {
            // Quiet-window completion first admits final HMR publications into the serialized action edge.
            hmrResults.complete()
            await hostActions.waitForIdle()
            // Keep the action edge open until the final generation has admitted every output callback.
            await engine.ensureCurrentBuildFinish()
            await hostActions.complete()
            server.ws.send(runtimeControlEvent, { kind: 'close', reason: 'host closed' })
        }
    }

    /** Materializes one completed build and rotates patch-session state only when the selected mode has one. */
    async function publishBuildBoundary(): Promise<void> {
        if (hmrMode.rebuildStrategy === 'always') {
            // A fresh marker makes every complete output an App-level native-tool reload even when its stylesheet is unchanged.
            const { buildId } = journal.startBuild()
            await writeFile(
                appStyleName(contract.styles.ext),
                renderDevelopmentAppStyle(globalStyleName(contract.styles.ext), buildId)
            )
            return
        }

        const port = boundPort(server)
        if (port === undefined) {
            // Patch runtimes need the real socket port. The listening event publishes the initial build identity.
            return
        }

        server.ws.send(runtimeControlEvent, { kind: 'close', reason: 'build replaced' })
        const { buildId } = journal.startBuild()
        session = { buildId, seq: 0, changedIds: new Set() }

        await publishBuildMetadata(buildId, port)
    }

    /** Executes one mode-selected physical write or broadcast through host-owned infrastructure. */
    async function dispatchModeAction(action: MiniHmrAction | undefined): Promise<void> {
        if (!action) return

        switch (action.kind) {
            case 'write':
                await writeFile(action.fileName, action.source)
                return
            case 'event':
                server.ws.send(action.event, action.data)
                return
        }
    }

    /** Exposes one complete build only after its mode reset and matching socket metadata are durable. */
    async function publishBuildMetadata(buildId: string, port: number): Promise<void> {
        const info: HmrInfo = {
            buildId: buildId,
            endpoint: createSocketEndpoint(server, port),
            generation: outputGeneration,
            pages: pages.snapshot()
        }

        await dispatchModeAction(hmrMode.reset?.())
        await writeFile(hmrInfoFileName, renderHmrInfo(info))
        // The complete-output hook kept the previous physical App-style wrapper in place. Replace it only now, after the selected
        // mode is reset and matching identity is durable. Native development tools treat the App stylesheet as a root, so this
        // write intentionally causes the one full refresh allowed at a complete-build boundary; the refreshed App reads the new
        // info above. Incremental updates must never write this file because an App refresh could replace the runtime while its
        // JavaScript patch is being acknowledged. They publish only the imported App CSS and Page stylesheets instead.
        await writeFile(
            appStyleName(contract.styles.ext),
            renderDevelopmentAppStyle(globalStyleName(contract.styles.ext), buildId)
        )
    }

    /** Reduces one merged source action through the existing authoritative host state. */
    function applyHostAction(action: HostAction): void | Promise<void> {
        switch (action.kind) {
            case 'change':
                return announceChanges(action.result)
            case 'error':
                logMiniError(server.config.logger, `${contract.options.target} HMR update failed`, action.error)
                return
            case 'report':
                return processReport(action.report)
            case 'output':
                if (action.result instanceof Error) {
                    logMiniError(server.config.logger, `${contract.options.target} dev build failed`, action.result)
                    return
                }
                return publishCompleteStyles()
            case 'listening':
                return publishBuildBoundary()
        }
    }

    /** Publishes graph-complete styles before rotating the App-visible build identity. */
    async function publishCompleteStyles(): Promise<void> {
        await styles.finalizeUpdate([], writeFile)
        await publishBuildBoundary()
    }

    /**
     * Applies one runtime receipt to the active shared patch journal.
     *
     * Publication alone never prunes history: only the runtime can prove installation, graph propagation, and accept callbacks
     * completed. A rebuild report likewise enters this serialized edge so it cannot rotate the build during an in-flight write.
     */
    function processReport(report: RuntimeReport): void | Promise<void> {
        // Delayed reports from older builds must never prune the live build's cumulative patch history.
        if (!journal.isCurrentBuild(report.buildId)) {
            return
        }

        switch (report.kind) {
            case 'pull':
                return publishPatch(report)
            case 'startup': {
                if (session.changedIds.size || !journal.isBaselineCurrent()) {
                    requestFullBuild('App started with an outdated baseline')
                }
                return
            }
            case 'rebuild': {
                requestFullBuild(report.reason)
                return
            }
            case 'applied': {
                journal.acknowledge(report.seq)
                return
            }
        }
    }

    /** Creates the physical DevEngine with the shared Mini Program host hooks. */
    async function createEngine(): Promise<DevEngine> {
        const rolldownOptions = await bundledDev.getRolldownOptions()
        const output = requireSingleOutput(rolldownOptions)

        // Append a public options hook without changing Vite's factory or retained plugin list. Keep the same output object:
        // the hook configures Rolldown only; build lifecycle results enter through the engine's output action below.
        return dev(
            {
                ...rolldownOptions,
                plugins: [
                    hmrMode.rebuildStrategy === 'on-failure' && pages.plugin,
                    rolldownOptions.plugins,
                    createMiniDevOptionsPlugin({ server, hmrMode })
                ]
            },
            output,
            {
                // Rebuild mode omits patch results because Rolldown writes complete output itself after every update.
                onHmrUpdates:
                    hmrMode.rebuildStrategy === 'on-failure'
                        ? (result: HmrUpdatesResult) => {
                              if (!(result instanceof Error) && result.update.type === 'Changed') {
                                  latestGeneration = result.update.gen
                              }
                              hmrResults.next(result)
                          }
                        : undefined,
                // Initial and later complete builds share one admission path; startup merely observes the first OutputAction.
                onOutput: (result, info) => {
                    outputGeneration = info?.hmrGeneration ?? 0
                    latestGeneration = outputGeneration
                    hostActions.next({ kind: 'output', result: result })
                },
                rebuildStrategy: hmrMode.rebuildStrategy === 'always' ? 'always' : 'never',
                // Coalesce the filesystem events from one editor save before Rolldown scans the source.
                watch: { skipWrite: false, watcher: { useDebounce: true } }
            }
        )
    }

    /** Centralizes the one diagnostic and DevEngine command used by every rebuild authority. */
    function requestFullBuild(reason: string): void {
        server.config.logger.info(`[vpt] ${contract.options.target} full rebuild required: ${reason}`)
        engine.triggerFullBuild()
    }

    /** A later notice includes every root still waiting for a pull, including changes made offline. */
    function announceChanges({ updates }: HmrBatch): void {
        // Keep invalidations in scan order so DevRuntime can advance its generation once per scan.
        const invalidations: RuntimeChange['invalidations'] = []
        for (const update of updates) {
            if (update.type === 'FullReload') {
                requestFullBuild(update.reason || 'Rolldown FullReload update')
                return
            }
            if (update.type === 'Changed' && update.gen > outputGeneration) {
                for (const id of update.changedIds) {
                    session.changedIds.add(id)
                }
                invalidations.push({ gen: update.gen, staleIds: update.staleIds })
            }
        }
        if (invalidations.length) {
            server.ws.send(runtimeChangeEvent, {
                buildId: session.buildId,
                changedIds: [...session.changedIds],
                invalidations
            })
        }
    }

    /** Render against the same graph the App requested. The next notice carries superseded roots forward. */
    async function publishPatch({ gen, query }: Extract<RuntimeReport, { kind: 'pull' }>): Promise<void> {
        if (gen !== latestGeneration || !session.changedIds.size) {
            return
        }
        const response = await engine.renderPatch(query)
        // Style projection needs resolved imports, including when a second scan overlaps the pull.
        await engine.ensureCurrentBuildFinish()
        if (gen !== latestGeneration) {
            return
        }
        if (response.type === 'Reload') {
            requestFullBuild(response.reason)
            return
        }
        const seq = session.seq + 1
        const patch: PatchUpdate = {
            ...response,
            seq,
            filename: `hmr/patch-${seq}.js`,
            changedIds: [...session.changedIds]
        }
        const finalized = await styles.finalizeUpdate([patch], writeFile)
        session.changedIds.clear()
        session.seq = seq
        await journal.produce(finalized)
    }
}

/** The bound HTTP port, or undefined before Vite's server is listening. */
function boundPort(server: ViteDevServer): number | undefined {
    const httpServer = server.httpServer
    if (!httpServer) {
        return undefined
    }
    const address = httpServer.address()
    if (!address || typeof address === 'string') {
        return undefined
    }
    return address.port
}

/** Materializes the authenticated Vite WebSocket endpoint used by every Mini Program HMR runtime. */
function createSocketEndpoint(server: ViteDevServer, port: number): string {
    const socketOptions = typeof server.config.server.ws === 'object' ? server.config.server.ws : undefined
    if (
        server.config.server.ws === false ||
        server.config.base !== '/' ||
        socketOptions?.path !== hmrEndpointPath ||
        socketOptions?.protocol !== undefined ||
        socketOptions?.host !== undefined ||
        socketOptions?.port !== undefined ||
        socketOptions?.clientPort !== undefined ||
        socketOptions?.server !== undefined
    ) {
        throw new Error('Mini Program HMR requires Vite WebSocket on the development HTTP server.')
    }

    const protocol = server.config.server.https ? 'wss' : 'ws'
    const endpointUrl = new URL(`${protocol}://${resolveEndpointHost(server)}:${port}${hmrEndpointPath}`)
    endpointUrl.searchParams.set('token', server.config.webSocketToken)
    return endpointUrl.href
}

/** Replaces browser server URLs with the physical project directory consumed by the native development tool. */
function installDevToolsPrinter(server: ViteDevServer): void {
    /*
     * Vite exposes printing as a mutable server callback because URLs are unknown until startup. The native project uses its
     * socket only for HMR control while users open the physical output directory, so browser navigation URLs are unusable.
     * Replacing only this presentation callback leaves resolved URLs and server routing untouched and naturally dies with the
     * server instance; logging elsewhere would duplicate Vite's one readiness notification.
     */
    server.printUrls = () => {
        server.config.logger.info(
            `  ${colors.green('➜')}  ${colors.bold('Mini Program project')}: ${colors.cyan(relativeToViteConfig(server.config.build.outDir, server.config.configFile, server.config.root))}`
        )
    }
}

/**
 * The native project directory shown in the readiness banner, relative to the Vite config, so it can be pasted into the
 * selected development tool.
 */
function relativeToViteConfig(outDir: string, configFile: string | undefined, root: string): string {
    const configDirectory = configFile ? path.dirname(configFile) : root
    const relativePath = path.relative(configDirectory, outDir).replaceAll('\\', '/')
    if (!relativePath) return '.'
    return relativePath.startsWith('.') ? relativePath : `./${relativePath}`
}

/** Logs an error with the plugin prefix, distinguishing Error values from unknowns. */
function logMiniError(logger: ViteDevServer['config']['logger'], prefix: string, error: unknown): void {
    if (Error.isError(error)) {
        logger.error(`[vpt] ${prefix}`, { error })
    } else {
        logger.error(`[vpt] ${prefix} with unknown error: ${error}`)
    }
}

/** The bound address host, or loopback for wildcard binds; IPv6 literals are bracketed. */
function resolveEndpointHost(server: ViteDevServer): string {
    const address = server.httpServer?.address()
    if (!address || typeof address === 'string') {
        return '127.0.0.1'
    }
    if (address.address === '0.0.0.0' || address.address === '::') {
        // Wildcard binds accept loopback connections; 127.0.0.1 is the address DevTools can reach.
        return '127.0.0.1'
    }
    return address.address.includes(':') ? `[${address.address}]` : address.address
}

function getBundledDev(server: ViteDevServer): BundledDev {
    const bundledDev = server.environments.client.bundledDev as unknown as BundledDev | undefined
    if (!bundledDev) {
        throw new Error('Vite did not create the Mini Program bundled-development environment.')
    }
    return bundledDev
}
