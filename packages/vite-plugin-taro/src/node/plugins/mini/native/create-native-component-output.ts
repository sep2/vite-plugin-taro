import { readFile } from 'node:fs/promises'
import path from 'node:path'
import type { Rolldown } from 'vite'
import type { PackageLocation } from '../placer/placement.ts'
import { getNativeComponentSources, type NativeComponentSource } from './native-component-assets.ts'

/** Creates opaque native files and their registrations from each surviving JSX interface module. */
export async function createNativeComponentOutput({
    bundle,
    getModuleInfo,
    getPackageLocation
}: {
    bundle: Rolldown.OutputBundle
    getModuleInfo: (moduleId: string) => { meta: Rolldown.CustomPluginOptions } | null
    getPackageLocation(chunk: Rolldown.OutputChunk): PackageLocation
}) {
    function* components() {
        for (const output of Object.values(bundle)) {
            if (output.type !== 'chunk') {
                continue
            }
            const location = getPackageLocation(output)
            for (const id of output.moduleIds) {
                for (const source of getNativeComponentSources(getModuleInfo(id)?.meta)) {
                    yield { source, location }
                }
            }
        }
    }
    return emitNativeComponents(components())
}

export async function emitNativeComponents(
    components: Iterable<{ source: NativeComponentSource; location: PackageLocation }>
) {
    // Files and registrations accumulate in the native interfaces' output order.
    const files: Rolldown.EmittedAsset[] = []

    const registrations: {
        name: string
        componentPath: string
        fields: readonly string[]
    }[] = []

    for (const { source, location } of components) {
        const packageRoot = location.kind === 'subpackage' ? location.root : undefined
        const name = path.posix.basename(source.folder)
        const componentFolder = path.posix.join('components', name)
        const outputFolder = packageRoot ? path.posix.join(packageRoot, componentFolder) : componentFolder

        registrations.push({
            name,
            componentPath: `/${path.posix.join(outputFolder, source.entry)}`,
            fields: source.fields
        })

        for (const asset of source.assets) {
            // Native folders are intentionally opaque to Rolldown, so no bundle asset contains these bytes to reuse.
            // Read each planned source once here to transfer it into the compiler-owned output bundle.
            files.push({
                type: 'asset',
                fileName: path.posix.join(outputFolder, asset.relativePath),
                source: await readFile(path.join(source.folder, asset.relativePath))
            })
        }
    }

    return { files, registrations }
}
