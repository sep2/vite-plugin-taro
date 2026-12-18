import {
    interpreterServerEvent,
    type SourceBatch
} from '../../runtime/mini/dev/modes/interpreter/interpreter-protocol.ts'

/** Waits for the saved source, independently of any other messages from the watcher. */
export async function waitForInterpreterPatch(
    socket: Pick<WebSocket, 'addEventListener' | 'removeEventListener'>,
    marker: string
): Promise<SourceBatch> {
    const result = Promise.withResolvers<SourceBatch>()
    const deadline = setTimeout(result.reject, 5_000, new Error(`Timed out waiting for patch containing ${marker}`))
    const receive = (event: MessageEvent<string>) => {
        const message: { event: string; data: SourceBatch } = JSON.parse(event.data)
        if (
            message.event === interpreterServerEvent &&
            message.data.patches.some(({ code }) => code.includes(marker))
        ) {
            result.resolve(message.data)
        }
    }
    socket.addEventListener('message', receive)
    try {
        return await result.promise
    } finally {
        clearTimeout(deadline)
        socket.removeEventListener('message', receive)
    }
}
