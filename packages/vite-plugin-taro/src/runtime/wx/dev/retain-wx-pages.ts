type WxPage = {
    readonly $taroPath?: string
    readonly groupUpdates?: unknown
}

type WxAppServiceEngine = {
    getPageByWebviewId(webviewId: number): WxPage | null
    hotUpdatePage?(route: string, webviewId: number): void
}

type WxDevtoolsGlobal = {
    readonly __global?: {
        readonly WAServiceGlobal?: {
            __appServiceEngine__: WxAppServiceEngine
        }
    }
}

/** Keep the native receiver that owns the mounted React tree when DevTools reloads its Page script. */
export function retainWxPages(host: typeof globalThis & WxDevtoolsGlobal): void {
    const service = host.__global?.WAServiceGlobal
    const engine = service?.__appServiceEngine__
    if (!service || !engine?.hotUpdatePage) {
        return
    }

    // DevTools executes the Page shell (including patches.js) before requesting a separate glass-easel root swap.
    // The swap disconnects input events from the displayed tree. Shadow only that operation on the read-only SDK
    // namespace, for this App's devtools session. The webview ID distinguishes stacked instances of the same route.
    const update = engine.hotUpdatePage.bind(engine)
    const hotUpdatePage = (route: string, webviewId: number): void => {
        const page = engine.getPageByWebviewId(webviewId)
        if (typeof page?.groupUpdates === 'function' && page.$taroPath?.startsWith(`${route}?$vptPage=`)) {
            return
        }

        update(route, webviewId)
    }

    service.__appServiceEngine__ = Object.create(engine, { hotUpdatePage: { value: hotUpdatePage } })
}
