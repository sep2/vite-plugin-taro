import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import type { Plugin } from 'vite'
import { cleanOutputFiles } from '../../../utils/clean-output-files.ts'
import { isClientEnvironment } from '../../../utils/is-client-environment.ts'
import type { MiniContract } from '../mini-contract.ts'
import { isMiniWatchBuild } from './is-mini-watch-build.ts'

/** Preserves watched directories and forces full reloads for Mini Program watch output without changing serve HMR. */
export function createMiniWatchPlugin(contract: {
    output: Pick<MiniContract['output'], 'projectConfigFilename' | 'projectPrivateConfigFilename'>
}): Plugin {
    return {
        name: 'vpt:mini-watch',
        enforce: 'post',
        // One-shot production, serve HMR and generate-only consumers keep their existing output policies.
        apply({ build }, { command }) {
            return isMiniWatchBuild({ build, command })
        },
        applyToEnvironment: isClientEnvironment,
        config() {
            // Vite already keeps the output root, but recursively removes its children. WeChat DevTools can keep stale
            // child buffers after unlinkDir/addDir: unlike individual unlink/change events, those events do not clear
            // its cached file contents. Preserve EVERY directory, not just dist/wx; unlink files once at startup.
            return { build: { emptyOutDir: false } }
        },
        configResolved({ root, environments }) {
            // Retain DevTools project identity and local preferences while removing obsolete output. Later builds overwrite
            // files in place; obsolete files generated during this session remain until restart.
            cleanOutputFiles(path.resolve(root, environments.client.build.outDir), [
                contract.output.projectConfigFilename,
                contract.output.projectPrivateConfigFilename
            ])
        },
        // Rolldown has written the bundle by this point. Later post hooks can still fail, so the marker signals
        // a DevTools reload rather than successful completion of every plugin's work.
        writeBundle: {
            order: 'post',
            handler({ dir }) {
                assert(dir, 'Vite watch builds require an output directory')
                const directory = path.join(dir, 'hmr')
                mkdirSync(directory, { recursive: true })
                // DevTools distinguishes contentChange from a plain mtime change. Fresh random bytes in an unreferenced
                // comment-only file trigger a reload even after a no-edit restart and leave App untouched.
                writeFileSync(path.join(directory, 'watch.js'), `// ${randomUUID()}\n`)
            }
        }
    }
}
