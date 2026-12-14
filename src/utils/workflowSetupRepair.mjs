/**
 * Workflow Setup "Repair": run a node pack's install script again on a pack
 * that is already installed.
 *
 * TTS-Audio-Suite prepares the Shared Runtime the Qwen3 TTS engine runs in
 * from its install.py. Copies installed before Drama Studio ran install.py
 * (or installed by hand) have every node, so the card says "All set", yet
 * every Qwen3 TTS take is silence. Repair is how those installs are fixed
 * without uninstalling anything (electron/main.js › installNodePackTask with
 * task.repair: no clone or update, only the install script).
 */

/**
 * Node packs of a workflow that can be repaired: curated automatic packs with
 * an install script, for nodes the workflow needs and ComfyUI already has.
 * @param {object} result  enriched workflow dependency result
 * @param {(classType: string) => object} getNodeInstallInfo
 */
export function listRepairableNodePacks(result, getNodeInstallInfo) {
  if (!result?.hasPack || typeof getNodeInstallInfo !== 'function') return []
  const missing = new Set((result.missingNodes || []).map((node) => node?.classType))
  const packs = new Map()
  for (const node of result.pack?.requiredNodes || []) {
    const classType = String(node?.classType || '').trim()
    if (!classType || missing.has(classType)) continue
    const install = getNodeInstallInfo(classType)
    if (install?.kind !== 'auto' || !install.installScript) continue
    const entry = packs.get(install.id) || { ...install, repair: true, workflowIds: [result.workflowId], workflowLabels: [result.workflowLabel], classTypes: [] }
    entry.classTypes.push(classType)
    packs.set(install.id, entry)
  }
  return [...packs.values()]
}

/** Install plan that repairs those packs (empty when there is nothing to repair). */
export function buildWorkflowRepairPlan(result, getNodeInstallInfo) {
  const nodePacks = listRepairableNodePacks(result, getNodeInstallInfo)
  return {
    nodePacks,
    models: [],
    manualNodes: [],
    coreNodes: [],
    manualModels: [],
    authWorkflows: [],
    actionableTaskCount: nodePacks.length,
    hasActionableTasks: nodePacks.length > 0,
    restartRecommended: nodePacks.length > 0,
  }
}

/**
 * One line naming only the steps that failed (null when none did), from a
 * workflowSetup:install result.
 */
export function installProblemSummary(result) {
  const lines = [...(Array.isArray(result?.errors) ? result.errors : []), ...(Array.isArray(result?.warnings) ? result.warnings : [])]
    .map((line) => String(line || '').trim().split(/\r?\n/).filter(Boolean).pop() || '')
    .filter(Boolean)
  if (!lines.length) return null
  const shown = lines.slice(0, 2).map((line) => (line.length > 220 ? `${line.slice(0, 219)}…` : line))
  const more = lines.length > 2 ? ` (+${lines.length - 2} more in the log)` : ''
  return `${shown.join(' ')}${more}`.replace(/([^.!?…])$/, '$1.')
}
