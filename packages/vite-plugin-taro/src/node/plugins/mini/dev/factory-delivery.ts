import { randomUUID } from 'node:crypto'
import type { SourcePatch } from './hmr-protocol.ts'

/** Each publication includes every patch the running App has yet to acknowledge. */
export class FactoryDelivery<Client> {
    readonly buildId = randomUUID()
    // Only the active App can retire patches; its predecessor's socket may close later.
    private client: Client | undefined
    // Sequence numbers outlive pruning so a new App can detect an outdated disk baseline.
    private seq = 0
    // Keep the rendered source in publication order. The host serializes writes and receipts.
    private readonly pending: SourcePatch[] = []

    get published() {
        return this.seq > 0
    }

    connect(client: Client) {
        if (this.client === client) {
            return false
        }
        this.client = client
        return true
    }

    disconnect(client: Client) {
        if (this.client === client) {
            this.client = undefined
        }
    }

    append(changedIds: readonly string[], code: string) {
        this.pending.push({ seq: ++this.seq, changedIds, code })
        return { client: this.client, batch: { buildId: this.buildId, patches: this.pending } }
    }

    acknowledge(client: Client, seq: number) {
        const first = this.pending[0]
        if (this.client === client && first && seq >= first.seq && seq <= this.seq) {
            this.pending.splice(0, seq - first.seq + 1)
        }
    }
}
