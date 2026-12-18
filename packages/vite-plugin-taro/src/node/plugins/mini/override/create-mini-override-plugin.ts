import type { Plugin, ResolvedConfig } from 'vite'
import { isClientEnvironment } from '../../../utils/is-client-environment.ts'
import type { MiniContract, MiniJsonObject } from '../mini-contract.ts'
import { recursiveMerge } from '../skeleton/recursive-merge.ts'
import { createJsonAsset } from '../skeleton/skeleton-utils.ts'

/** Applies target-selected JSON overrides after the Mini Program skeleton has been emitted. */
export function createMiniOverridePlugin(contract: Pick<MiniContract, 'override'>): Plugin {
    return {
        name: 'vpt:mini-override',
        enforce: 'post',
        applyToEnvironment: isClientEnvironment,
        generateBundle: {
            order: 'post',
            handler(_, bundle) {
                for (const override of contract.override) {
                    const asset = bundle[override.name]
                    if (asset?.type === 'asset') {
                        applyMiniOverride(asset, override, this.environment.config)
                    }
                }
            }
        }
    }
}

export function applyMiniOverride(
    asset: { source: string | Uint8Array },
    override: MiniContract['override'][number],
    config: ResolvedConfig
) {
    if (override.apply(config)) {
        const source = typeof asset.source === 'string' ? asset.source : new TextDecoder().decode(asset.source)
        const json: MiniJsonObject = JSON.parse(source)
        asset.source = createJsonAsset(
            override.name,
            recursiveMerge({}, json, override.content),
            config.isProduction
        ).source
    }
}
