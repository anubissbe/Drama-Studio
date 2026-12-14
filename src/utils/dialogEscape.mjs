/**
 * Close a modal on Escape. Listens in the bubble phase on `target` (window),
 * so a dialog opened on top of it (Prompt Library, Import pack) that handles
 * Escape in the capture phase and stops propagation closes first and alone.
 * Keys another handler already consumed (defaultPrevented) are left alone.
 * Returns a function that removes the listener.
 */
export function attachEscapeToClose(target, onClose) {
  if (!target?.addEventListener || typeof onClose !== 'function') return () => {}
  const onKey = (event) => {
    if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
    event.preventDefault()
    onClose()
  }
  target.addEventListener('keydown', onKey)
  return () => target.removeEventListener('keydown', onKey)
}
