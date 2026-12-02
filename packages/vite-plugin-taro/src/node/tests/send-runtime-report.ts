import assert from 'node:assert/strict'
import type { ViteDevServer } from 'vite'
import { type RuntimeReport, runtimeReportEvent } from '../../runtime/mini/dev/hmr-protocol.ts'

/** Wait for the host to receive this report before the fixture publishes its next source edit. */
export async function sendRuntimeReport(
    server: ViteDevServer,
    socket: WebSocket,
    report: RuntimeReport
): Promise<void> {
    const receipt = Promise.withResolvers<RuntimeReport>()
    const deadline = setTimeout(receipt.reject, 5_000, new Error(`Timed out waiting for ${report.kind} report`))
    server.ws.on(runtimeReportEvent, receipt.resolve)
    try {
        socket.send(JSON.stringify({ type: 'custom', event: runtimeReportEvent, data: report }))
        assert.deepEqual(await receipt.promise, report)
    } finally {
        clearTimeout(deadline)
        server.ws.off(runtimeReportEvent, receipt.resolve)
    }
}
