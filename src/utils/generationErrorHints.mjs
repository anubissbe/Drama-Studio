// Troubleshooting hints under the Generate sidebar's "Generation message".
// Pure, so the wording rules can be unit-tested.

/**
 * A setup pre-check that stopped before anything was uploaded or queued
 * ("Cannot queue Lyric timing. Missing dependencies: ..." or the Music Video
 * "... Install it in Settings › Workflow Setup" notice).
 */
export function isSetupPrecheckError(errorText = '') {
  const lower = String(errorText || '').toLowerCase()
  return /^\s*cannot queue\b/.test(lower)
    || lower.includes('missing dependencies:')
    || lower.includes('install it in settings › workflow setup')
}

export function buildGenerationErrorTroubleshootingHints(errorText = '') {
  const text = String(errorText || '')
  const lower = text.toLowerCase()
  const hints = []

  if (isSetupPrecheckError(text)) {
    // Nothing ran in ComfyUI: point at setup, not at node-graph debugging.
    hints.push('Nothing was queued. Install what is missing in Settings › Workflow Setup, then try again.')
    return hints
  }

  const looksLikeQwenAsr = (
    lower.includes('unifiedasrtranscribenode')
    || lower.includes('qwen3asr')
    || lower.includes('tts-audio-suite')
    || lower.includes('caption transcription')
  )

  if (looksLikeQwenAsr) {
    hints.push('This reached the Caption Transcription (Qwen ASR) workflow and failed inside ComfyUI, not inside the Music Video planner.')
    hints.push('Open the bundled caption_qwen_asr_transcription.json workflow in ComfyUI and run it there to debug the local Python/node/model environment.')
  }

  if (lower.includes('check_model_inputs') && lower.includes('missing 1 required positional argument')) {
    hints.push('The check_model_inputs error points to a Qwen3-ASR / transformers compatibility problem in the ComfyUI Python environment.')
  }

  if (lower.includes('node') && lower.includes('not found')) {
    hints.push('If this happened after installing nodes, restart ComfyUI and re-check Workflow Setup so ComfyUI reloads the new node classes.')
  }

  return hints
}
