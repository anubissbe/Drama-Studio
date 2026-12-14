// Motion Studio contracts (docs/PLAN_MOTION_STUDIO.md). Pure data and
// validation only: no React, no Electron, no model calls.
//
// A production moves through stages:
//   elements → brief → plan (scenes, approval) → edit (edit plan, apply) → review
// The AI writes the plan and the edit plan as JSON; everything here checks
// that JSON against the project's real assets before anything is applied.

export const MOTION_VERSION = 1
export const STAGES = ['elements', 'brief', 'plan', 'edit', 'review']
export const ROLES = ['footage', 'image', 'voice', 'music', 'sfx']
export const ASPECTS = ['16:9', '9:16', '1:1']
export const TRANSITIONS = ['cut', 'dissolve', 'fade', 'dip-to-black']
export const OVERLAY_STYLES = ['title', 'lower-third', 'caption-card']

const PACE_SHOT_SECONDS = { calm: 4.5, steady: 3, energetic: 1.8 }
export const MIN_CUT_SECONDS = 0.5
export const MAX_OVERLAY_CHARS = 90

const question = (id, label, kind, extra = {}) => ({ id, label, kind, ...extra })

/**
 * Built-in recipes. Data, not code; packs add more through validateRecipe().
 * Optional assembly flags (all data):
 *   lengthFrom: 'music'      the cut runs as long as the song (target ignored)
 *   highlights: 1-3          pick that many short highlights from the longest
 *                            voice or footage instead of cutting it all
 *   titleAt: 'start'|'end'   where the quick-assembly title goes (default start)
 *   endCard: true            close on a card with the call to action
 *                            (brief.mustInclude); when that question is
 *                            optional the card only appears if it is filled
 *   spine: 'footage'         the longest clip is the speaker: quick assembly
 *                            keeps it in one piece (with its own sound)
 *                            instead of cycling it with the other visuals
 *   defaults.captions        false turns captions off even with a voice
 *   defaults.minSeconds/maxSeconds  clamp the asked length
 */
export const RECIPES = [
  {
    id: 'talking-head',
    title: 'Talking head',
    blurb: 'Your own footage of someone speaking, tightened, with b-roll, titles and captions.',
    spine: 'footage',
    roles: ['footage', 'image', 'voice', 'music'],
    defaults: { aspect: '16:9', targetSeconds: 60, pace: 'steady', transition: 'cut', music: true },
    questions: [
      question('topic', 'What is the video about?', 'text', { placeholder: 'e.g. Three tips for shooting on a phone' }),
      question('audience', 'Who is it for?', 'text', { placeholder: 'e.g. beginners on YouTube' }),
      question('aspect', 'Shape', 'choice', { options: ASPECTS }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 10, max: 900 }),
      question('mustInclude', 'Anything it must include?', 'text', { optional: true }),
    ],
    director: 'Build a talking-head edit. Keep the speaker footage as the spine in story order. Cut away to b-roll or images only where they support what is said. Open with a short title, add lower-thirds for names or key points, and end on a clear closing line.',
  },
  {
    id: 'documentary-montage',
    title: 'Documentary montage',
    blurb: 'A mood piece cut from your clips and images, paced to music, with a few title cards.',
    roles: ['footage', 'image', 'voice', 'music', 'sfx'],
    defaults: { aspect: '16:9', targetSeconds: 75, pace: 'calm', transition: 'dissolve', music: true },
    questions: [
      question('topic', 'What is the montage about?', 'text', { placeholder: 'e.g. City life in the rain' }),
      question('tone', 'Tone', 'choice', { options: ['elegiac', 'hopeful', 'tense', 'playful'] }),
      question('aspect', 'Shape', 'choice', { options: ASPECTS }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 15, max: 600 }),
      question('mustInclude', 'Anything it must include?', 'text', { optional: true }),
    ],
    director: 'Build a documentary montage. Group shots into 3 to 6 scenes with a clear arc (establish, build, peak, release). Vary shot length with the music, prefer motion footage over stills, and use at most three short title cards.',
  },
  {
    id: 'music-video',
    title: 'Music video',
    blurb: 'Your clips cut to a song, with faster cuts in the chorus and a title at the start.',
    lengthFrom: 'music',
    roles: ['footage', 'image', 'music'],
    defaults: { aspect: '16:9', targetSeconds: 0, pace: 'energetic', transition: 'cut', music: true },
    questions: [
      question('topic', 'Song title and artist', 'text', { placeholder: 'e.g. "Neon Rain" by Mara' }),
      question('mood', 'Look and mood', 'text', { placeholder: 'e.g. neon night, handheld, moody' }),
      question('aspect', 'Shape', 'choice', { options: ASPECTS }),
    ],
    director: 'Build a music video. The song is the spine: the edit runs exactly as long as the song. Cut faster in high-energy sections, hold longer shots in quiet ones, and open with a short title card.',
  },
  {
    id: 'social-short',
    title: 'Social short',
    endCard: true,
    blurb: 'A punchy vertical clip with a hook in the first seconds and bold captions.',
    roles: ['footage', 'image', 'voice', 'music'],
    defaults: { aspect: '9:16', targetSeconds: 30, pace: 'energetic', transition: 'cut', music: true },
    questions: [
      question('topic', 'What is the hook?', 'text', { placeholder: 'e.g. The one camera setting nobody uses' }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 6, max: 90 }),
      question('mustInclude', 'Call to action at the end?', 'text', { optional: true }),
    ],
    director: 'Build a vertical social short. Hook in the first 2 seconds with the most striking shot and a bold title. Keep every shot short, keep the speaker centred, and end on a call to action card.',
  },
  {
    id: 'explainer',
    title: 'Explainer',
    blurb: 'Your script and voice-over as the spine, with footage and images that show each point, and captions on.',
    roles: ['voice', 'footage', 'image', 'music'],
    defaults: { aspect: '16:9', targetSeconds: 0, pace: 'steady', transition: 'cut', music: true, captions: true },
    questions: [
      question('topic', 'What does the video explain?', 'text', { placeholder: 'e.g. How a heat pump works' }),
      question('audience', 'Who is it for?', 'text', { placeholder: 'e.g. homeowners with no technical background' }),
      question('aspect', 'Shape', 'choice', { options: ASPECTS }),
      question('mustInclude', 'Key points it must cover', 'text', { optional: true }),
    ],
    director: 'Build an explainer. The voice-over is the spine: keep every voice line in script order and let the edit run as long as the voice. Over each line, show the footage or image that best illustrates that point; change the picture when the point changes. Open with a short title naming the subject, add a lower-third for each new step or key term, keep captions on, and end on a one-line summary card.',
  },
  {
    id: 'cinematic-teaser',
    title: 'Cinematic teaser',
    blurb: 'A widescreen teaser that builds in energy, with dips to black and the title revealed at the end.',
    titleAt: 'end',
    endCard: true,
    roles: ['footage', 'image', 'music', 'sfx'],
    defaults: { aspect: '16:9', targetSeconds: 45, pace: 'energetic', transition: 'dip-to-black', music: true },
    questions: [
      question('topic', 'Title of the film or project', 'text', { placeholder: 'e.g. The Long Night' }),
      question('mood', 'Look and mood', 'text', { placeholder: 'e.g. cold, tense, slow-burn' }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 15, max: 180 }),
      question('mustInclude', 'Release line at the end?', 'text', { optional: true, placeholder: 'e.g. Coming this winter' }),
    ],
    director: 'Build a cinematic teaser in 16:9. Start slow and quiet with a few longer, mysterious shots, then build: each section cuts faster than the one before, peaking just before the end. Separate sections with dips to black and land sound hits on the cuts. Never reveal the title early: the title card comes at the very end, after a final dip to black, followed by the release line if there is one.',
  },
  {
    id: 'podcast-to-clips',
    title: 'Podcast to clips',
    blurb: 'Turn a long podcast or interview into a short vertical clip of 1 to 3 highlights, with captions on.',
    highlights: 3,
    roles: ['voice', 'footage', 'image', 'music'],
    defaults: { aspect: '9:16', targetSeconds: 45, pace: 'steady', transition: 'cut', music: false, captions: true, minSeconds: 10, maxSeconds: 90 },
    questions: [
      question('topic', 'What is the episode about?', 'text', { placeholder: 'e.g. Why small studios win' }),
      question('mustInclude', 'Moments or quotes to look for', 'text', { optional: true, placeholder: 'e.g. the story about the first client' }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 10, max: 90 }),
    ],
    director: 'Build a vertical clip from a long podcast or interview. Pick 1 to 3 short highlights from the voice or the speaker footage: moments that make sense on their own, have a clear point, and start and end on a full sentence. Keep each highlight in one piece with the speaker on screen, put the strongest one first, open with a short hook title, keep captions on, and leave out music unless asked.',
  },
  {
    id: 'product-ad',
    title: 'Product ad',
    blurb: 'A 15 to 30 second ad: a hook, your product shots, and a call-to-action card at the end.',
    endCard: true,
    roles: ['footage', 'image', 'voice', 'music'],
    defaults: { aspect: '9:16', targetSeconds: 20, pace: 'energetic', transition: 'cut', music: true, minSeconds: 15, maxSeconds: 30 },
    questions: [
      question('topic', 'Product and hook', 'text', { placeholder: 'e.g. The bottle that keeps coffee hot for 24 hours' }),
      question('audience', 'Who is it for?', 'text', { optional: true, placeholder: 'e.g. commuters' }),
      question('aspect', 'Shape', 'choice', { options: ASPECTS }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 15, max: 30 }),
      question('mustInclude', 'Call to action', 'text', { placeholder: 'e.g. Order today at example.com' }),
    ],
    director: 'Build a 15 to 30 second product ad. Hook in the first 2 seconds with the most striking product shot and a short bold line. Then show the product in use and its one or two key benefits, one short shot each. Do not claim anything the brief does not say. End on a call-to-action card with the exact call to action from the brief, held for at least 2 seconds.',
  },
  {
    // Only offered while the app-wide mature-content setting is on.
    id: 'adult-drama',
    mature: true,
    title: 'Adult drama (18+)',
    blurb: 'An intimate adult scene cut from your own footage: slower pace, closer framing, titles only if you ask.',
    roles: ['footage', 'image', 'voice', 'music'],
    defaults: { aspect: '16:9', targetSeconds: 90, pace: 'calm', transition: 'dissolve', music: true },
    questions: [
      question('topic', 'What is the scene about?', 'text', { placeholder: 'e.g. Two people who have not seen each other in years' }),
      question('mood', 'Look and mood', 'text', { placeholder: 'e.g. warm lamplight, close, unhurried' }),
      question('aspect', 'Shape', 'choice', { options: ASPECTS }),
      question('targetSeconds', 'Length in seconds', 'number', { min: 15, max: 600 }),
      question('mustInclude', 'Anything it must include?', 'text', { optional: true }),
    ],
    director: 'Build an adult drama scene, 18+ and for a mature audience, from the footage, images and audio already in this project. Everyone on screen is an adult and consenting; never imply anyone is a minor and never add a person who is not in the material. Slow pace, close framing, dissolves, music under the scene, and a title card only when one is asked for.',
  },
]
export const RECIPE_BY_ID = Object.fromEntries(RECIPES.map((recipe) => [recipe.id, recipe]))

/** Recipes that only the mature-content setting may offer. */
export const MATURE_RECIPE_IDS = Object.freeze(RECIPES.filter((recipe) => recipe.mature === true).map((recipe) => recipe.id))

/**
 * The recipes a user may pick, given the app-wide mature-content preference.
 * `extra` are pack recipes already checked by mergePackRecipes(); they come
 * after the built-ins and never replace one.
 */
export function recipesForContent({ mature = false, extra = [] } = {}) {
  const extraList = (Array.isArray(extra) ? extra : []).filter((recipe) => recipe && !RECIPE_BY_ID[recipe.id])
  return [...RECIPES, ...extraList].filter((recipe) => recipe.mature !== true || mature === true)
}

/** A built-in recipe, or a pack recipe from `extra`, by id. */
export function findRecipe(id, extra = []) {
  if (RECIPE_BY_ID[id]) return RECIPE_BY_ID[id]
  return (Array.isArray(extra) ? extra : []).find((recipe) => recipe?.id === id) || null
}

// ---- Pack recipes ----------------------------------------------------------
// A pack manifest may carry motionRecipes[]. They are plain data checked
// field by field here: only the fields below, strings capped, numbers and
// choices from the lists above. Nothing in a recipe is ever run.

export const RECIPE_ID_PATTERN = /^[a-z0-9][a-z0-9-]{1,47}$/
export const MAX_PACK_RECIPES = 24
const MAX_RECIPE_JSON_CHARS = 16 * 1024
const RECIPE_FIELDS = new Set(['id', 'title', 'blurb', 'roles', 'defaults', 'questions', 'director', 'mature', 'lengthFrom', 'highlights', 'titleAt', 'endCard', 'spine'])
const DEFAULT_FIELDS = new Set(['aspect', 'targetSeconds', 'pace', 'transition', 'music', 'captions', 'minSeconds', 'maxSeconds'])
const QUESTION_FIELDS = new Set(['id', 'label', 'kind', 'placeholder', 'options', 'min', 'max', 'optional'])
// The brief fields normalizeBrief() reads; a question about anything else would be lost.
const QUESTION_IDS = new Set(['topic', 'audience', 'tone', 'mood', 'mustInclude', 'aspect', 'targetSeconds'])
const QUESTION_KINDS = new Set(['text', 'choice', 'number'])
const RECIPE_TEXT_LIMITS = { title: 60, blurb: 200, director: 1500, label: 120, placeholder: 160, option: 40 }

/** True when a value holds anything but plain JSON data (a function, a class instance, undefined…). */
function holdsCode(value, depth = 0) {
  if (depth > 6) return true
  if (value === null || ['string', 'number', 'boolean'].includes(typeof value)) return false
  if (Array.isArray(value)) return value.some((item) => holdsCode(item, depth + 1))
  if (isPlainObject(value)) return Object.values(value).some((item) => holdsCode(item, depth + 1))
  return true
}

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype

/**
 * Check one pack recipe. Unknown fields, ids that are taken (built-in or
 * `takenIds`), bad values and anything that is not plain JSON data are
 * refused with a reason; long text is cut to its cap.
 * @returns {{ ok: true, recipe: object, errors: [] } | { ok: false, recipe: null, errors: string[] }}
 */
export function validateRecipe(raw, { takenIds = [] } = {}) {
  const errors = []
  const fail = () => ({ ok: false, recipe: null, errors })
  if (!isPlainObject(raw)) { errors.push('A recipe must be an object.'); return fail() }
  let json = ''
  try { json = JSON.stringify(raw) } catch { json = '' }
  if (!json) { errors.push('A recipe must be plain data.'); return fail() }
  if (json.length > MAX_RECIPE_JSON_CHARS) { errors.push('The recipe is too large.'); return fail() }
  // A round trip through JSON drops functions and other non-data, so compare.
  const data = JSON.parse(json)

  for (const key of Object.keys(raw)) if (!RECIPE_FIELDS.has(key)) errors.push(`Unknown field "${key}".`)
  if (holdsCode(raw)) errors.push('A recipe may only hold text, numbers, true/false and lists.')

  const id = typeof data.id === 'string' ? data.id.trim() : ''
  const taken = new Set([...RECIPES.map((recipe) => recipe.id), ...(Array.isArray(takenIds) ? takenIds : [])])
  if (!RECIPE_ID_PATTERN.test(id)) errors.push('The id must be 2 to 48 lowercase letters, digits or dashes.')
  else if (taken.has(id)) errors.push(`The id "${id}" is already used.`)

  const text = (key, max, required = true) => {
    const value = data[key]
    if (value === undefined && !required) return ''
    if (typeof value !== 'string' || !value.trim()) { errors.push(`"${key}" must be text.`); return '' }
    return clean(value, max)
  }
  const title = text('title', RECIPE_TEXT_LIMITS.title)
  const blurb = text('blurb', RECIPE_TEXT_LIMITS.blurb)
  // eslint-disable-next-line no-control-regex -- strips control characters from pack text
  const director = String(typeof data.director === 'string' ? data.director : '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, RECIPE_TEXT_LIMITS.director)
  if (!director) errors.push('"director" must be text.')

  const roles = Array.isArray(data.roles) ? [...new Set(data.roles)] : []
  if (!roles.length || roles.some((role) => !ROLES.includes(role))) errors.push(`"roles" must list some of: ${ROLES.join(', ')}.`)

  const defaults = { aspect: '16:9', targetSeconds: 60, pace: 'steady', transition: 'cut', music: true }
  if (data.defaults !== undefined && !isPlainObject(data.defaults)) errors.push('"defaults" must be an object.')
  const d = isPlainObject(data.defaults) ? data.defaults : {}
  for (const key of Object.keys(d)) if (!DEFAULT_FIELDS.has(key)) errors.push(`Unknown default "${key}".`)
  const pick = (key, ok, message) => { if (d[key] === undefined) return; if (ok(d[key])) defaults[key] = d[key]; else errors.push(message) }
  pick('aspect', (v) => ASPECTS.includes(v), `"defaults.aspect" must be one of ${ASPECTS.join(', ')}.`)
  pick('targetSeconds', (v) => Number.isFinite(v) && v >= 0 && v <= 900, '"defaults.targetSeconds" must be 0 to 900.')
  pick('pace', (v) => Object.hasOwn(PACE_SHOT_SECONDS, v), '"defaults.pace" must be calm, steady or energetic.')
  pick('transition', (v) => TRANSITIONS.includes(v), `"defaults.transition" must be one of ${TRANSITIONS.join(', ')}.`)
  pick('music', (v) => typeof v === 'boolean', '"defaults.music" must be true or false.')
  pick('captions', (v) => typeof v === 'boolean', '"defaults.captions" must be true or false.')
  pick('minSeconds', (v) => Number.isFinite(v) && v >= 5 && v <= 900, '"defaults.minSeconds" must be 5 to 900.')
  pick('maxSeconds', (v) => Number.isFinite(v) && v >= 5 && v <= 900, '"defaults.maxSeconds" must be 5 to 900.')
  if (defaults.minSeconds && defaults.maxSeconds && defaults.minSeconds > defaults.maxSeconds) errors.push('"defaults.minSeconds" is more than "defaults.maxSeconds".')

  const questions = []
  const seenQuestions = new Set()
  const rawQuestions = Array.isArray(data.questions) ? data.questions : []
  if (!rawQuestions.length || rawQuestions.length > 8) errors.push('"questions" must list 1 to 8 questions.')
  for (const [index, q] of rawQuestions.slice(0, 8).entries()) {
    const at = `Question ${index + 1}`
    if (!isPlainObject(q)) { errors.push(`${at} must be an object.`); continue }
    for (const key of Object.keys(q)) if (!QUESTION_FIELDS.has(key)) errors.push(`${at} has an unknown field "${key}".`)
    if (!QUESTION_IDS.has(q.id)) { errors.push(`${at} asks for "${q.id}", which is not a brief field.`); continue }
    if (seenQuestions.has(q.id)) { errors.push(`${at} repeats "${q.id}".`); continue }
    seenQuestions.add(q.id)
    if (!QUESTION_KINDS.has(q.kind)) { errors.push(`${at} must be text, choice or number.`); continue }
    if (typeof q.label !== 'string' || !q.label.trim()) { errors.push(`${at} needs a label.`); continue }
    const extra = {}
    if (q.placeholder !== undefined) {
      if (typeof q.placeholder === 'string') extra.placeholder = clean(q.placeholder, RECIPE_TEXT_LIMITS.placeholder)
      else errors.push(`${at} placeholder must be text.`)
    }
    if (q.optional !== undefined) extra.optional = q.optional === true
    if (q.kind === 'choice') {
      const options = Array.isArray(q.options) ? q.options.slice(0, 13) : []
      if (!options.length || options.length > 12 || options.some((o) => typeof o !== 'string' || !o.trim())) { errors.push(`${at} needs 1 to 12 text options.`); continue }
      if (q.id === 'aspect' && options.some((o) => !ASPECTS.includes(o))) { errors.push(`${at} options must be shapes: ${ASPECTS.join(', ')}.`); continue }
      extra.options = [...new Set(options.map((o) => clean(o, RECIPE_TEXT_LIMITS.option)))]
    } else if (q.options !== undefined) errors.push(`${at} has options but is not a choice.`)
    if (q.kind === 'number') {
      for (const key of ['min', 'max']) {
        if (q[key] === undefined) continue
        if (Number.isFinite(q[key]) && q[key] >= 0 && q[key] <= 900) extra[key] = q[key]
        else errors.push(`${at} ${key} must be 0 to 900.`)
      }
    } else if (q.min !== undefined || q.max !== undefined) errors.push(`${at} has min/max but is not a number.`)
    questions.push(question(q.id, clean(q.label, RECIPE_TEXT_LIMITS.label), q.kind, extra))
  }

  const flags = {}
  if (data.mature !== undefined) { if (typeof data.mature === 'boolean') flags.mature = data.mature; else errors.push('"mature" must be true or false.') }
  if (data.lengthFrom !== undefined) { if (data.lengthFrom === 'music') flags.lengthFrom = 'music'; else errors.push('"lengthFrom" can only be "music".') }
  if (data.highlights !== undefined) { if (Number.isInteger(data.highlights) && data.highlights >= 1 && data.highlights <= 3) flags.highlights = data.highlights; else errors.push('"highlights" must be 1, 2 or 3.') }
  if (data.titleAt !== undefined) { if (data.titleAt === 'start' || data.titleAt === 'end') flags.titleAt = data.titleAt; else errors.push('"titleAt" must be "start" or "end".') }
  if (data.endCard !== undefined) { if (typeof data.endCard === 'boolean') flags.endCard = data.endCard; else errors.push('"endCard" must be true or false.') }
  if (data.spine !== undefined) { if (data.spine === 'footage') flags.spine = 'footage'; else errors.push('"spine" can only be "footage".') }

  if (errors.length) return fail()
  return { ok: true, recipe: { id, title, blurb, ...flags, roles, defaults, questions, director }, errors: [] }
}

/**
 * Pack recipes from every kept pack → the list Motion Studio offers.
 * packs: [{ name, recipes: [raw…] }], newest first. Each recipe is checked
 * with validateRecipe(); the first pack to use an id keeps it; built-in ids
 * are never replaced. Accepted recipes carry `pack` (the pack name).
 */
export function mergePackRecipes(packs = []) {
  const recipes = []
  const rejected = []
  const taken = []
  for (const pack of Array.isArray(packs) ? packs : []) {
    const packName = clean(pack?.name, 120) || 'Pack'
    for (const raw of (Array.isArray(pack?.recipes) ? pack.recipes : []).slice(0, MAX_PACK_RECIPES)) {
      const result = validateRecipe(raw, { takenIds: taken })
      if (!result.ok) { rejected.push({ pack: packName, id: clean(raw?.id, 48), errors: result.errors }); continue }
      taken.push(result.recipe.id)
      recipes.push({ ...result.recipe, pack: packName })
    }
  }
  return { recipes, rejected }
}

const clean = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const num = (value, fallback = NaN) => { const n = Number(value); return Number.isFinite(n) ? n : fallback }
const round = (value) => Math.round(value * 1000) / 1000

/** Duration in seconds of an asset as the app stores it; images have none. */
export function assetDuration(asset) {
  const value = num(asset?.duration ?? asset?.settings?.duration, 0)
  return value > 0 ? value : 0
}

/** Default role for an asset, from its type and name. */
export function guessRole(asset) {
  const type = String(asset?.type || '').toLowerCase()
  const name = String(asset?.name || '').toLowerCase()
  if (type === 'image') return 'image'
  if (type === 'audio') {
    // Word edges are any non-letter/digit: "_" counts as a word character
    // for \b, so "speech_take2.wav" would not match "speech" with \b.
    if (/(?:^|[^a-z0-9])(vo|voice|voiceover|narration|narrator|dialog|dialogue|speech|tts|interview)(?=$|[^a-z0-9])/.test(name)) return 'voice'
    if (/(?:^|[^a-z0-9])(sfx|fx|whoosh|hit|impact|riser|ambience|foley)(?=$|[^a-z0-9])/.test(name)) return 'sfx'
    return 'music'
  }
  return 'footage'
}

/**
 * The element inventory the model sees: only what it needs to plan, keyed by
 * a short ref (e1, e2…) so it never sees or invents file paths.
 */
export function buildInventory(assets = [], roles = {}) {
  return assets
    .filter((asset) => asset && asset.id && ['video', 'audio', 'image'].includes(String(asset.type)))
    .map((asset, index) => ({
      ref: `e${index + 1}`,
      assetId: String(asset.id),
      name: clean(asset.name || asset.id, 80),
      type: String(asset.type),
      role: ROLES.includes(roles[asset.id]) ? roles[asset.id] : guessRole(asset),
      durationSeconds: round(assetDuration(asset)),
      ...(asset.prompt ? { prompt: clean(asset.prompt, 240) } : {}),
    }))
}

/** Pull one JSON object out of a model reply (plain, or inside a ``` fence). */
export function parseModelJson(text) {
  const raw = String(text || '').trim()
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw)
  const body = fenced ? fenced[1] : raw
  const start = body.indexOf('{')
  const end = body.lastIndexOf('}')
  if (start < 0 || end <= start) throw new Error('The AI did not return a plan. Try again or pick another model.')
  try {
    return JSON.parse(body.slice(start, end + 1))
  } catch {
    throw new Error('The AI returned a plan that could not be read. Try again.')
  }
}

export function normalizeBrief(raw = {}, recipe = RECIPES[0]) {
  const d = recipe.defaults
  const aspect = ASPECTS.includes(raw.aspect) ? raw.aspect : d.aspect
  let target = Math.round(num(raw.targetSeconds, d.targetSeconds))
  if (target > 0 && d.minSeconds > 0) target = Math.max(d.minSeconds, target)
  if (target > 0 && d.maxSeconds > 0) target = Math.min(d.maxSeconds, target)
  return {
    topic: clean(raw.topic, 300),
    audience: clean(raw.audience, 200),
    tone: clean(raw.tone || raw.mood, 120),
    mustInclude: clean(raw.mustInclude, 300),
    aspect,
    targetSeconds: target > 0 ? Math.min(900, Math.max(5, target)) : 0,
    pace: Object.hasOwn(PACE_SHOT_SECONDS, raw.pace) ? raw.pace : d.pace,
  }
}

/**
 * Scenes plan from the model → checked plan. Shots may only use refs from the
 * inventory; anything else is dropped and reported.
 */
export function normalizePlan(raw, inventory) {
  const byRef = new Map(inventory.map((item) => [item.ref, item]))
  const issues = []
  const scenes = (Array.isArray(raw?.scenes) ? raw.scenes : []).slice(0, 24).map((scene, index) => {
    const shots = (Array.isArray(scene?.shots) ? scene.shots : []).slice(0, 40).map((shot) => {
      const ref = clean(shot?.ref || shot?.element, 8)
      if (ref && !byRef.has(ref)) issues.push(`Scene ${index + 1} used an element that is not in the project (${ref}).`)
      return byRef.has(ref) ? { ref, note: clean(shot?.note, 160) } : { ref: null, need: clean(shot?.need || shot?.note, 200) }
    }).filter((shot) => shot.ref || shot.need)
    return {
      id: `s${index + 1}`,
      title: clean(scene?.title, 80) || `Scene ${index + 1}`,
      purpose: clean(scene?.purpose, 240),
      seconds: Math.max(1, Math.min(600, num(scene?.seconds ?? scene?.durationSeconds, 8))),
      overlay: clean(scene?.overlay || scene?.title_card, MAX_OVERLAY_CHARS),
      shots,
    }
  }).filter((scene) => scene.shots.length || scene.overlay)
  if (!scenes.length) issues.push('The plan has no usable scenes.')
  return { title: clean(raw?.title, 80) || 'Motion cut', logline: clean(raw?.logline, 240), scenes, issues }
}

/**
 * Edit plan from the model (or the quick assembler) → checked edit plan.
 * In/out points are clamped to each asset's real length; unknown refs,
 * negative times and too-short cuts are dropped and reported.
 */
export function normalizeEditPlan(raw, inventory, brief = {}) {
  const byRef = new Map(inventory.map((item) => [item.ref, item]))
  const issues = []
  const visual = (item) => item && (item.type === 'video' || item.type === 'image')
  const audio = (item) => item && item.type === 'audio'

  const cuts = []
  for (const [index, cut] of (Array.isArray(raw?.cuts) ? raw.cuts : []).slice(0, 400).entries()) {
    const item = byRef.get(clean(cut?.ref, 8))
    if (!visual(item)) { issues.push(`Cut ${index + 1} does not point at a video or image in the project.`); continue }
    const length = item.durationSeconds
    let inS = Math.max(0, num(cut?.in ?? cut?.inSeconds, 0))
    let outS = num(cut?.out ?? cut?.outSeconds, NaN)
    let seconds = num(cut?.seconds ?? cut?.durationSeconds, NaN)
    if (item.type === 'image') {
      seconds = Number.isFinite(seconds) ? seconds : (Number.isFinite(outS) ? outS - inS : 3)
      inS = 0
    } else {
      if (length > 0) inS = Math.min(inS, Math.max(0, length - MIN_CUT_SECONDS))
      if (!Number.isFinite(outS)) outS = Number.isFinite(seconds) ? inS + seconds : (length || inS + 3)
      if (length > 0) outS = Math.min(outS, length)
      seconds = outS - inS
    }
    if (!(seconds >= MIN_CUT_SECONDS)) { issues.push(`Cut ${index + 1} is shorter than half a second, so it was left out.`); continue }
    cuts.push({
      ref: item.ref,
      assetId: item.assetId,
      kind: item.type,
      inSeconds: round(inS),
      seconds: round(Math.min(seconds, 600)),
      transition: TRANSITIONS.includes(cut?.transition) ? cut.transition : 'cut',
      motion: item.type === 'image' ? (cut?.motion === 'static' ? 'static' : 'slow-zoom') : 'none',
    })
  }

  const total = cuts.reduce((sum, cut) => sum + cut.seconds, 0)
  const overlays = (Array.isArray(raw?.overlays) ? raw.overlays : []).slice(0, 60).map((overlay) => {
    const text = clean(overlay?.text, MAX_OVERLAY_CHARS)
    const start = Math.max(0, num(overlay?.start ?? overlay?.startSeconds, 0))
    const seconds = Math.max(0.5, Math.min(30, num(overlay?.seconds ?? overlay?.durationSeconds, 3)))
    return text && start < Math.max(total, 1)
      ? { text, startSeconds: round(start), seconds: round(Math.min(seconds, Math.max(0.5, total - start))), style: OVERLAY_STYLES.includes(overlay?.style) ? overlay.style : 'title' }
      : null
  }).filter(Boolean)

  const audioCue = (cue, label) => {
    const item = byRef.get(clean(cue?.ref, 8))
    if (!audio(item)) { if (cue?.ref) issues.push(`${label} does not point at an audio file in the project.`); return null }
    const inS = Math.max(0, Math.min(num(cue?.in ?? cue?.inSeconds, 0), Math.max(0, item.durationSeconds - MIN_CUT_SECONDS)))
    const room = item.durationSeconds > 0 ? item.durationSeconds - inS : Infinity
    const seconds = Math.min(num(cue?.seconds, room), room)
    return {
      ref: item.ref,
      assetId: item.assetId,
      startSeconds: round(Math.max(0, num(cue?.start ?? cue?.startSeconds, 0))),
      inSeconds: round(inS),
      seconds: Number.isFinite(seconds) && seconds > 0 ? round(seconds) : null,
    }
  }
  const music = raw?.music ? audioCue(raw.music, 'The music') : null
  const voice = (Array.isArray(raw?.voice) ? raw.voice : []).slice(0, 40).map((cue, i) => audioCue(cue, `Voice line ${i + 1}`)).filter(Boolean)
  const sfx = (Array.isArray(raw?.sfx) ? raw.sfx : []).slice(0, 60).map((cue, i) => audioCue(cue, `Sound ${i + 1}`)).filter(Boolean)

  if (!cuts.length) issues.push('The edit has no usable shots.')
  return {
    version: MOTION_VERSION,
    title: clean(raw?.title, 80) || 'Motion cut',
    aspect: ASPECTS.includes(brief.aspect) ? brief.aspect : '16:9',
    cuts,
    overlays,
    music: music ? { ...music, volumeDb: Math.max(-30, Math.min(0, num(raw.music.volumeDb, -14))), fadeInSeconds: 1, fadeOutSeconds: 2, duck: voice.length > 0 } : null,
    voice,
    sfx,
    // Speech comes from a voice track, or from the speaker clip a talking head is built on.
    captions: Boolean(raw?.captions && (voice.length || (raw?.speakerSpine === true && cuts.some((cut) => cut.kind === 'video')))),
    // The picture is the speaker: its own sound is the speech (editPlanToSteps keeps it).
    speakerSpine: raw?.speakerSpine === true,
    totalSeconds: round(total),
    issues,
  }
}

const MAX_PRODUCTIONS = 50
/** Where a production's edit came from: the no-AI quick assembly, or the AI / storyboard path. */
export const EDIT_SOURCES = ['quick', 'plan']

/**
 * Productions saved with the project (project.motion). Bad data is dropped,
 * never thrown. A production may name a pack recipe that is not installed
 * right now; it is kept (by id) so it works again once the pack is back.
 */
export function normalizeMotionData(raw) {
  const list = Array.isArray(raw?.productions) ? raw.productions : []
  const productions = []
  const seen = new Set()
  for (const item of list) {
    if (!item || typeof item !== 'object') continue
    const id = clean(item.id, 64)
    if (!/^mp-[a-z0-9-]{4,60}$/.test(id) || seen.has(id) || typeof item.recipeId !== 'string' || !(RECIPE_BY_ID[item.recipeId] || RECIPE_ID_PATTERN.test(item.recipeId))) continue
    seen.add(id)
    const elementIds = (Array.isArray(item.elementIds) ? item.elementIds : []).map((value) => clean(value, 128)).filter(Boolean).slice(0, 400)
    const roles = {}
    for (const [assetId, role] of Object.entries(item.roles && typeof item.roles === 'object' ? item.roles : {})) {
      if (ROLES.includes(role) && assetId.length <= 128) roles[assetId] = role
    }
    productions.push({
      id,
      recipeId: item.recipeId,
      title: clean(item.title, 80) || RECIPE_BY_ID[item.recipeId]?.title || 'Motion cut',
      createdAt: clean(item.createdAt, 40),
      updatedAt: clean(item.updatedAt, 40),
      stage: STAGES.includes(item.stage) ? item.stage : 'elements',
      elementIds,
      roles,
      answers: item.answers && typeof item.answers === 'object' ? JSON.parse(JSON.stringify(item.answers)) : {},
      plan: item.plan && typeof item.plan === 'object' ? item.plan : null,
      planApproved: item.planApproved === true,
      edit: item.edit && typeof item.edit === 'object' ? item.edit : null,
      ...(EDIT_SOURCES.includes(item.editSource) ? { editSource: item.editSource } : {}),
      applied: item.applied && typeof item.applied === 'object' ? { timelineId: clean(item.applied.timelineId, 128), at: clean(item.applied.at, 40), name: clean(item.applied.name, 120) } : null,
    })
    if (productions.length >= MAX_PRODUCTIONS) break
  }
  return { version: MOTION_VERSION, productions }
}

/**
 * Refs (e1, e2…) follow the order of the ticked elements, so they change when
 * the user ticks or unticks one. Saved plans therefore name assets by id
 * (refsToAssetIds) and get fresh refs when loaded (assetIdsToRefs).
 */
export function refsToAssetIds(value, inventory = []) {
  const byRef = new Map(inventory.map((item) => [item.ref, item.assetId]))
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    const out = {}
    for (const [key, child] of Object.entries(node)) {
      if (key === 'assetId' && 'ref' in node) continue
      if (key === 'ref') {
        if (child && byRef.has(child)) out.assetId = byRef.get(child)
        else out.ref = null
      } else {
        out[key] = walk(child)
      }
    }
    return out
  }
  return walk(value)
}

export function assetIdsToRefs(value, inventory = []) {
  const byAsset = new Map(inventory.map((item) => [item.assetId, item.ref]))
  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk)
    if (!node || typeof node !== 'object') return node
    const out = {}
    for (const [key, child] of Object.entries(node)) {
      if (key === 'assetId' && !('ref' in node)) {
        out.ref = byAsset.get(child) || null
        if (!out.ref && !node.need) out.need = 'An element that is no longer ticked'
      } else {
        out[key] = walk(child)
      }
    }
    return out
  }
  return walk(value)
}

export function newProductionId(now = Date.now()) {
  return `mp-${now.toString(36)}-${Math.floor(Math.random() * 1e6).toString(36)}`
}

/** Append cuts cycling through the visuals until `seconds` is filled. Returns the seconds added. */
function fillVisuals(visuals, seconds, shotSeconds, transition, cuts) {
  let total = 0
  for (let pass = 0; visuals.length && total < seconds - 0.25 && pass < 50; pass += 1) {
    for (const item of visuals) {
      if (total >= seconds - 0.25) break
      const remaining = seconds - total
      const offset = item.type === 'video' && item.durationSeconds > shotSeconds ? ((pass * shotSeconds) % Math.max(0.001, item.durationSeconds - shotSeconds)) : 0
      const available = item.type === 'video' ? Math.max(0, item.durationSeconds - offset) : shotSeconds
      const length = Math.min(shotSeconds, remaining, available || shotSeconds)
      if (length < MIN_CUT_SECONDS) continue
      cuts.push({ ref: item.ref, in: round(offset), seconds: round(length), transition: cuts.length ? transition : 'cut' })
      total += length
    }
  }
  return total
}

const MIN_HIGHLIGHT_SECONDS = 5
export const SYNC_TOLERANCE_SECONDS = 0.25
const longest = (items) => items.reduce((best, item) => (!best || item.durationSeconds > best.durationSeconds ? item : best), null)

/**
 * Highlights (podcast to clips): 1-3 evenly spread pieces of the longest voice
 * (or, with no voice, the longest footage), each kept in one piece. Without AI
 * there is no transcript to pick from, so the spread is a starting point the
 * user trims; the AI path picks real moments.
 */
function assembleHighlights(inventory, visuals, voiceItems, target, shotSeconds, recipe) {
  const footage = inventory.filter((item) => item.role === 'footage' && item.type === 'video' && item.durationSeconds > 0)
  const spine = longest(voiceItems.filter((item) => item.durationSeconds > 0)) || longest(footage)
  if (!spine) return null
  const total = target > 0 ? target : 45
  const fit = Math.floor(spine.durationSeconds / Math.max(MIN_HIGHLIGHT_SECONDS, total / recipe.highlights))
  const count = Math.max(1, Math.min(recipe.highlights, fit))
  const segment = Math.min(total / count, spine.durationSeconds / count)
  const cuts = []
  const voice = []
  let cursor = 0
  for (let i = 0; i < count; i += 1) {
    const offset = Math.max(0, Math.min(spine.durationSeconds - segment, spine.durationSeconds * ((i + 0.5) / count) - segment / 2))
    if (spine.role === 'voice') {
      voice.push({ ref: spine.ref, start: round(cursor), in: round(offset), seconds: round(segment) })
      // A camera recorded alongside the audio stays in sync at the same in-point.
      // Container lengths differ by a few milliseconds (27.9 s video vs
      // 27.9095 s audio); that is still the same recording.
      const synced = longest(footage.filter((item) => item.durationSeconds + SYNC_TOLERANCE_SECONDS >= offset + segment))
      if (synced) cuts.push({ ref: synced.ref, in: round(offset), seconds: round(segment), transition: 'cut' })
      else fillVisuals(visuals, segment, shotSeconds, recipe.defaults.transition, cuts)
    } else {
      cuts.push({ ref: spine.ref, in: round(offset), seconds: round(segment), transition: 'cut' })
    }
    cursor += segment
  }
  return { cuts, voice }
}

/**
 * Speaker spine (talking head): without a transcript there is no way to know
 * where a cut-away would fit, so the longest clip (the speaker) plays in one
 * piece from the start, with its own sound. It runs as long as the speech;
 * only footage far longer than the asked length (over 1.5×) is trimmed to it.
 * Cutting it into shot-length pieces between stills would chop the speech.
 */
function assembleSpeakerSpine(inventory, target) {
  const spine = longest(inventory.filter((item) => item.role === 'footage' && item.type === 'video' && item.durationSeconds > 0))
  if (!spine) return null
  const seconds = target > 0 && spine.durationSeconds > target * 1.5 ? target : spine.durationSeconds
  return { cuts: [{ ref: spine.ref, in: 0, seconds: round(seconds), transition: 'cut' }], voice: [] }
}

/**
 * No-AI assembly: every footage and image element in order, trimmed to fit the
 * target length, with music under it and a title. Recipe flags shape it:
 * lengthFrom 'music', highlights, titleAt 'end' and endCard. Always valid
 * input for normalizeEditPlan, so it doubles as the fallback when no model
 * is set.
 */
export function quickAssemble(inventory, brief = {}, recipe = RECIPES[0]) {
  const visuals = inventory.filter((item) => item.role === 'footage' || item.role === 'image')
  const musicItem = recipe.defaults.music === false ? null : inventory.find((item) => item.role === 'music')
  const voiceItems = inventory.filter((item) => item.role === 'voice')
  const shotSeconds = PACE_SHOT_SECONDS[brief.pace] || PACE_SHOT_SECONDS[recipe.defaults.pace] || 3
  let target = num(brief.targetSeconds, 0)
  if (recipe.lengthFrom === 'music' && musicItem?.durationSeconds) target = musicItem.durationSeconds

  let cuts = []
  let voice = null
  const highlights = recipe.highlights > 0 ? assembleHighlights(inventory, visuals, voiceItems, target, shotSeconds, recipe) : null
  // A separate voice track is the spine when there is one; otherwise the speaker's own clip.
  const speaker = !highlights && recipe.spine === 'footage' && voiceItems.length === 0 ? assembleSpeakerSpine(inventory, target) : null
  if (highlights) {
    cuts = highlights.cuts
    voice = highlights.voice
  } else if (speaker) {
    cuts = speaker.cuts
    voice = speaker.voice
  } else {
    if (!(target > 0)) target = voiceItems.reduce((sum, item) => sum + item.durationSeconds, 0) || visuals.length * shotSeconds
    fillVisuals(visuals, target, shotSeconds, recipe.defaults.transition, cuts)
    let voiceStart = 0
    voice = voiceItems.map((item) => { const cue = { ref: item.ref, start: round(voiceStart) }; voiceStart += item.durationSeconds; return cue })
  }
  const total = cuts.reduce((sum, cut) => sum + cut.seconds, 0)

  const overlays = []
  const opening = clean(brief.topic, MAX_OVERLAY_CHARS)
  const callToAction = recipe.endCard && total > 0 ? clean(brief.mustInclude, MAX_OVERLAY_CHARS) : ''
  const cardSeconds = callToAction ? Math.min(2.5, total) : 0
  if (opening) {
    const seconds = Math.min(3, Math.max(1, total / 4))
    // A title at the end comes just before the end card (teaser: title, then
    // the release line), never on top of it.
    const start = recipe.titleAt === 'end' ? Math.max(0, total - cardSeconds - seconds) : 0
    overlays.push({ text: opening, start: round(start), seconds: round(Math.min(seconds, Math.max(0.5, total - cardSeconds - start))), style: 'title' })
  }
  if (callToAction) {
    // After an opening title, not on top of it, on a very short cut.
    const titleEnd = opening && recipe.titleAt !== 'end' ? overlays[0].start + overlays[0].seconds : 0
    const start = Math.max(titleEnd, total - cardSeconds)
    if (total - start >= 0.5) overlays.push({ text: callToAction, start: round(start), seconds: round(total - start), style: 'caption-card' })
  }
  return {
    title: opening || recipe.title,
    cuts,
    overlays,
    // Under a speaker's own sound the music sits low, as under a voice track.
    music: musicItem ? { ref: musicItem.ref, start: 0, volumeDb: voice.length || speaker ? -16 : -8 } : null,
    voice,
    sfx: [],
    captions: (voice.length > 0 || Boolean(speaker)) && recipe.defaults.captions !== false,
    // Highlights cut from the speaker footage (no voice file) carry their speech too.
    ...(speaker || (highlights && !voice.length && cuts.length) ? { speakerSpine: true } : {}),
  }
}
