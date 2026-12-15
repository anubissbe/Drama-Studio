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

/**
 * Whether the "category changed" effect may reset workflowId to the first
 * entry of the category list. Runs-elsewhere cards (MMAudio, YuE2, Stable
 * Audio, MiniMax Music 3, Object Removal, sync.so) and imported templates are
 * not in the static category lists; resetting them opened Music Generation
 * or the Custom Video Workflow instead of the card the user picked.
 */
export function shouldResetToCategoryDefault({ workflowId, categoryWorkflowIds = [], manifest = null, imported = false, bundled = false } = {}) {
  if (!Array.isArray(categoryWorkflowIds) || categoryWorkflowIds.length === 0) return false
  if (imported) return false
  if (categoryWorkflowIds.includes(workflowId)) return false
  // Bundled workflows outside the static category list (the NSFW scene
  // templates) keep their id too; resetting them opened the Custom Video
  // Workflow and disabled the Comfy Cloud route.
  if (bundled) return false
  if (manifest && manifest.workflowId === workflowId && isRunsElsewhereManifest(manifest)) return false
  return true
}

/** Sidebar info for a runs-elsewhere card that has no static category entry. */
export function runsElsewhereWorkflowInfo(manifest) {
  if (!isRunsElsewhereManifest(manifest)) return null
  return {
    id: manifest.workflowId,
    label: manifest.title,
    category: categoryForOutput(manifest.outputType),
    needsImage: Boolean(manifest.needsImage),
    description: manifest.description,
  }
}
