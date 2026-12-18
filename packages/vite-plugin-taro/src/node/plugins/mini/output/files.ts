import type { Rolldown } from 'vite'
import { normalizeModuleId } from '../../../utils/modules.ts'
import type { ResolvedPage } from '../../page/resolve-page.ts'
import type { MiniContract, MiniSubpackage } from '../mini-contract.ts'
import { createNativeComponentOutput } from '../native/create-native-component-output.ts'
import type { PackageLocation } from '../placer/placement.ts'
import { appStyleName, globalStyleName } from '../styles/mini-style-names.ts'

/** Builds use a static import. The development host publishes the App stylesheet with the build ID. */
export function createBuildAppStyle(ext: string): Rolldown.EmittedAsset {
    return {
        type: 'asset',
        fileName: appStyleName(ext),
        source: `@import "./${globalStyleName(ext)}";\n`
    }
}

/** Creates every compiler-owned Mini Program file derived from the final Rolldown bundle. */
export async function createOutputFiles({
    bundle,
    contract,
    pages,
    subpackages,
    isProduction,
    getModuleInfo,
    getPackageLocation
}: {
    bundle: Rolldown.OutputBundle
    contract: MiniContract
    pages: readonly ResolvedPage[]
    subpackages: readonly MiniSubpackage[]
    isProduction: boolean
    getModuleInfo: (moduleId: string) => { meta: Rolldown.CustomPluginOptions } | null
    getPackageLocation(chunk: Rolldown.OutputChunk): PackageLocation
}): Promise<Rolldown.EmittedFile[]> {
    const nativeOutput = await createNativeComponentOutput({ bundle, getModuleInfo, getPackageLocation })

    return [
        ...contract.output.generateProjectSkeleton(
            {
                pages,
                componentExports: renderedComponentExports(bundle, contract.taro.componentsReactPath),
                subpackages,
                nativeComponents: nativeOutput.registrations,
                isProduction: isProduction
            },
            contract
        ),
        ...nativeOutput.files
    ]
}

/** Chunk output includes only the Taro exports that survived tree shaking. */
function renderedComponentExports(bundle: Rolldown.OutputBundle, componentsPath: string): readonly string[] {
    const target = normalizeModuleId(componentsPath)
    for (const output of Object.values(bundle)) {
        if (output.type !== 'chunk') {
            continue
        }
        const modules = output.modules
        for (const id of Object.keys(modules)) {
            if (normalizeModuleId(id) === target) {
                return modules[id].renderedExports
            }
        }
    }
    return []
}
