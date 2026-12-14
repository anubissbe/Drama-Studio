// Run an expensive commit once the user has stopped adjusting a control.
//
// A range input fires keyup for every arrow-key press. Committing there
// starts a rebuild per step (Stabilize re-runs both ffmpeg passes), and when
// the control is disabled while that rebuild runs the remaining key presses
// are lost. schedule() keeps only the latest commit and runs it after
// `delayMs` without another schedule(); flush() runs a pending commit now
// (blur, unmount, switching clips); cancel() drops it (a pointer release that
// commits directly).

export const SETTLED_COMMIT_DELAY_MS = 700

export function createSettledCommit({
  delayMs = SETTLED_COMMIT_DELAY_MS,
  setTimer = (callback, ms) => setTimeout(callback, ms),
  clearTimer = (handle) => clearTimeout(handle),
} = {}) {
  let pending = null
  let timer = null

  const stopTimer = () => {
    if (timer !== null) clearTimer(timer)
    timer = null
  }

  const flush = () => {
    stopTimer()
    const commit = pending
    pending = null
    if (commit) commit()
    return Boolean(commit)
  }

  return {
    schedule(commit) {
      if (typeof commit !== 'function') return
      pending = commit
      stopTimer()
      timer = setTimer(flush, delayMs)
    },
    flush,
    cancel() {
      stopTimer()
      pending = null
    },
    get pending() {
      return pending !== null
    },
  }
}
