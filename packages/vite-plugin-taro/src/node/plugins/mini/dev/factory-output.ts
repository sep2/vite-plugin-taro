import path from 'node:path'
import { parse } from 'es-module-lexer/minimal/js'
import { normalizePath, type ResolvedConfig, type Rolldown } from 'vite'
import { resolveAppComponentPath, resolvePageComponentPath } from '../../../utils/modules.ts'
import { RolldownMagicString } from '../../../utils/vite-rolldown.ts'
import type { MiniContract, MiniSubpackage } from '../mini-contract.ts'
import { emitNativeComponents } from '../native/create-native-component-output.ts'
import { getNativeComponentAssetBytes, getNativeComponentSources } from '../native/native-component-assets.ts'
import { applyMiniOverride } from '../override/create-mini-override-plugin.ts'
import { type PlacementNode, planPackages } from '../placer/placement.ts'
import { miniSubpackagePlanningBudget } from '../placer/placer.ts'
import type { MiniResolvedPage } from '../resolve/resolve-mini-page.ts'
import type { FactoryPacket } from './factory-graph.ts'

export type FactoryProject = Readonly<{
    contract: MiniContract
    pages: readonly MiniResolvedPage[]
    getModuleInfo: (id: string) => Pick<Rolldown.ModuleInfo, 'meta' | 'exports'> | null
}>

/** Each Rolldown response declares its own lexical payload binding. */
export function renderPackets(packets: readonly FactoryPacket[]) {
    return packets.map(({ code }) => `{\n${code.includes('import.meta') ? renderPacket(code) : code}\n}`).join('\n')
}

// The compiler frames each registration with a region and emits them in graph row order.
// Preserve the prelude (including catch-up), and move whole registrations for package placement.
function readPacket(code: string) {
    const [header, ...regions] = code.split(/\n\/\/#region [^\n]*\n(?=__rolldown_payload__\.registerFactory\()/)
    const factories = regions.map((region) => {
        const source = region.slice(0, region.lastIndexOf('\n//#endregion')).trimEnd()
        return source.includes('import.meta') ? renderMetadata(source) : source
    })
    return { header, factories }
}

function renderPacket(code: string) {
    const { header, factories } = readPacket(code)
    return [header, ...factories].join('\n')
}

/** Only lex factories containing the token. Quoted text, regexes and template raw text stay intact. */
function renderMetadata(source: string) {
    const [imports] = parse(source)
    const references = imports.filter((specifier) => specifier.t === 3)
    if (!references.length) {
        return source
    }
    const editor = new RolldownMagicString(source)
    // Choose an unshadowed local even if application code uses this spelling.
    let name = '__vpt_meta__'
    while (source.includes(name)) {
        name += '_'
    }
    // The first line opens the factory; initModule passes its stable ID as the first parameter.
    editor.appendLeft(source.indexOf('\n') + 1, `const ${name}={url:__rolldown_module_id__};\n`)
    for (const { s, e } of references) {
        editor.overwrite(s, e, name)
    }
    return editor.toString()
}

function splitPackets(packets: readonly FactoryPacket[]) {
    // The archive creates one payload scope for all the graphs in this build.
    const registrations = new Map<string, string>()
    const graphs = packets.map(({ code, rows }) => {
        const { header, factories } = readPacket(code)
        if (factories.length !== rows.length) {
            throw new Error('Rolldown factory count differs from graph row count')
        }
        rows.forEach((row, i) => {
            registrations.set(row.id, factories[i])
        })
        return header.slice(header.indexOf('\n') + 1)
    })
    return { registrations, graphs }
}

function archive(code: string) {
    return `"use strict";module.exports=function(__rolldown_runtime__){\n${code}\n};\n`
}

export async function createFactoryOutput(
    project: FactoryProject,
    config: ResolvedConfig,
    packets: readonly FactoryPacket[],
    generation: number,
    getStyleBytes: (fileName: string) => number
) {
    const { contract, pages, getModuleInfo } = project
    const { automaticSubpackages } = contract
    const absolute = (id: string) => normalizePath(path.resolve(config.root, id))
    const named = new Map<string, MiniResolvedPage[]>()
    for (const page of pages) {
        const root = page.option.subpackage
        if (root) {
            const group = named.get(root) ?? []
            group.push(page)
            named.set(root, group)
        }
    }
    // Only named packages and dynamic imports can place application factories outside the main package.
    const split =
        named.size > 0 ||
        (automaticSubpackages !== 'off' && packets.some(({ rows }) => rows.some((row) => row.dynamicImports.length)))
    const parts = split ? planFactoryPackages() : undefined

    function planFactoryPackages() {
        const { registrations, graphs } = splitPackets(packets)
        const projectRoot = config.root
        const moduleId = (file: string) => normalizePath(path.relative(projectRoot, file))
        const app = moduleId(resolveAppComponentPath({ projectRoot, appPath: contract.options.app }))
        // The compiler's initial graph contains discovery proxies. Project their actual closures onto the native entries.
        type FactoryNode = PlacementNode & ({ styleName: string } | { id: string })
        const nodes = new Map<string, FactoryNode>()
        for (const page of pages) {
            nodes.set(page.shellName, {
                isEntry: true,
                imports: [moduleId(resolvePageComponentPath({ projectRoot, pagePath: page.option.path }))],
                dynamicImports: [],
                styleName: page.styleName
            })
        }
        for (const row of packets.values().flatMap((packet) => packet.rows)) {
            nodes.set(row.id, { ...row, isEntry: row.id === app })
        }
        const owners = planPackages(
            nodes,
            automaticSubpackages,
            named,
            miniSubpackagePlanningBudget,
            (node) =>
                'styleName' in node
                    ? getStyleBytes(node.styleName)
                    : Buffer.byteLength(registrations.get(node.id)!) +
                      getNativeComponentAssetBytes(getModuleInfo(absolute(node.id))?.meta),
            config.logger.warn.bind(config.logger)
        )
        return { owners, graphs, registrations }
    }

    function* components() {
        for (const { rows } of packets) {
            for (const { id } of rows) {
                for (const source of getNativeComponentSources(getModuleInfo(absolute(id))?.meta)) {
                    const location = parts ? parts.owners.get(id)! : ({ kind: 'main' } as const)
                    yield { source, location }
                }
            }
        }
    }
    const native = await emitNativeComponents(components())
    const files: Rolldown.EmittedAsset[] = []
    const subpackages: MiniSubpackage[] = Array.from(named, ([root, entries]) => ({
        root,
        pages: entries.map((page) => page.option.path)
    }))
    const base = [`__rolldown_runtime__.setOutputGeneration(${generation});`]
    if (parts) {
        // Graph rows are available at boot even for an unmounted package. Its functions stay in the owning package.
        const begin = `const __rolldown_payload__=__rolldown_runtime__.beginPayload(${generation});`
        base.push(begin, ...parts.graphs)
        const groups = new Map<string, string[]>([...named.keys()].map((root) => [root, []]))
        for (const [id, source] of parts.registrations) {
            const owner = parts.owners.get(id)!
            if (owner.kind === 'main') {
                base.push(source)
                continue
            }
            const group = groups.get(owner.root) ?? []
            group.push(id)
            groups.set(owner.root, group)
        }
        for (const [root, ids] of groups) {
            if (!named.has(root)) {
                subpackages.push({ root, pages: [] })
            }
            const fileName = `${root}/common/vpt-factories.js`
            const code = [begin, ...ids.map((id) => parts.registrations.get(id)!)].join('\n')
            files.push({ type: 'asset', fileName, source: archive(code) })
            if (automaticSubpackages !== 'off' && !(automaticSubpackages === 'common' && named.has(root))) {
                base.push(
                    `__rolldown_runtime__.registerPackage(${JSON.stringify(ids)},()=>require.async(${JSON.stringify(`../${fileName}`)}));`
                )
            }
        }
    } else {
        base.push(renderPackets(packets))
    }
    files.push({ type: 'asset', fileName: 'hmr/base.js', source: archive(base.join('\n')) })
    // Application imports enter the module graph when Rolldown renders the initial factories.
    const componentExports = getModuleInfo(normalizePath(contract.taro.componentsReactPath))?.exports ?? []
    const skeleton = contract.output.generateProjectSkeleton(
        {
            pages,
            componentExports,
            subpackages,
            nativeComponents: native.registrations,
            isProduction: config.isProduction
        },
        contract
    )
    for (const override of contract.override) {
        const asset = skeleton.find((file) => file.fileName === override.name)
        if (asset) {
            applyMiniOverride(asset, override, config)
        }
    }
    return [...files, ...skeleton, ...native.files]
}
