import { writeFile } from 'node:fs/promises'

/** Saves the complete source in place and flushes it for native file watchers. */
export function publishSourceGeneration(filePath: string, source: string): Promise<void> {
    return writeFile(filePath, source, { flush: true })
}
