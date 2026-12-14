// Music Video setup checks: which workflow a step needs, and the message shown
// next to the button when it is not installed. The message names Workflow
// Setup, so the notice carries an "Open Workflow Setup" button
// (utils/workflowSetupLink.mjs).

/** Prepare Timing runs Qwen ASR through ComfyUI (services/captionComfyTranscription.js). */
export const LYRIC_TIMING_WORKFLOW_ID = 'caption-qwen-asr'

/**
 * @param {string} stepLabel  what the creator pressed, e.g. 'Lyric timing'
 * @param {string} summary    from summarizeBlockingDependency, e.g.
 *                            'Caption Transcription (Qwen ASR) (3 nodes)'
 */
export function buildMissingSetupMessage(stepLabel, summary) {
  const step = String(stepLabel || 'This step').trim()
  const needs = String(summary || '').trim() || 'a workflow that is not installed'
  return `${step} needs ${needs}. Install it in Settings › Workflow Setup, then try again.`
}

/** A notice for one Music Video step ('timing' | 'vocals'), or null. */
export function musicVideoNoticeFor(notice, scope) {
  if (!notice || notice.scope !== scope) return null
  const message = String(notice.message || '').trim()
  return message ? message : null
}
