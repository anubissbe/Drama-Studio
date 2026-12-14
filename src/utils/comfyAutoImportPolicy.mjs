// When the ComfyUI-tab auto-import bridge (src/services/comfyAutoImport.js)
// may talk to the local ComfyUI. Kept pure so node --test can cover it.

/**
 * Auto-import only makes sense when the user uses a local ComfyUI. In
 * cloud-only mode ("Continue without ComfyUI") nothing should poll it.
 */
export function shouldRunComfyAutoImport({ cloudOnly = false } = {}) {
  return !cloudOnly
}

/**
 * The history baseline is retried on the active-tab poll until it loads.
 * Only retry while the embedded ComfyUI tab is open: elsewhere a stopped
 * ComfyUI would log a failed /history fetch every poll. A tab switch to
 * ComfyUI starts the retries again, before the first unclaimed import.
 */
export function shouldRetryHistoryBaseline({ baselineInitialized = false, canObserve = false } = {}) {
  return !baselineInitialized && canObserve === true
}
