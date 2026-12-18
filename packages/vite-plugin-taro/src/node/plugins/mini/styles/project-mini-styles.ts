import { normalizeModuleId } from '../../../utils/modules.ts'
import type { createMiniResolver } from '../resolve/create-mini-resolver.ts'

type MiniResolver = ReturnType<typeof createMiniResolver>
type MiniEntries = {
    appEntry: MiniResolver['appEntry']
    pageEntries: MiniResolver['pages']
}

/** Projection needs captured CSS and candidates, not the retained compiler or its invalidation state. */
type StyleSource = Readonly<{
    css: string | undefined
    tailwind: Readonly<{ classSet: ReadonlySet<string> }> | undefined
}>

/** Read only current import edges while retaining the caller's graph context. */
type ModuleGraph = Readonly<{
    getModuleInfo: (id: string) => Readonly<{
        importedIds: readonly string[]
        dynamicallyImportedIds: readonly string[]
    }> | null
}>

/** A physical stylesheet that survived both graph reachability and App ownership filtering. */
type ProjectedStyle = Readonly<{
    css: string
    classSet: ReadonlySet<string> | undefined
}>

/**
 * Projects native CSS according to build.cssCodeSplit. Split output preserves each Page's dependency-first cascade;
 * combined output traverses App then configured Pages once, deduplicating shared CSS in the global stylesheet.
 * Page companions stay empty in combined output. Both policies share one union of surviving Tailwind candidates.
 *
 * Split work is O(sum(Vᵢ + Eᵢ + Bᵢ + Cᵢ)) across roots. Combined work is O(V + E + B + C + P), where P is the Page count.
 * All visited/style collections are transaction-local, so cycles terminate and graph removals need no retained cache.
 */
export function projectMiniStyles(
    entries: MiniEntries,
    styleByModuleId: ReadonlyMap<string, StyleSource>,
    context: ModuleGraph,
    cssCodeSplit: boolean
) {
    const appRoots = cssCodeSplit
        ? [entries.appEntry.capsuleId]
        : [entries.appEntry.capsuleId, ...entries.pageEntries.map((entry) => entry.capsuleId)]
    const app = collectStyles(appRoots, styleByModuleId, context)
    const appEntry = { ...entries.appEntry, ...summarizeStyles(app.styles) }
    const pageEntries = entries.pageEntries.map((entry) => {
        const page = collectStyles(cssCodeSplit ? [entry.capsuleId] : [], styleByModuleId, context, app)
        return { ...entry, ...summarizeStyles(page.styles) }
    })

    // This transaction-local union keeps shared JavaScript consistent with every App/Page stylesheet.
    const classSet = new Set(appEntry.classSet)
    for (const page of pageEntries) {
        for (const candidate of page.classSet) {
            classSet.add(candidate)
        }
    }

    return { appEntry, pageEntries, classSet }
}

/** Each Page can skip exact modules reached by the App. Query variants may have different dependencies. */
function collectStyles(
    roots: readonly string[],
    styleByModuleId: ReadonlyMap<string, StyleSource>,
    context: ModuleGraph,
    app?: { modules: ReadonlySet<string>; styles: ReadonlyMap<string, ProjectedStyle> }
) {
    // Each traversal tracks exact modules for cycles and physical styles for dependency-first cascade order.
    const modules = new Set<string>()
    const styles = new Map<string, ProjectedStyle>()
    // Only styles outside the App can contribute to a Page, even when more imports remain.
    const available = styleByModuleId.size - (app?.styles.size ?? 0)

    const visit = (moduleId: string): void => {
        if (styles.size === available || modules.has(moduleId) || app?.modules.has(moduleId)) {
            return
        }
        modules.add(moduleId)

        const moduleInfo = context.getModuleInfo(moduleId)
        if (!moduleInfo) {
            return
        }
        moduleInfo.importedIds.forEach(visit)
        moduleInfo.dynamicallyImportedIds.forEach(visit)

        const styleId = normalizeModuleId(moduleId)
        const style = styleByModuleId.get(styleId)
        if (style?.css === undefined || app?.styles.has(styleId) || styles.has(styleId)) {
            return
        }
        styles.set(styleId, { css: style.css, classSet: style.tailwind?.classSet })
    }

    roots.forEach(visit)
    return { modules, styles }
}

/** Joins an ordered physical-style selection with precisely its surviving Tailwind candidates. */
function summarizeStyles(styles: ReadonlyMap<string, ProjectedStyle>) {
    // These local accumulators materialize one stylesheet and its matching candidate union without sorting the cascade.
    const css: string[] = []
    const classSet = new Set<string>()
    for (const style of styles.values()) {
        css.push(style.css)
        style.classSet?.forEach((candidate) => {
            classSet.add(candidate)
        })
    }
    return { styles, css: css.join('\n'), classSet }
}
