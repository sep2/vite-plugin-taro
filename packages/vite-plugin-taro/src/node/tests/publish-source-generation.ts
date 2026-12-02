import assert from 'node:assert/strict'
import { open } from 'node:fs/promises'

/** Edits a watched fixture in place. One write publishes the source; spaces erase leftover UTF-8 bytes on shorter edits. */
export async function publishSourceGeneration(filePath: string, source: string): Promise<void> {
    await using file = await open(filePath, 'r+')
    if (source === '') {
        await file.truncate(0)
        return
    }
    const { size } = await file.stat()
    const bytes = Buffer.byteLength(source)
    const padding = Math.max(0, size - bytes)
    const { bytesWritten } = await file.write(source + ' '.repeat(padding))
    assert.equal(bytesWritten, bytes + padding)
}
