/**
 * Ends a running guided tour when a dialog opens on top of it.
 *
 * driver.js dims the page and sets pointer-events:none on everything except
 * the highlighted element. A tour step that highlights a button which opens a
 * dialog (Welcome › New Project) would otherwise leave that dialog under the
 * overlay, where Create Project, Cancel and X cannot be clicked.
 */

export const BLOCKING_DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], .fixed.inset-0'
const TOUR_OWN_SELECTOR = '.driver-popover, .driver-overlay, #driver-popover-content, #driver-dummy-element'

const ELEMENT_NODE = 1

function isTourElement(element) {
  return typeof element?.closest === 'function' && Boolean(element.closest(TOUR_OWN_SELECTOR))
}

/** Whether an added DOM node is, or contains, a dialog that is not part of the tour itself. */
export function nodeOpensDialog(node) {
  if (!node || node.nodeType !== ELEMENT_NODE || isTourElement(node)) return false
  if (typeof node.matches === 'function' && node.matches(BLOCKING_DIALOG_SELECTOR)) return true
  if (typeof node.querySelectorAll !== 'function') return false
  return Array.from(node.querySelectorAll(BLOCKING_DIALOG_SELECTOR)).some((element) => !isTourElement(element))
}

/** Whether a MutationObserver batch added a dialog. */
export function mutationsOpenDialog(mutations) {
  for (const mutation of mutations || []) {
    for (const node of mutation?.addedNodes || []) {
      if (nodeOpensDialog(node)) return true
    }
  }
  return false
}

/**
 * Watch `root` for a dialog being added and call `onDialog` once.
 * @returns {() => void} stop watching
 */
export function watchForDialogs({ root = globalThis.document?.body, onDialog, MutationObserverImpl = globalThis.MutationObserver } = {}) {
  if (!root || typeof onDialog !== 'function' || typeof MutationObserverImpl !== 'function') return () => {}
  let stopped = false
  const observer = new MutationObserverImpl((mutations) => {
    if (stopped || !mutationsOpenDialog(mutations)) return
    stop()
    onDialog()
  })
  function stop() {
    if (stopped) return
    stopped = true
    observer.disconnect()
  }
  observer.observe(root, { childList: true, subtree: true })
  return stop
}
