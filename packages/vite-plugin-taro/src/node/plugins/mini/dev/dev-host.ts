import path from 'node:path'
import colors from 'picocolors'
import type { RolldownOutput } from 'rolldown'
import type { BindingHmrUpdate } from 'rolldown/experimental'
import type { ViteDevServer, WebSocketClient } from 'vite'
import {
    type RuntimeControlMessage,
    type RuntimeReport,
    runtimeControlEvent,
    runtimeReportEvent
} from '../../../../runtime/mini/dev/hmr-protocol.ts'
import { cleanOutputFiles } from '../../../utils/clean-output-files.ts'
import { dev } from '../../../utils/vite-rolldown.ts'
import type { MiniStyleService } from '../styles/create-mini-style-service.ts'
import { appStyleName, globalStyleName } from '../styles/mini-style-names.ts'
import { FactoryDelivery } from './factory-delivery.ts'
import { createFactoryGraphPlugin, type FactoryGraph } from './factory-graph.ts'
import { createFactoryOutput, type FactoryProject, renderPackets } from './factory-output.ts'
import { hmrInfoFileName, renderDevelopmentAppStyle, renderHmrInfo, writeDevelopmentFile } from './hmr-files.ts'
import type { MiniHmrMode } from './hmr-mode.ts'
import { hmrEndpointPath } from './hmr-protocol.ts'
import { createHostActions } from './host-actions.ts'
import { createMiniDevOptionsPlugin, requireBundledDev, requireSingleOutput } from './mini-dev-options.ts'

declare module 'vite' {
    interface CustomEventMap {
        'vpt:mini-hmr:control': RuntimeControlMessage
        'vpt:mini-hmr:report': RuntimeReport
    }
}

export type MiniDevHost = Readonly<{ close: () => Promise<void> }>
type HostAction =
    | { kind: 'output'; output: RolldownOutput | Error; generation: number; graph: FactoryGraph | undefined }
    | { kind: 'publish'; update: BindingHmrUpdate; graph: FactoryGraph }
    | { kind: 'report'; report: RuntimeReport; client: WebSocketClient }
    | { kind: 'disconnect'; client: WebSocketClient }
    | { kind: 'listening' }

/** A single physical writer serializes compiler outputs, socket receipts and native file changes. */
export async function createMiniDevHost({
    server,
    project,
    styles,
    hmrMode
}: {
    server: ViteDevServer
    project: FactoryProject
    styles: Pick<MiniStyleService, 'finalizeUpdate' | 'getStyleBytes'>
    hmrMode: MiniHmrMode
}): Promise<MiniDevHost> {
    const { contract, pages } = project
    const bundledDev = requireBundledDev(server.environments.client.bundledDev)
    const outDir = path.resolve(server.config.root, server.config.build.outDir)
    const write = (name: string, source: string | Uint8Array) => writeDevelopmentFile(outDir, name, source)
    const patchMode = hmrMode.rebuildStrategy === 'never'
    const appStyle = appStyleName(contract.styles.ext)
    const globalStyle = globalStyleName(contract.styles.ext)
    const initial = Promise.withResolvers<void>()
    const factories = createFactoryGraphPlugin()
    // A complete baseline starts a new delivery session and ends any pending recovery.
    let delivery = new FactoryDelivery<WebSocketClient>()
    let rebuilding = false
    // Rolldown can publish assets outside its bundle. Only the first complete output needs a cleanup list.
    let startupAssets: string[] | undefined = []
    const actions = createHostActions<HostAction>(apply, (action, error) => {
        logMiniError(server.config.logger, `${contract.options.target} HMR ${action.kind} failed`, error)
        if (startupAssets) {
            initial.reject(error)
        } else if (action.kind === 'publish') {
            rebuild('factory publication failed')
        }
    })
    const options = await bundledDev.getRolldownOptions()
    const engine = await dev(
        {
            ...options,
            cwd: server.config.root,
            plugins: [
                // Exclude lazy proxies before the placer sees the bundle.
                patchMode && factories.plugin,
                options.plugins,
                createMiniDevOptionsPlugin({ server, hmrMode })
            ]
        },
        requireSingleOutput(options),
        {
            watch: { skipWrite: false, watcher: { useDebounce: true } },
            rebuildStrategy: hmrMode.rebuildStrategy,
            onOutput(output, info) {
                actions.next({
                    kind: 'output',
                    output,
                    generation: info?.hmrGeneration ?? 0,
                    graph: patchMode ? factories.graph : undefined
                })
            },
            onAdditionalAssets: async ({ output }) => {
                for (const file of output) {
                    if (file.type === 'asset') {
                        startupAssets?.push(file.fileName)
                        await write(file.fileName, file.source)
                    }
                }
            },
            onHmrUpdates: patchMode
                ? (result) => {
                      if (result instanceof Error) {
                          logMiniError(server.config.logger, `${contract.options.target} HMR update failed`, result)
                      } else if (result.update.type !== 'Noop') {
                          actions.next({ kind: 'publish', update: result.update, graph: factories.graph })
                      }
                  }
                : undefined
        }
    )
    // Vite owns engine shutdown. Its HTTP listener must observe durable startup files or the exact initial failure.
    bundledDev._devEngine = engine
    bundledDev.listen = async () => {
        await Promise.all([engine.run(), initial.promise])
        await actions.waitForIdle()
    }
    if (patchMode) {
        server.ws.on(runtimeReportEvent, (report, client) => {
            actions.next({ kind: 'report', report, client })
        })
        server.httpServer?.once('listening', () => actions.next({ kind: 'listening' }))
    }
    installDevToolsPrinter(server)
    return {
        async close() {
            await actions.complete()
            server.ws.send(runtimeControlEvent, { kind: 'close', reason: 'host closed' })
        }
    }

    function rebuild(reason: string) {
        if (rebuilding) {
            return
        }
        rebuilding = true
        server.config.logger.info(`[vpt] ${contract.options.target} full rebuild required: ${reason}`)
        engine.triggerFullBuild()
    }

    async function publishIdentity() {
        const { buildId } = delivery
        if (patchMode) {
            const port = boundPort(server)
            if (port === undefined) {
                return
            }
            server.ws.send(runtimeControlEvent, { kind: 'close', reason: 'build replaced' })
            if (hmrMode.initialFile) {
                await write(hmrMode.initialFile.fileName, hmrMode.initialFile.source)
            }
            await write(hmrInfoFileName, renderHmrInfo({ buildId, endpoint: createSocketEndpoint(server, port) }))
        }
        // DevTools treats the App stylesheet as the commit marker for a complete project.
        await write(appStyle, renderDevelopmentAppStyle(globalStyle, buildId))
    }

    async function buildFactories(generation: number, graph: FactoryGraph) {
        const packets = await graph.render(engine, generation)
        const finalized = await styles.finalizeUpdate(packets, write)
        const files = await createFactoryOutput(project, server.config, finalized, generation, styles.getStyleBytes)
        await Promise.all(files.map((file) => write(file.fileName!, file.source)))
        return files
    }

    async function publish(update: Extract<BindingHmrUpdate, { type: 'Changed' }>, graph: FactoryGraph) {
        await engine.ensureCurrentBuildFinish()
        const packets = await graph.render(engine, update.gen, update.staleIds)
        const finalized = await styles.finalizeUpdate(packets, write)
        const { client, batch } = delivery.append(update.changedIds, renderPackets(finalized))
        await hmrMode.publish?.(batch, { write, send: (event, payload) => client?.send(event, payload) })
    }

    async function apply(action: HostAction) {
        switch (action.kind) {
            case 'output': {
                rebuilding = false
                if (action.output instanceof Error) {
                    logMiniError(server.config.logger, `${contract.options.target} dev build failed`, action.output)
                    if (startupAssets) {
                        initial.reject(action.output)
                    }
                    return
                }
                delivery = new FactoryDelivery()
                await engine.ensureCurrentBuildFinish()
                const factoryFiles = action.graph ? await buildFactories(action.generation, action.graph) : []
                if (startupAssets) {
                    // Retain project settings, last-good styles and the host's commit marker until publication.
                    cleanOutputFiles(outDir, [
                        ...action.output.output.map((file) => file.fileName),
                        ...startupAssets,
                        ...factoryFiles.map((file) => file.fileName!),
                        contract.output.projectConfigFilename,
                        contract.output.projectPrivateConfigFilename,
                        appStyle,
                        globalStyle,
                        ...pages.map((page) => page.styleName),
                        ...(patchMode ? [hmrInfoFileName] : []),
                        ...(hmrMode.initialFile ? [hmrMode.initialFile.fileName] : [])
                    ])
                }
                await publishIdentity()
                startupAssets = undefined
                initial.resolve()
                return
            }
            case 'listening':
                return publishIdentity()
            case 'disconnect':
                return delivery.disconnect(action.client)
            case 'publish':
                if (action.update.type === 'FullReload') {
                    return rebuild(action.update.reason ?? 'Rolldown FullReload update')
                }
                if (!rebuilding && action.update.type === 'Changed') {
                    return publish(action.update, action.graph)
                }
                return
            case 'report': {
                const { client, report } = action
                if (report.buildId !== delivery.buildId || rebuilding) {
                    return
                }
                switch (report.kind) {
                    case 'rebuild':
                        return rebuild(report.reason)
                    case 'startup':
                        if (delivery.published) {
                            return rebuild('App started after published patches; replacing baseline')
                        }
                        if (delivery.connect(client)) {
                            client.socket.once('close', () => actions.next({ kind: 'disconnect', client }))
                        }
                        return
                    case 'applied':
                        return delivery.acknowledge(client, report.seq)
                }
            }
        }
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
