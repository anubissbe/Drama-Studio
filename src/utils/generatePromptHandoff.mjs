/**
 * A prompt sent to the Generate tab from elsewhere (Motion Studio's "Make it
 * in Generate" on a missing storyboard shot). App.jsx hears
 * 'comfystudio-open-generate-tab' and switches tabs; Generate is mounted on
 * first visit only, so the prompt waits here until GenerateWorkspace takes
 * it, on mount or on GENERATE_PROMPT_EVENT when it is already mounted.
 */

export const GENERATE_PROMPT_EVENT = 'drama-studio-generate-prompt'
const MAX_PROMPT_CHARS = 4000

let pending = null

/** The prompt carried by an open-generate event, cleaned; '' when there is none. */
export function generatePromptFromDetail(detail) {
  const prompt = typeof detail?.prompt === 'string' ? detail.prompt.trim() : ''
  return prompt.slice(0, MAX_PROMPT_CHARS)
}

/** Keep the event's prompt for Generate and tell an open Generate tab. Returns true when there was one. */
export function offerGeneratePrompt(detail, target = globalThis) {
  const prompt = generatePromptFromDetail(detail)
  if (!prompt) return false
  pending = { prompt, source: String(detail?.source || '') }
  if (typeof target?.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
    target.dispatchEvent(new CustomEvent(GENERATE_PROMPT_EVENT, { detail: { ...pending } }))
  }
  return true
}

/** Take the waiting prompt (once), or null. */
export function takeGeneratePrompt() {
  const value = pending
  pending = null
  return value
}
