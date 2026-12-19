import type { HmrInfo } from '../../runtime/mini/dev/hmr-protocol.ts'
import { MiniHmrRuntime } from '../../runtime/mini/dev/mini-hmr-runtime.ts'

/** Attach a real App before any Page capsule executes, using the already-open Vite connection. */
export function connectPageRuntime(socket: WebSocket, info: HmrInfo) {
    const runtime = new MiniHmrRuntime(() => ({
        onOpen: (listener) => listener(),
        onMessage: (listener) => socket.addEventListener('message', listener),
        onClose() {},
        onError() {},
        send: ({ data }) => socket.send(data),
        close: () => socket.close()
    }))
    runtime.initialize(info)
    return runtime
}
