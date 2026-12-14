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
 */

const path = require('path')

const ALLOWED_INSTALL_SCRIPTS = new Set(['install.py'])

function planNodePackPythonSteps({ task, targetDir, python, hasRequirements = false, hasInstallScript = false } = {}) {
  const label = task?.displayName || task?.id || 'Custom node pack'
  const wantsRequirements = task?.requirementsStrategy === 'requirements-txt' && hasRequirements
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
      label: `${label} ${installScript}`,
    })
  }
  return steps
}

module.exports = { planNodePackPythonSteps, ALLOWED_INSTALL_SCRIPTS }
