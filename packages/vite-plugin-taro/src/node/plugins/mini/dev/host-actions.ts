/** Rolldown callbacks do not await publication. Chain them with socket reports in admission order. */
export function createHostActions<Action>(
    apply: (action: Action) => void | Promise<void>,
    reportError: (action: Action, error: unknown) => void
) {
    // The tail is both the serialization point and the barrier for startup and shutdown.
    let tail = Promise.resolve()
    // Closing admission before draining keeps late socket events out of the next session.
    let closed = false
    return {
        next(action: Action) {
            if (!closed) {
                tail = tail.then(() => apply(action)).catch((error: unknown) => reportError(action, error))
            }
        },
        waitForIdle: () => tail,
        complete() {
            closed = true
            return tail
        }
    }
}
