// Creator-facing "goals" for Generate workflows: what someone is trying to
// make (a product ad, a talking head, a music video shot...) rather than the
// technical category (image-to-video, text-to-image...). A workflow can serve
// several goals. Bundled catalog entries get their goals from
// BUNDLED_WORKFLOW_GOALS; imported and custom workflows opt in by carrying
// their own `goals` array of ids from WORKFLOW_GOALS.
//
// Pure module: no imports, so node --test can load it directly.

export const WORKFLOW_GOALS = Object.freeze([
  Object.freeze({ id: 'product-ad', label: 'Product ad', description: 'Show off a product, offer or brand.' }),
  Object.freeze({ id: 'talking-head', label: 'Talking head', description: 'A person speaking to camera, in sync with a voice.' }),
  Object.freeze({ id: 'music-video-shot', label: 'Music video shot', description: 'Shots that move with a song.' }),
  Object.freeze({ id: 'character-portrait', label: 'Character portrait', description: 'Stills and angle sheets of a character.' }),
  Object.freeze({ id: 'b-roll', label: 'B-roll', description: 'Establishing shots, cutaways and atmosphere.' }),
  Object.freeze({ id: 'voice-and-dialogue', label: 'Voice and dialogue', description: 'Speech, narration and lip-sync.' }),
  Object.freeze({ id: 'sound-and-music', label: 'Sound and music', description: 'Songs, score, underscore beds and sound effects.' }),
  Object.freeze({ id: 'fix-and-upscale', label: 'Fix and upscale', description: 'Edit, clean up, smooth or upscale what you have.' }),
])

export const WORKFLOW_GOAL_IDS = Object.freeze(WORKFLOW_GOALS.map((goal) => goal.id))

/** Heading for workflows that carry no goal (imports that have not opted in). */
export const OTHER_WORKFLOW_GOAL = Object.freeze({ id: 'other', label: 'Other workflows', description: '' })

const GOAL_BY_ID = new Map(WORKFLOW_GOALS.map((goal) => [goal.id, goal]))
const GOAL_ORDER = new Map(WORKFLOW_GOAL_IDS.map((id, index) => [id, index]))

const IMAGE_TO_VIDEO = Object.freeze(['b-roll', 'product-ad', 'music-video-shot'])
const TEXT_TO_VIDEO = Object.freeze(['b-roll', 'music-video-shot'])
const TEXT_TO_IMAGE = Object.freeze(['character-portrait', 'product-ad'])
const IMAGE_EDIT = Object.freeze(['product-ad', 'fix-and-upscale'])
const MUSIC = Object.freeze(['sound-and-music'])

// Keyed by catalog manifest `id` (not workflowId).
export const BUNDLED_WORKFLOW_GOALS = Object.freeze({
  'ltx23-i2v': IMAGE_TO_VIDEO,
  'ltx23-ia2v': ['talking-head', 'music-video-shot'],
  'wan22-i2v': IMAGE_TO_VIDEO,
  'ltx23-t2v': TEXT_TO_VIDEO,
  'wan22-t2v': TEXT_TO_VIDEO,
  'multi-angles': ['character-portrait'],
  'multi-angles-scene': ['b-roll', 'product-ad'],
  'image-edit': IMAGE_EDIT,
  'longcat-image-edit': IMAGE_EDIT,
  'z-image-turbo': TEXT_TO_IMAGE,
  'longcat-text-to-image': TEXT_TO_IMAGE,
  'ernie-image-turbo': TEXT_TO_IMAGE,
  'flux2-text-to-image': TEXT_TO_IMAGE,
  'frame-interpolation': ['fix-and-upscale'],
  'music-gen': MUSIC,
  'qwen3-tts': ['voice-and-dialogue', 'talking-head'],
  'kling-o3-i2v': IMAGE_TO_VIDEO,
  'vidu-q2-i2v': IMAGE_TO_VIDEO,
  'grok-video-i2v': IMAGE_TO_VIDEO,
  'minimax-h3-r2v': ['talking-head', 'music-video-shot'],
  'seedance2-t2v': TEXT_TO_VIDEO,
  'seedance2-mini-t2v': TEXT_TO_VIDEO,
  'seedance2-mini-r2v': ['talking-head', 'music-video-shot'],
  'seedance2-flf2v': ['product-ad', 'b-roll'],
  'seedance2-r2v': ['music-video-shot', 'product-ad', 'b-roll'],
  'nano-banana-2': ['character-portrait', 'product-ad', 'fix-and-upscale'],
  'gpt-image-2-t2i': TEXT_TO_IMAGE,
  'gpt-image-2-edit': IMAGE_EDIT,
  'grok-text-to-image': TEXT_TO_IMAGE,
  'seedream-5-lite-image-edit': IMAGE_EDIT,
  'topaz-video-upscale': ['fix-and-upscale'],
  'happyhorse-image-video': IMAGE_TO_VIDEO,
  'sonilo-v2m': MUSIC,
  'yue2-song': MUSIC,
  'stable-audio-underscore': MUSIC,
  'minimax-music3-cloud': MUSIC,
  'foley-mmaudio': MUSIC,
  'object-removal': ['fix-and-upscale'],
  'sync-lipsync': ['talking-head', 'voice-and-dialogue'],
  'custom-image-workflow': ['character-portrait'],
  'custom-video-workflow': ['b-roll'],
  'ugc-ad-creator': ['product-ad', 'talking-head'],
  'business-ad-creator': ['product-ad'],
  // Studio X NSFW scene templates are image-to-video cards.
  'studio-x-nsfw-video': IMAGE_TO_VIDEO,
  'nsfw-long-scene-easy-mode': IMAGE_TO_VIDEO,
  'nsfw-woman-solo': IMAGE_TO_VIDEO,
  'nsfw-solo-squirt': IMAGE_TO_VIDEO,
  'nsfw-pov-closeup': IMAGE_TO_VIDEO,
  'nsfw-missionary': IMAGE_TO_VIDEO,
  'nsfw-cowgirl': IMAGE_TO_VIDEO,
  'nsfw-doggystyle': IMAGE_TO_VIDEO,
  'product-ad-easy-mode': ['product-ad'],
  'music-video-template': ['music-video-shot'],
  'short-film-easy-mode': ['talking-head', 'voice-and-dialogue'],
  'music-video-template-cloud': ['music-video-shot'],
})

// Guided Director entry points and the goal group in Generate that holds the
// single-shot workflows they build on.
export const GUIDED_ENTRY_GOALS = Object.freeze({
  'short-film-easy-mode': 'talking-head',
  'ugc-ad-creator': 'product-ad',
  'business-ad-creator': 'product-ad',
  'product-ad-easy-mode': 'product-ad',
  'music-video-template': 'music-video-shot',
  'music-video-template-cloud': 'music-video-shot',
})

/** Window event that opens Generate › Featured in goal view at one goal. */
export const OPEN_WORKFLOW_GOAL_EVENT = 'drama-studio-open-workflow-goal'

export function isWorkflowGoalId(id) {
  return typeof id === 'string' && GOAL_BY_ID.has(id)
}

export function getWorkflowGoal(id) {
  return GOAL_BY_ID.get(id) || null
}

/**
 * Check a goals list. Returns the valid ids in canonical goal order (deduped)
 * and the ids that are not known goals.
 */
export function validateWorkflowGoals(goals) {
  const list = Array.isArray(goals) ? goals : []
  const known = new Set()
  const unknown = []
  for (const raw of list) {
    const id = typeof raw === 'string' ? raw.trim() : raw
    if (isWorkflowGoalId(id)) known.add(id)
    else unknown.push(raw)
  }
  const ids = [...known].sort((a, b) => GOAL_ORDER.get(a) - GOAL_ORDER.get(b))
  return { ok: unknown.length === 0, goals: ids, unknown }
}

/** Valid goal ids only; unknown ids are dropped. */
export function normalizeWorkflowGoals(goals) {
  return validateWorkflowGoals(goals).goals
}

/**
 * Goals for a workflow manifest: its own `goals` array when it has one (how
 * imported and custom workflows opt in), otherwise the bundled mapping.
 */
export function getWorkflowGoals(workflow) {
  if (!workflow || typeof workflow !== 'object') return []
  if (Array.isArray(workflow.goals)) return normalizeWorkflowGoals(workflow.goals)
  return normalizeWorkflowGoals(BUNDLED_WORKFLOW_GOALS[workflow.id])
}

/** Copy of a manifest with its `goals` array filled in from the mapping. */
export function withWorkflowGoals(workflow) {
  return { ...workflow, goals: Object.freeze(getWorkflowGoals(workflow)) }
}

/** Goal labels joined for search matching. */
export function getWorkflowGoalSearchText(workflow) {
  return getWorkflowGoals(workflow).map((id) => GOAL_BY_ID.get(id).label).join(' ')
}

/**
 * Group workflows under goal headings. Groups follow WORKFLOW_GOALS order and
 * keep the input order of workflows inside each group; a workflow shows up in
 * every goal it serves. Empty goals are left out. Workflows without a goal go
 * to a trailing "Other workflows" group so nothing disappears.
 */
export function groupWorkflowsByGoal(workflows) {
  const list = Array.isArray(workflows) ? workflows : []
  const buckets = new Map(WORKFLOW_GOAL_IDS.map((id) => [id, []]))
  const other = []
  for (const workflow of list) {
    const goals = getWorkflowGoals(workflow)
    if (goals.length === 0) {
      other.push(workflow)
      continue
    }
    for (const id of goals) buckets.get(id).push(workflow)
  }
  const groups = WORKFLOW_GOALS
    .filter((goal) => buckets.get(goal.id).length > 0)
    .map((goal) => ({ goal, workflows: buckets.get(goal.id) }))
  if (other.length > 0) groups.push({ goal: OTHER_WORKFLOW_GOAL, workflows: other })
  return groups
}

export function getGuidedEntryGoal(manifestId) {
  const id = GUIDED_ENTRY_GOALS[manifestId]
  return id ? GOAL_BY_ID.get(id) : null
}
