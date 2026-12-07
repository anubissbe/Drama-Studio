// Root alignment for workflow installs.
//
// An install can finish without downloading anything: the file was already in
// the ComfyUI folder Drama Studio was pointed at. That folder is not always the
// folder the ComfyUI you are connected to reads its models from (a separate
// clone, Comfy Desktop's shared models folder, a moved installation), and then
// the workflow keeps reporting the same file as missing while every install
// silently "succeeds". These helpers decide when to install into the ComfyUI
// that is actually running instead, and what to say when that is not possible.

/** Compare two folder paths the way the file system does. */
export function sameFolder(a, b) {
  const normalize = (value) => {
    let text = String(value || '').trim().replace(/[\\/]+$/, '')
    if (!text) return ''
    const windowsLike = /^[A-Za-z]:/.test(text) || text.includes('\\')
    if (windowsLike) {
      text = text.replace(/\//g, '\\')
      if (/^[A-Za-z]:/.test(text)) return text.toLowerCase()
    }
    return text
  }
  const left = normalize(a)
  return Boolean(left) && left === normalize(b)
}

/** The folder part of a file path, with either separator. */
export function folderOfPath(filePath) {
  const text = String(filePath || '').trim()
  const cut = Math.max(text.lastIndexOf('/'), text.lastIndexOf('\\'))
  return cut > 0 ? text.slice(0, cut) : ''
}

/**
 * The folder to install into next, from the ComfyUI installs detection found.
 * `preferredSource` first (the server Drama Studio is connected to), then any
 * other confirmed installation, never the folder that just failed to help.
 */
export function pickAlignmentRoot(installs, currentRoot) {
  const candidates = (Array.isArray(installs) ? installs : [])
    .filter((entry) => entry && typeof entry.root === 'string' && entry.root.trim())
  // A drive-scan hit stays out: the setup gate asks before that is trusted.
  const order = ['running', 'comfy-desktop', 'comfy-desktop-legacy']
  for (const source of order) {
    const match = candidates.find((entry) => entry.source === source && !sameFolder(entry.root, currentRoot))
    if (match) return { root: match.root.trim(), source }
  }
  return null
}

/**
 * Why an install that skipped every download did not fix the workflow. Shown
 * next to the button the user pressed, because the install log line is easy to
 * miss and looks like a success.
 */
export function skippedInstallMessage({ skippedModels = [], currentRoot = '', alternativeRoot = '' } = {}) {
  const files = (Array.isArray(skippedModels) ? skippedModels : [])
    .map((entry) => (entry && typeof entry.filename === 'string' ? entry.filename.trim() : ''))
    .filter(Boolean)
  if (files.length === 0) return ''
  const names = files.length === 1 ? files[0] : `${files.length} files`
  if (alternativeRoot) {
    return `${names} is already in ${currentRoot || 'the ComfyUI folder you picked'}, but the ComfyUI you are connected to reads its models from ${alternativeRoot}. Installing there instead.`
  }
  return `${names} is already in ${currentRoot || 'the ComfyUI folder you picked'}, but the ComfyUI you are connected to does not see it: it reads its models from another folder. Choose that ComfyUI folder and install again — copying the file into its models folder also works.`
}
