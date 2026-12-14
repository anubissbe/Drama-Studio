// What picking a Generate catalog card does to the single-workflow form.
// Pure, so the rules can be unit-tested.

/**
 * A bundled graph that another surface drives (Timeline clip menu, Music
 * popover). Its card shows setup and where to run it, never a queue form.
 */
export function isRunsElsewhereManifest(manifest) {
  return Boolean(manifest && !manifest.runnable && !manifest.imported && String(manifest.runsFrom || '').trim())
}

/** Whether the Generate form may queue, Long Shot or cloud-run this card. */
export function canRunManifestHere(manifest) {
  if (!manifest) return true
  return Boolean(manifest.runnable || manifest.imported)
}

export const PREVIEW_WORKFLOW_MESSAGE = 'This workflow is not available to run yet.'

function categoryForOutput(outputType) {
  if (outputType === 'audio') return 'audio'
  if (outputType === 'image') return 'image'
  return 'video'
}

/**
 * Plan for a non-create card: which workflowId and category to make active,
 * and the form error (if any). A runs-elsewhere card still switches the
 * active workflow, so the dependency check, Long Shot and Comfy Cloud no
 * longer point at the card opened before it.
 */
export function planManifestSelection(manifest) {
  if (!manifest) return { kind: 'none', workflowId: null, category: null, formError: null }
  if (isRunsElsewhereManifest(manifest) && manifest.workflowId) {
    return {
      kind: 'runs-elsewhere',
      workflowId: manifest.workflowId,
      category: categoryForOutput(manifest.outputType),
      formError: null,
    }
  }
  if (!manifest.workflowId || !canRunManifestHere(manifest)) {
    return { kind: 'preview', workflowId: null, category: null, formError: PREVIEW_WORKFLOW_MESSAGE }
  }
  return {
    kind: 'runnable',
    workflowId: manifest.workflowId,
    category: categoryForOutput(manifest.outputType),
    formError: null,
  }
}
