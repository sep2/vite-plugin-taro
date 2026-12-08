import { writeFile } from 'node:fs/promises'

/** Saves the complete source and flushes it for native file watchers. */
export function saveWatchedSource(filePath: string, source: string): Promise<void> {
    return writeFile(filePath, source, { flush: true })
}
