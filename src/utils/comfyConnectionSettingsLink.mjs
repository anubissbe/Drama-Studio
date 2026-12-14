// Comfy Cloud key messages ("Add a Comfy Cloud API key in Settings › ComfyUI
// Connection…", "Comfy Cloud rejected that API key. Check it in Settings ›
// ComfyUI Connection.") show up on Generate, where the header has no Settings
// entry. Wherever such a message is shown, an "Open ComfyUI Connection"
// button goes with it; these helpers decide when and which command it runs.

/** SettingsModal section that holds the Comfy Cloud key. */
export const COMFY_CONNECTION_SETTINGS_SECTION = 'connection'

/** App command (src/services/appCommands.js) that opens that section. */
export const COMFY_CONNECTION_SETTINGS_COMMAND = `settings.${COMFY_CONNECTION_SETTINGS_SECTION}`

/** Error codes from electron/comfyCloud.cjs that mean "fix the key". */
const KEY_ERROR_CODES = new Set(['CLOUD_NO_KEY', 'CLOUD_KEY_REJECTED'])

/**
 * Whether a message (or an error code) sends the creator to Settings ›
 * ComfyUI Connection. Accepts both "›" and ">" separators.
 */
export function pointsToComfyConnectionSettings(message = '', code = '') {
  if (code && KEY_ERROR_CODES.has(String(code))) return true
  const text = String(message || '')
  if (!text) return false
  return /settings\s*[›>]\s*comfyui connection/i.test(text)
}

/**
 * Open Settings › ComfyUI Connection through the app command registry, which
 * App.jsx serves on every workspace. Returns whether a command ran.
 */
export function openComfyConnectionSettings(runCommand) {
  if (typeof runCommand !== 'function') return false
  return runCommand(COMFY_CONNECTION_SETTINGS_COMMAND) === true
}
