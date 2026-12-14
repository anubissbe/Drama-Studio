/**
 * Keyboard vs pointer input modality, kept on <html data-input-modality>.
 *
 * index.css removes the native button outline and draws the app's focus ring
 * only under html[data-input-modality="keyboard"], so this must be installed
 * once at startup (main.jsx), before anything renders: the first-launch
 * ComfyUI setup gate shows before App mounts and needs the ring too.
 */

/**
 * @param {{ win?: Window, doc?: Document }} [env]
 * @returns {() => void} cleanup
 */
export function installInputModalityTracking({ win = globalThis.window, doc = globalThis.document } = {}) {
  const root = doc?.documentElement
  if (!win?.addEventListener || !root?.dataset) return () => {}

  const setPointerModality = () => {
    root.dataset.inputModality = 'pointer'
  }
  const setKeyboardModality = (event) => {
    if (event?.key === 'Tab') root.dataset.inputModality = 'keyboard'
  }

  if (!root.dataset.inputModality) root.dataset.inputModality = 'pointer'
  win.addEventListener('pointerdown', setPointerModality, true)
  win.addEventListener('keydown', setKeyboardModality, true)
  return () => {
    win.removeEventListener('pointerdown', setPointerModality, true)
    win.removeEventListener('keydown', setKeyboardModality, true)
  }
}
