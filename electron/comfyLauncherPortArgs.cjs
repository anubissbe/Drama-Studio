// Pure helpers for the `--port` flag inside the ComfyUI launcher's extra args.
// Used by the connection diagnosis (electron/main.js) to spot a launcher that
// starts ComfyUI on a different port than Drama Studio connects to, and by
// repair_comfyui_connection (electron/mcpServer.js) to rewrite that flag.

const PORT_ARG_PATTERN = /(^|\s)--port(=|\s+)(\d{1,5})(?=\s|$)/g

function toLocalPort(value) {
  const parsed = Number(value)
  if (!Number.isInteger(parsed)) return null
  if (parsed < 1 || parsed > 65535) return null
  return parsed
}

/** The first `--port N` / `--port=N` in the extra args, or null. */
function getLauncherScriptPortHint(extraArgs = '') {
  const text = String(extraArgs || '')
  const match = new RegExp(PORT_ARG_PATTERN.source).exec(text)
  return match ? toLocalPort(match[3]) : null
}

/**
 * Rewrite every `--port` value in the extra args to `port`, keeping the
 * `--port=N` or `--port N` spelling and every other argument as it was.
 * When there is no `--port` flag, one is appended.
 */
function rewriteLauncherPortArg(extraArgs = '', port) {
  const nextPort = toLocalPort(port)
  if (!nextPort) throw new Error('Invalid ComfyUI port. Use a number from 1 to 65535.')
  const text = String(extraArgs || '')
  if (getLauncherScriptPortHint(text) === null) {
    const trimmed = text.replace(/\s+$/, '')
    return trimmed ? `${trimmed} --port ${nextPort}` : `--port ${nextPort}`
  }
  return text.replace(PORT_ARG_PATTERN, (_match, lead, sep) => `${lead}--port${sep}${nextPort}`)
}

module.exports = {
  getLauncherScriptPortHint,
  rewriteLauncherPortArg,
}
