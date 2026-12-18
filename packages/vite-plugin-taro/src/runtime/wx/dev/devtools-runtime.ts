import { createDevtoolsHmrRuntime } from '../../mini/dev/modes/devtools/devtools-runtime.ts'
import { connectWxSocket } from './connect-wx-socket.ts'
import { retainWxPages } from './retain-wx-pages.ts'

// Only a devtools session initializes the connection. Rebuild mode shares this entry and keeps the native engine.
const runtime = createDevtoolsHmrRuntime((endpoint) => {
    retainWxPages(globalThis)
    return connectWxSocket(endpoint)
})

// Rolldown reads this singleton as a free identifier, so install it on the language global. It survives Page shell
// re-evaluation and owns the retained module graph.
Reflect.set(globalThis, '__rolldown_runtime__', runtime)
