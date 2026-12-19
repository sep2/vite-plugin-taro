import type { BindingHmrUpdate, DevOptions } from 'rolldown/experimental'
import { auditTime, buffer, filter, type SchedulerLike, Subject } from 'rxjs'

type HmrUpdatesResult = Parameters<NonNullable<DevOptions['onHmrUpdates']>>[0]
export type HmrBatch = Readonly<{ updates: BindingHmrUpdate[]; changedFiles: string[] }>

/**
 * Group Rolldown notices in fixed windows. Using auditTime only to close the buffer preserves
 * each scan's stale IDs and generation while bounding latency under continuous edits.
 *
 * Noop callbacks do not open a window. Failures report the last diagnostic without losing successful generations
 * on either side. Completion flushes the final window synchronously into the host's serialized writer.
 *
 * Complexity is O(updates + changed files) per emitted window, with one retained reference per callback until its closing edge.
 */
export function createHmrResultsStream(
    batchMilliseconds: number,
    scheduler: SchedulerLike,
    publish: (result: HmrBatch) => void,
    reportError: (error: Error) => void
): Subject<HmrUpdatesResult> {
    // A single mutable input feeds both the lossless buffer and its timed closing signal.
    const results = new Subject<HmrUpdatesResult>()

    const meaningfulResults = results.pipe(filter((result) => result instanceof Error || result.update.type !== 'Noop'))

    meaningfulResults
        .pipe(
            buffer(meaningfulResults.pipe(auditTime(batchMilliseconds, scheduler))),
            filter((window) => window.length > 0)
        )
        .subscribe((window) => {
            // A transient parse error neither produces a change nor invalidates adjacent successful scans.
            const lastFailure = window.findLast((result): result is Error => result instanceof Error)
            if (lastFailure) {
                reportError(lastFailure)
            }
            const successfulWindow = window.filter(
                (result): result is Exclude<HmrUpdatesResult, Error> => !(result instanceof Error)
            )
            if (successfulWindow.length > 0) {
                // Keep every generation in arrival order, including edits to different modules within the same window.
                publish({
                    updates: successfulWindow.map((result) => result.update),
                    changedFiles: successfulWindow.flatMap((result) => result.changedFiles)
                })
            }
        })

    return results
}
