'use strict'

/**
 * The Python steps Workflow Setup runs after cloning or updating a custom node
 * pack, in order:
 *   1. pip install -r requirements.txt (requirementsStrategy 'requirements-txt')
 *   2. python install.py, for packs whose catalog entry asks for it
 *      (installScript: 'install.py'), the same as ComfyUI-Manager does.
 *
 * TTS-Audio-Suite needs step 2: its install.py prepares the "Shared Runtime"
 * that the Qwen3 TTS engine runs in. Without it every Qwen3 TTS job ends in
 * 1 s of silence while ComfyUI still reports success.
 *
 * Only the literal file name install.py is honoured, inside the pack folder.
 *
 * install.py runs like ComfyUI-Manager runs it: cwd = the pack folder, with
 * ComfyUI's source folder on PYTHONPATH and in COMFYUI_PATH. TTS-Audio-Suite's
 * install.py imports ComfyUI's folder_paths; without the source folder on the
 * path it ends in "No module named 'folder_paths'" after it already set up
 * the Shared Runtime.
 *
 * A repair (task.repair) runs only install.py on a pack that is already there:
 * packs installed before Drama Studio ran install.py have no Shared Runtime.
 */

const path = require('path')

const ALLOWED_INSTALL_SCRIPTS = new Set(['install.py'])

/**
 * Environment for install.py: ComfyUI's source folder (the one with main.py
 * and folder_paths.py) first on PYTHONPATH, and COMFYUI_PATH set.
 */
function installScriptEnv({ baseEnv = process.env, comfyRoot = '', comfySourceRoot = '', platform = process.platform } = {}) {
  const env = { ...baseEnv }
  const source = String(comfySourceRoot || '').trim()
  const rootPath = String(comfyRoot || '').trim()
  const comfyPath = source || rootPath
  if (comfyPath) env.COMFYUI_PATH = comfyPath
  if (source) {
    const separator = platform === 'win32' ? ';' : ':'
    const existing = String(baseEnv?.PYTHONPATH || '').split(separator).filter(Boolean)
    env.PYTHONPATH = [source, ...existing.filter((entry) => entry !== source)].join(separator)
  }
  return env
}

function planNodePackPythonSteps({ task, targetDir, python, hasRequirements = false, hasInstallScript = false, comfyRoot = '', comfySourceRoot = '', baseEnv = process.env, platform = process.platform } = {}) {
  const label = task?.displayName || task?.id || 'Custom node pack'
  const wantsRequirements = task?.requirementsStrategy === 'requirements-txt' && hasRequirements && task?.repair !== true
  const installScript = String(task?.installScript || '').trim()
  const wantsInstallScript = ALLOWED_INSTALL_SCRIPTS.has(installScript) && hasInstallScript
  if (!wantsRequirements && !wantsInstallScript) return []
  if (!python?.command) throw new Error(`Could not find a Python interpreter for ${label}.`)
  const baseArgs = Array.isArray(python.baseArgs) ? python.baseArgs : []
  const steps = []
  if (wantsRequirements) {
    steps.push({
      command: python.command,
      args: [...baseArgs, '-m', 'pip', 'install', '-r', path.join(targetDir, 'requirements.txt')],
      cwd: targetDir,
      label: `${label} requirements`,
    })
  }
  if (wantsInstallScript) {
    steps.push({
      command: python.command,
      args: [...baseArgs, path.join(targetDir, installScript)],
      cwd: targetDir,
      env: installScriptEnv({ baseEnv, comfyRoot, comfySourceRoot, platform }),
      label: `${label} ${installScript}`,
      // The pack is already in place when install.py runs: a failure here is
      // reported on its own and the restart is still offered.
      optional: true,
    })
  }
  return steps
}

module.exports = { planNodePackPythonSteps, installScriptEnv, ALLOWED_INSTALL_SCRIPTS }
