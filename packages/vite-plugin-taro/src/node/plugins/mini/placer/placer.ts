import type { Plugin, Rolldown } from 'vite'
import type { MiniContract, MiniSubpackage } from '../mini-contract.ts'
import { classifyMiniModule, isMiniFrameworkVendorModule, isMiniPolyfillModule } from '../module/module.ts'
import { getNativeComponentAssetBytes } from '../native/native-component-assets.ts'
import type { MiniResolvedPage } from '../resolve/resolve-mini-page.ts'
import { getPageStyleBytes } from '../styles/page-style-bytes.ts'
import { createPlacement, type PackageLocation, type Placement } from './placement.ts'

export type { Placement } from './placement.ts'

// Both supported Mini Program hosts impose the same 2 MB main/subpackage ceiling. Reserving 100 KB for native-tool metadata
// keeps graph placement deterministic across targets; this belongs to the shared package planner, not to a platform adapter.
export const miniSubpackagePlanningBudget = 1_900_000

type PlacementState =
    | { phase: 'idle' }
    | { phase: 'awaiting-chunks' }
    | { phase: 'planned'; placement: Placement }
    | { phase: 'finalized'; placement: Placement; subpackages: readonly MiniSubpackage[] }

/** Placement services consumed by the later Mini Program rendering and output hooks. */
export type MiniPlacementPlugin = Plugin &
    Readonly<{
        getPackageLocation(chunk: Rolldown.RenderedChunk | Rolldown.OutputChunk): PackageLocation
        getPhysicalChunkId(chunk: Rolldown.RenderedChunk | string): string
        getSubpackages(): readonly MiniSubpackage[]
    }>

/**
 * Rolldown options owned by Mini Program placement. Every field enforces a distinct output invariant. The plugin returns this object
 * from its config hook, while direct Rolldown integration tests reuse the same value to exercise the identical lifecycle.
 */
export function createPlacementRolldownOptions() {
    return {
        /**
         * Rolldown owns shared chunk names and collision handling. LTHP adds physical package prefixes
         * to those names later without copying or replacing the chunks.
         */
        output: {
            /**
             * React and Taro form one stable framework boundary shared by the App and every Page capsule. Keeping their framework
             * dependencies together prevents application edits from invalidating framework chunk identity and makes later
             * development generations eligible to reuse the unchanged vendor. Application code and other dependencies
             * use Rolldown's automatic chunking without source-path groups or a blanket external vendor group.
             */
            codeSplitting: {
                groups: [
                    {
                        name: 'polyfills',
                        test: isMiniPolyfillModule,
                        // Keep pre-bootstrap infrastructure out of the recursive vendor group without pulling Taro into this file.
                        priority: 200,
                        includeDependenciesRecursively: false
                    },
                    {
                        name: 'vendor',
                        test: isMiniFrameworkVendorModule,
                        priority: 100,
                        includeDependenciesRecursively: true
                    }
                ]
            },
            /** Native shells retain their public routes; capsules live beside them and shared runtime entries live in common/. */
            entryFileNames(chunk: Rolldown.PreRenderedChunk): string {
                switch (classifyMiniModule(chunk)) {
                    case 'native':
                        return '[name]'
                    case 'entry-capsule':
                        return '[name].js'
                    default:
                        return 'common/[name].js'
                }
            },
            /**
             * Leaves chunk identity and collision handling entirely to Rolldown. This package-neutral physical pattern deliberately
             * contains no LTHP owner; generateBundle adds only the selected package root to the existing Rolldown filename.
             */
            chunkFileNames: 'common/[name].js'
        },
        /**
         * Keeps every native entry's required exports while allowing Rolldown to add cross-chunk bindings created by natural code
         * splitting. `strict` can reject those extensions; `exports-only` can merge away native boundaries; `allow-extension`
         * preserves the shell/capsule contract without forcing source-module placement groups.
         */
        preserveEntrySignatures: 'allow-extension' as const
    }
}

/**
 * Creates the Mini Program placement lifecycle owner:
 *
 * 1. Its config hook installs package-neutral Rolldown names and entry-signature semantics.
 * 2. `renderStart` atomically starts a generation in `awaiting-chunks`; no stale placement remains reachable.
 * 3. Its first pre-order `renderChunk` creates one immutable LTHP placement from the complete tree-shaken graph.
 * 4. `vpt:mini` asks this plugin only for package ownership and physical relocation.
 * 5. Its pre-order `generateBundle` assigns each OutputChunk its package-qualified filename and publishes app.json declarations.
 *
 * The discriminated state is the only generation-local mutation: `idle → awaiting-chunks → planned → finalized`. Each hook
 * performs one whole-state transition, so stale graph state, duplicate planning, and partially reset generations are
 * unrepresentable.
 */
export function createMiniPlacementPlugin(
    automaticSubpackages: MiniContract['automaticSubpackages'],
    pageEntries: readonly MiniResolvedPage[]
): MiniPlacementPlugin {
    // This one mutable cell is the output-generation state machine described above; hooks replace it atomically by phase.
    let state: PlacementState = { phase: 'idle' }

    function requirePlacement(): Placement {
        if (state.phase === 'idle' || state.phase === 'awaiting-chunks') {
            throw new Error('Mini Program placement is unavailable before Rolldown exposes the final chunk graph')
        }
        return state.placement
    }

    return {
        name: 'vpt:mini-placer',

        config() {
            return {
                build: {
                    rolldownOptions: createPlacementRolldownOptions()
                }
            }
        },

        renderStart() {
            state = { phase: 'awaiting-chunks' }
        },

        renderChunk: {
            order: 'pre',
            handler(_code, _chunk, _outputOptions, meta) {
                if (state.phase === 'planned') {
                    return
                }
                if (state.phase !== 'awaiting-chunks') {
                    throw new Error(`Mini Program placement received final chunks during the ${state.phase} phase`)
                }
                state = {
                    phase: 'planned',
                    placement: createPlacement({
                        automaticSubpackages,
                        pageEntries,
                        chunks: meta.chunks,
                        planningBudgetBytes: miniSubpackagePlanningBudget,
                        warn: (message) => this.warn(message),
                        getAdditionalModuleBytes: (id) => {
                            const meta = this.getModuleInfo(id)?.meta
                            return getNativeComponentAssetBytes(meta) + getPageStyleBytes(meta)
                        }
                    })
                }
            }
        },

        generateBundle: {
            order: 'pre',
            handler(_outputOptions, bundle) {
                if (state.phase !== 'planned') {
                    throw new Error('Mini Program subpackages require a planned chunk graph')
                }
                const { placement } = state
                state = {
                    phase: 'finalized',
                    placement: placement,
                    subpackages: placement.finalize(bundle)
                }
            }
        },

        getPackageLocation(chunk: Rolldown.RenderedChunk | Rolldown.OutputChunk): PackageLocation {
            return requirePlacement().getPackageLocation(chunk)
        },

        getPhysicalChunkId(chunk: Rolldown.RenderedChunk | string): string {
            return requirePlacement().getPhysicalChunkId(chunk)
        },

        getSubpackages(): readonly MiniSubpackage[] {
            if (state.phase !== 'finalized') {
                throw new Error('Mini Program subpackages are unavailable before output finalization')
            }
            return state.subpackages
        }
    }
}
