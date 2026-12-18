/* c8 ignore start -- Type-only module; validated by tsc. */
import type { ResolvedConfig, Rolldown } from 'vite'
import type { VptJsonObject, VptOptions } from '../../../options.ts'
import type { ResolvedPage } from '../page/resolve-page.ts'

/** Taro compiler bindings selected by one Mini Program target. */
export type TaroContract = {
    /** Renderer host selected by the target and presentation option. */
    hostPath: string
    env: string
    componentsReactPath: string
    targetRuntimePath: string
}

/** Development runtimes selected once by the target. */
export type RuntimeContract = {
    devtoolsHmrRuntime: string
    interpreterHmrRuntime: string
}

/** Native stylesheet extension selected by the target, including the leading dot. */
export type StyleContract = Readonly<{
    ext: string
}>

/** Native component registration discovered from the final Mini Program graph. */
export type MiniNativeComponentRegistration = Readonly<{
    name: string
    componentPath: string
    fields: readonly string[]
}>

/** Native subpackage and its package-relative page routes. Code-only packages have an empty page list. */
export type MiniSubpackage = Readonly<{
    root: string
    pages: readonly string[]
}>

/** Complete final-graph input supplied to one target's project-skeleton generator. */
export type MiniProjectSkeletonInput = Readonly<{
    pages: readonly ResolvedPage[]
    /** Taro host exports in the application graph used by this output. */
    componentExports: readonly string[]
    subpackages: readonly MiniSubpackage[]
    nativeComponents: readonly MiniNativeComponentRegistration[]
    isProduction: boolean
}>

/** Target-owned native project filenames and project-skeleton generator. */
export type OutputContract = {
    projectConfigFilename: string
    projectPrivateConfigFilename: string
    generateProjectSkeleton(input: MiniProjectSkeletonInput, contract: MiniContract): Rolldown.EmittedAsset[]
}

/** Conditional JSON fields merged into one emitted asset. */
export type OverrideContract = Readonly<{
    apply: (config: ResolvedConfig) => boolean
    /** Output-relative asset filename. */
    name: string
    content: VptJsonObject
}>

/** Fixed platform contract constructed before the shared Mini Program plugins. */
export type MiniContract = Readonly<{
    options: Readonly<VptOptions>
    /** Whether native Page initialization supports the caller's prerender request. */
    supportsPagePrerender: boolean
    /** Eligible destinations for lazy chunks: all subpackages, only code-only common packages, or main. */
    automaticSubpackages: 'any' | 'common' | 'off'
    /** Build-time expressions supplied by the target, overriding shared defaults. */
    define: Record<string, string>
    taro: TaroContract
    runtime: RuntimeContract
    styles: StyleContract
    output: OutputContract
    /** Applied in declaration order after project-skeleton emission. */
    override: readonly OverrideContract[]
}>

/** Application JSON represented by the current Mini Program contract. */
export type MiniJsonObject = VptJsonObject

/** HMR configuration represented by the current Mini Program contract. */
export type MiniHmrOptions = MiniContract['options']['hmr']
/* c8 ignore stop */
