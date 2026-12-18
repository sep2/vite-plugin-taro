import type { Plugin, Rolldown } from 'vite'
import type { MiniHmrOptions, RuntimeContract } from '../mini-contract.ts'
import type { SourceBatch } from './hmr-protocol.ts'
import { createDevtoolsHmrMode } from './modes/devtools/devtools-hmr-mode.ts'
import { createInterpreterHmrMode } from './modes/interpreter/interpreter-hmr-mode.ts'
import { createRebuildHmrMode } from './modes/rebuild/rebuild-hmr-mode.ts'

/** Both transports use the host's existing file writer and Vite socket. */
type PatchOutput = {
    write(fileName: string, source: string): Promise<void>
    send(event: string, batch: SourceBatch): void
}

export type MiniHmrMode = Readonly<{
    rebuildStrategy: 'always' | 'never'
    runtimeFile: string
    plugins: readonly Plugin[]
    initialFile?: Readonly<{ fileName: string; source: string }>
    publish?: (batch: SourceBatch, output: PatchOutput) => void | Promise<void>
    entryBanner: (chunk: Readonly<Pick<Rolldown.RenderedChunk, 'facadeModuleId' | 'fileName'>>) => string
}>

/** Resolves exactly one implementation before the Mini Program development host is created. */
export function createMiniHmrMode(options: MiniHmrOptions, runtime: RuntimeContract): MiniHmrMode {
    const mode = options?.mode ?? 'devtools'
    switch (mode) {
        case 'devtools':
            return createDevtoolsHmrMode(runtime.devtoolsHmrRuntime)
        case 'interpreter':
            return createInterpreterHmrMode(runtime.interpreterHmrRuntime)
        case 'rebuild':
            return createRebuildHmrMode(runtime.devtoolsHmrRuntime)
    }
}
