import path from 'node:path'
import type { Plugin } from 'vite'
import { createExactModuleIdFilter } from '../../../../../utils/modules.ts'
import { isMiniAppShell, isMiniPageShell, miniPageShellId } from '../../../module/module.ts'
import { hmrInfoFileName } from '../../hmr-files.ts'
import type { MiniHmrMode } from '../../hmr-mode.ts'
import type { SourceBatch } from '../../hmr-protocol.ts'

export const devtoolsPatchesFileName = 'hmr/patches.js'

/**
 * Collects behavior that depends on native development-tool project-file compilation.
 *
 * Runtime entry, Page transform, entry banners, and patch delivery stay in one descriptor because they implement one protocol:
 * DevTools observes a changed Page dependency, re-executes the Page shell, and that shell synchronously gives the current
 * native factory payload to the persistent App runtime. Mixing any one of these pieces with another mode would break that chain.
 */
export function createDevtoolsHmrMode(runtimeFile: string): MiniHmrMode {
    return {
        rebuildStrategy: 'never',
        runtimeFile,
        plugins: [createDevtoolsPagePlugin()],
        entryBanner(chunk) {
            if (isMiniAppShell(chunk.facadeModuleId)) {
                const infoPath = path.posix.relative(path.posix.dirname(chunk.fileName), hmrInfoFileName)
                return `__rolldown_runtime__.initialize(require('./${infoPath}'));\n`
            }
            if (isMiniPageShell(chunk.facadeModuleId)) {
                const patchesPath = path.posix.relative(path.posix.dirname(chunk.fileName), devtoolsPatchesFileName)
                return `__rolldown_runtime__.applyPatches(require('${patchesPath}'));\n`
            }
            return ''
        },
        // A literal dependency must be present when DevTools first compiles each Page.
        initialFile: { fileName: devtoolsPatchesFileName, source: 'module.exports = undefined;\n' },
        publish: (batch, output) => output.write(devtoolsPatchesFileName, renderDevtoolsPatches(batch))
    }
}

/** The Page supplies the runtime binding so retained factory closures share the active App. */
export function renderDevtoolsPatches({ buildId, patches }: SourceBatch): string {
    const factories = patches.map(
        ({ seq, changedIds, code }) =>
            `{seq: ${seq}, changedIds: ${JSON.stringify(changedIds)}, factory: (__rolldown_runtime__) => {\n"use strict";\n${code}\n}}`
    )
    return `module.exports = {buildId: ${JSON.stringify(buildId)}, patches: [${factories.join(',')}]};\n`
}

/** Transforms the shared Page shell, including its route-qualified entries. */
function createDevtoolsPagePlugin(): Plugin {
    return {
        name: 'vpt:mini-page-shell-hmr',
        apply: 'serve',
        transform: {
            order: 'post',
            filter: { id: createExactModuleIdFilter(miniPageShellId) },
            handler: injectPageShellHmr
        }
    }
}

/** Prepares ordinary Page configs at registration; Component Pages use native hot registration. */
export function injectPageShellHmr(code: string): { code: string; map: null } {
    const registration = 'registerPage(pageConfig)'
    if (!code.includes(registration)) {
        throw new Error('Mini Program Page shell must register pageConfig')
    }

    return {
        code: code.replace(
            registration,
            "registerPage('methods' in pageConfig ? pageConfig : __rolldown_runtime__.injectPageHmr(pageConfig))"
        ),
        map: null
    }
}
