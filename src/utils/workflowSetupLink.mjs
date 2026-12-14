/**
 * Setup errors that send the creator to Settings > Workflow Setup carry a
 * button that opens it (App.jsx listens for OPEN_SETTINGS_EVENT), so the
 * message is never a dead end.
 */
import { OPEN_SETTINGS_EVENT } from './directGeneration.mjs'

export const WORKFLOW_SETUP_SECTION = 'workflow-setup'

/** Does this error message tell the creator to use Workflow Setup? */
export function mentionsWorkflowSetup(message) {
  return /\bWorkflow Setup\b/.test(String(message || ''))
}

export function openWorkflowSetup(target = globalThis.window) {
  if (!target?.dispatchEvent || typeof CustomEvent !== 'function') return false
  target.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { section: WORKFLOW_SETUP_SECTION } }))
  return true
}
