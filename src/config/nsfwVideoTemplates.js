// Studio X NSFW video templates.
//
// Each template is a scene preset on top of one of the bundled cloud
// image-to-video engines (Kling O3 Omni, Vidu Q2, Grok Imagine Video). The
// creator picks a reference image or locks a cast member (Cast & Wardrobe
// Locker); the engine animates it. A template's scaffold prompt is prepended
// to whatever the creator types, so an empty prompt still produces a directed
// scene. Long Shot can chain any of these into one video up to 5 minutes.
//
// Pure module: no imports, so node --test can load it directly.

export const NSFW_VIDEO_ENGINES = Object.freeze({
  KLING: 'kling',
  VIDU: 'vidu',
  GROK: 'grok',
})

// The opening stills are made with the bundled Image Edit graph (Qwen Image
// Edit 2509): the locked face is the edit source and the scene is the
// instruction, so the video starts on the cast member instead of a stock
// photo. Local runs use whatever model is picked on that workflow's model
// slots (an uncensored Qwen checkpoint or LoRA); Comfy Cloud runs the official
// 2509 graph as shipped.
export const NSFW_KEYFRAME_WORKFLOW_ID = 'image-edit'

/** How many stills the flow makes before the video segments.
 * 'off' starts straight from the picked picture, 'first' makes only the
 * opening frame, 'each-segment' makes a fresh frame for every segment so the
 * face is rebuilt from the anchor each time instead of drifting down a chain. */
export const NSFW_KEYFRAME_MODES = Object.freeze({
  OFF: 'off',
  FIRST: 'first',
  EACH_SEGMENT: 'each-segment',
})

export const NSFW_KEYFRAME_MODE_IDS = Object.freeze(Object.values(NSFW_KEYFRAME_MODES))

/**
 * Which Qwen does the still on Comfy Cloud.
 *
 * 2509 is the open-weights edit model on a plain graph: it has no account side
 * and takes whatever the account allows. Qwen Image 3.0 runs through Comfy's
 * own API node (newest model, no local files), but it is hosted, so it may be
 * pickier with nudity. The local route always uses 2509, because only that one
 * has model slots for an uncensored checkpoint or LoRA.
 */
export const NSFW_KEYFRAME_MODELS = Object.freeze({
  EDIT_2509: 'edit2509',
  QWEN_3: 'qwen3',
  // A checkpoint from the account's own Cloud model library (CivitAI import, or
  // a newer Qwen edit already in the library).
  CLOUD: 'cloud',
})

export const NSFW_KEYFRAME_MODEL_IDS = Object.freeze(Object.values(NSFW_KEYFRAME_MODELS))

/** Bundled graph per cloud model; 2509 reuses the shared image-edit graph. */
export const NSFW_KEYFRAME_CLOUD_GRAPHS = Object.freeze({
  [NSFW_KEYFRAME_MODELS.EDIT_2509]: 'image-edit',
  [NSFW_KEYFRAME_MODELS.QWEN_3]: 'image-edit-api',
  [NSFW_KEYFRAME_MODELS.CLOUD]: 'image-edit',
})

const ENGINE_META = Object.freeze({
  [NSFW_VIDEO_ENGINES.KLING]: {
    provider: 'Kling',
    workflowId: 'kling-o3-i2v',
    cover: 'kling-o3-i2v.webp',
    label: 'Kling 3.0 Omni',
  },
  [NSFW_VIDEO_ENGINES.VIDU]: {
    provider: 'Vidu',
    workflowId: 'vidu-q2-i2v',
    cover: 'vidu-q2-i2v.webp',
    label: 'Vidu Q2 Pro Fast',
  },
  [NSFW_VIDEO_ENGINES.GROK]: {
    provider: 'Grok',
    workflowId: 'grok-video-i2v',
    cover: 'grok-video-i2v.webp',
    label: 'Grok Imagine Video',
  },
})

// Shared direction lines every scene gets. Identity comes from the reference
// image (or the cast lock, which routes the face anchor into the start frame);
// the scene text only directs action, camera and look.
const BASE_DIRECTION = [
  'Photorealistic adult film scene, shot on a cinema camera, natural skin texture with real pores and soft imperfections, no plastic skin, no airbrushed look.',
  'The woman matches the reference image exactly: same face, hair, body type and skin tone in every frame. Keep her identity consistent throughout.',
  'Warm interior location, moody practical lighting, shallow depth of field, steady handheld camera with subtle natural movement.',
  'Real-time paced, continuous motion, no jump cuts, no time skips. Motion builds gradually across the clip.',
].join(' ')

const template = (id, sceneTitle, engine, sceneDirection) => {
  const meta = ENGINE_META[engine]
  return Object.freeze({
    id,
    workflowId: id,
    title: sceneTitle,
    subtitle: `${meta.label} · 18+`,
    description: `Adult scene preset "${sceneTitle}" rendered on ${meta.label} via Comfy Cloud. Pick a reference image or lock a cast member, add your own direction, and generate — or chain it with Long Shot into a video up to 5 minutes.`,
    engine,
    provider: meta.provider,
    engineWorkflowId: meta.workflowId,
    cover: meta.cover,
    // The scene on its own (no motion lines): the still uses it as the edit
    // instruction, the video gets it through `scaffold`.
    scene: sceneDirection,
    scaffold: [BASE_DIRECTION, sceneDirection].join(' '),
    tags: ['nsfw', 'adult', '18+', 'studio-x', 'cloud', 'video', engine],
  })
}

export const NSFW_VIDEO_TEMPLATES = Object.freeze([
  template(
    'nsfw-woman-solo',
    'Woman Solo',
    NSFW_VIDEO_ENGINES.KLING,
    'SCENE — Woman solo: a nude woman alone on a bed performs a slow solo for the camera. She touches herself deliberately, arching her back, breathing heavier as arousal builds, moving toward climax with visible physical response. Camera holds a medium full shot at bed level, drifting slightly closer as the scene intensifies.',
  ),
  template(
    'nsfw-solo-squirt',
    'Solo Squirt',
    NSFW_VIDEO_ENGINES.KLING,
    'SCENE — Woman solo, squirt: a nude woman on a bed with a dark towel beneath her hips performs an intense solo. Rhythm and tension build steadily until she squirts at climax — a clear burst of fluid across the towel, her body tensing and trembling through the orgasm, then slow aftershocks. Camera moves from a medium shot to a lower angle near the hips at the peak, then settles back. Wet skin sheen in the final act.',
  ),
  template(
    'nsfw-pov-closeup',
    'POV Close-Up',
    NSFW_VIDEO_ENGINES.VIDU,
    'SCENE — First-person POV: the camera is the partner\'s point of view, looking down at a nude woman beneath it. She looks up into the lens, makes eye contact, guides and meets the camera\'s rhythm, hands gripping the surfaces beside her head. Extreme close framing on face, chest and interlocked hands; her expression moves from teasing to open pleasure. Slight natural camera shake like a real partner\'s movement.',
  ),
  template(
    'nsfw-missionary',
    'Missionary',
    NSFW_VIDEO_ENGINES.VIDU,
    'SCENE — Missionary: a nude couple on a bed, the man above the woman in classic missionary. Her legs wrap around him; they hold eye contact and kiss between strokes. The rhythm starts slow and deepens, bodies pressing together, her head arching into the pillows as climax approaches. Camera at pillow level from the side of the bed, slow push-in across the scene.',
  ),
  template(
    'nsfw-cowgirl',
    'Cowgirl',
    NSFW_VIDEO_ENGINES.GROK,
    'SCENE — Cowgirl: a nude woman straddles her partner on the bed, riding on top. She sets the pace — bouncing, then grinding with slow rolls of the hips — hands on his chest for balance, hair falling forward. Her expression shifts from controlled to undone as she rides toward climax. Camera at foot-of-bed level, slight low angle, gentle handheld sway following the motion.',),
  template(
    'nsfw-doggystyle',
    'Doggy Style',
    NSFW_VIDEO_ENGINES.GROK,
    'SCENE — Doggy style: a nude woman on her hands and knees on the bed, partner entering from behind. Deep, driving thrusts; she braces on her forearms, glancing back over her shoulder. The pace builds from steady to hard until she climaxes, body quivering, then they both slowly recover. Camera behind and slightly to the side at bed level, intimate distance, subtle motion following the rhythm.',
  ),
])

const TEMPLATE_BY_ID = new Map(NSFW_VIDEO_TEMPLATES.map((entry) => [entry.id, entry]))

export const NSFW_VIDEO_TEMPLATE_IDS = Object.freeze(NSFW_VIDEO_TEMPLATES.map((entry) => entry.id))

// The partner video nodes behind these templates reject clips under 3
// seconds (Kling answers value_smaller_than_min), so 2 s is not offered.
export const NSFW_VIDEO_DURATION_PRESETS = Object.freeze([3, 5, 8])

/** The duration presets for an Adult template, or null for any other id. */
export function getNsfwVideoDurationPresets(workflowId) {
  return TEMPLATE_BY_ID.has(String(workflowId || '').trim()) ? NSFW_VIDEO_DURATION_PRESETS : null
}

/**
 * The local graph an Adult template runs on. Wan 2.2 image-to-video is fully
 * local and checks nothing, so the same scene comes out unmoderated — the
 * reason the Local route exists next to the three partner engines.
 */
export const NSFW_LOCAL_GRAPH_ID = 'wan22-i2v'

/** The local graph for an Adult template, or '' for any other id. */
export function localGraphForNsfwTemplate(workflowId) {
  return TEMPLATE_BY_ID.has(String(workflowId || '').trim()) ? NSFW_LOCAL_GRAPH_ID : ''
}

/** The template for a workflow id, or null. */
export function getNsfwVideoTemplate(workflowId) {
  return TEMPLATE_BY_ID.get(String(workflowId || '').trim()) || null
}

// Kling's risk control refuses adult stills now and then ("Failure to pass the
// risk control system"), while Vidu and Grok take the same picture. A failed
// segment retries on the next engine instead of failing the whole run; the
// scene prompt stays this template's.
const ENGINE_FALLBACKS = Object.freeze({
  [NSFW_VIDEO_ENGINES.KLING]: Object.freeze([NSFW_VIDEO_ENGINES.VIDU, NSFW_VIDEO_ENGINES.GROK]),
  [NSFW_VIDEO_ENGINES.VIDU]: Object.freeze([NSFW_VIDEO_ENGINES.GROK]),
  [NSFW_VIDEO_ENGINES.GROK]: Object.freeze([NSFW_VIDEO_ENGINES.VIDU]),
})

/** Workflow ids to try when an engine refuses a picture, in order. */
export function nsfwFallbackWorkflowIds(engine) {
  const ids = ENGINE_FALLBACKS[String(engine || '').trim()] || []
  return ids
    .map((name) => NSFW_VIDEO_TEMPLATES.find((entry) => entry.engine === name)?.id)
    .filter(Boolean)
}

/** A cloud job can fail on content policy instead of a technical reason. */
export function isNsfwRiskControlError(error) {
  // Kling says "risk control", Vidu says "AuditSubmitIllegal (blocked: text 1)",
  // Grok and Qwen "content moderation" / "content policy". All of them are the
  // provider's audit, not a broken graph or key.
  const text = String(error?.message || error || '')
  return /risk ?control|risk_control|AuditSubmit|audit ?submit|blocked: ?(text|image)|content[- ]polic|content[- ]moderat/i.test(text)
}

export function isNsfwVideoWorkflowId(workflowId) {
  return TEMPLATE_BY_ID.has(String(workflowId || '').trim())
}

/**
 * The prompt a run actually sends: the template's scene direction first, then
 * whatever the creator typed. Non-NSFW workflow ids pass the prompt through
 * untouched, so callers can use this unconditionally. Idempotent: a prompt
 * that already carries the scaffold (the Director flow pre-fills it) is not
 * scaffolded twice.
 */
export function buildNsfwPrompt(workflowId, userPrompt = '') {
  const text = String(userPrompt || '').trim()
  const entry = getNsfwVideoTemplate(workflowId)
  if (!entry) return text
  if (text.includes(entry.scaffold)) return text
  return text ? `${entry.scaffold}\n\nCreator direction: ${text}` : entry.scaffold
}

/** Bundled graph file each template runs on, relative to public/workflows/. */
export const NSFW_TEMPLATE_GRAPH_FILES = Object.freeze({
  [NSFW_VIDEO_ENGINES.KLING]: 'nsfw/nsfw-kling-o3-i2v.json',
  [NSFW_VIDEO_ENGINES.VIDU]: 'nsfw/nsfw-vidu-q2-i2v.json',
  [NSFW_VIDEO_ENGINES.GROK]: 'nsfw/nsfw-grok-video.json',
})