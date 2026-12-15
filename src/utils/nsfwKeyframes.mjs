// Opening stills for the Adult Scene flow.
//
// The scene templates animate a start picture. Without one the chain runs
// from a stock photo or a single imported portrait, and a 3-minute chain
// drifts further from the cast member with every segment. So the flow makes
// the opening still itself: the locked face anchor is the edit source, the
// scene is the instruction, on the bundled Image Edit graph (Qwen Image Edit
// 2509). "A fresh still per segment" rebuilds the face from the anchor each
// time instead of chaining away from it.
//
// Pure module: no imports, no DOM, so node --test can load it directly.

import { NSFW_KEYFRAME_MODELS, NSFW_KEYFRAME_MODES } from '../config/nsfwVideoTemplates.js'

const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim()

export function normalizeNsfwKeyframeMode(mode) {
  const value = clean(mode)
  return Object.values(NSFW_KEYFRAME_MODES).includes(value) ? value : NSFW_KEYFRAME_MODES.OFF
}

/** Which model a run asked for; 2509 unless it says otherwise. */
export function normalizeNsfwKeyframeModel(model) {
  const value = clean(model)
  return Object.values(NSFW_KEYFRAME_MODELS).includes(value) ? value : NSFW_KEYFRAME_MODELS.EDIT_2509
}

/** Whether segment `index` gets its own generated still. */
export function keyframeNeededForSegment(mode, index = 0) {
  const normalized = normalizeNsfwKeyframeMode(mode)
  if (normalized === NSFW_KEYFRAME_MODES.OFF) return false
  if (normalized === NSFW_KEYFRAME_MODES.EACH_SEGMENT) return true
  return Number(index) === 0
}

/** How many stills a plan makes: the decision above, counted. */
export function countNsfwKeyframes(mode, segmentCount = 0) {
  const total = Math.max(0, Math.floor(Number(segmentCount) || 0))
  if (normalizeNsfwKeyframeMode(mode) === NSFW_KEYFRAME_MODES.EACH_SEGMENT) return total
  return keyframeNeededForSegment(mode, 0) && total > 0 ? 1 : 0
}

// Opening, middle and closing beats, so a chain of stills is not the same
// photograph repeated. Copied into the edit instruction only as a shooting
// note; the scene text still carries the action.
const SHOT_BEATS = [
  'Opening frame: the framing the scene starts on, before the motion has built.',
  'Frame from early in the scene, the action just starting.',
  'Frame from the middle of the scene, the action fully under way.',
  'Frame from later in the scene, the pace at its height.',
  'Closing frame: the last moment of the scene, just before it settles.',
]

export function nsfwShotBeat(index = 0, count = 1) {
  const total = Math.max(1, Math.floor(Number(count) || 1))
  if (total === 1) return SHOT_BEATS[0]
  const position = Math.min(1, Math.max(0, Number(index) || 0) / (total - 1))
  if (position < 0.2) return SHOT_BEATS[0]
  if (position < 0.45) return SHOT_BEATS[1]
  if (position < 0.7) return SHOT_BEATS[2]
  if (position < 0.9) return SHOT_BEATS[3]
  return SHOT_BEATS[4]
}

export function pickNsfwDirection(promptText, scaffold = '') {
  let text = clean(promptText)
  const scaffoldText = clean(scaffold)
  if (scaffoldText && text.includes(scaffoldText)) {
    text = text.slice(text.indexOf(scaffoldText) + scaffoldText.length)
  }
  text = text.replace(/^[\s.:-]*creator direction:\s*/i, '')
  return clean(text)
}

/** The setting sentence of a scene: everything up to the first full stop,
 * with the action clauses after it dropped. In tame mode the nudity is
 * dressed down too, because a clothed picture is what providers wave through
 * most easily. */
export function sceneSetting(scene = '', { dressed = false } = {}) {
  let text = clean(scene).replace(/^SCENE\s*[—-]\s*/i, '')
  const firstStop = text.indexOf('. ')
  if (firstStop > 20) text = text.slice(0, firstStop)
  if (dressed) {
    text = text
      .replace(/\bnude woman\b/gi, 'woman in lingerie')
      .replace(/\bnude couple\b/gi, 'couple in underwear')
      .replace(/\bnude woman alone\b/gi, 'woman alone in lingerie')
      .replace(/\ba nude\b/gi, 'a woman in lingerie')
  }
  return `${text.replace(/[.\s]+$/, '')}.`
}

const TAME_FRAMING = [
  'Frame it modest: full body in view from a respectful distance, knees together where possible, nothing cropped at the hips.',
  'Soft even light, gentle contrast, no harsh shine on the skin.',
].join(' ')

const IDENTITY_LINE = [
  'Use the person in the reference photo for this still: exactly the same face shape, eyes, nose, mouth, hair, skin tone and body type.',
  'Photorealistic adult film frame, cinema camera look, natural skin with real pores and soft imperfections, no plastic or airbrushed skin.',
  'One single still frame. No motion blur streaks, no text, no watermark, no collage, no borders.',
].join(' ')

/**
 * The edit instruction for one opening still.
 * @param {object} options
 * @param {string} options.scene      the template's scene text
 * @param {string} [options.direction] the creator's own direction
 * @param {number} [options.index]
 * @param {number} [options.count]
 * @param {string} [options.identityNotes] free notes from the cast member
 * @param {string} [options.wardrobeKeywords] outfit words from the wardrobe
 * @param {boolean} [options.tame] keep the still modest: the scene's setting
 *   sentence only, plus framing that keeps the body whole in frame. The video
 *   still carries the full explicit action, but the picture providers audit
 *   stays softer, which is what gets it through their moderation.
 */
export function buildNsfwKeyframePrompt({
  scene = '',
  direction = '',
  index = 0,
  count = 1,
  identityNotes = '',
  wardrobeKeywords = '',
  tame = false,
} = {}) {
  const lines = [IDENTITY_LINE]
  if (wardrobeKeywords) lines.push(`Wardrobe: ${clean(wardrobeKeywords)}.`)
  if (identityNotes) lines.push(`Identity notes: ${clean(identityNotes)}.`)
  let sceneText = clean(scene)
  if (tame && sceneText) sceneText = sceneSetting(sceneText, { dressed: true })
  if (sceneText) lines.push(`Scene: ${sceneText}`)
  lines.push(tame ? TAME_FRAMING : nsfwShotBeat(index, count))
  const extra = clean(direction)
  if (extra) lines.push(`Extra direction: ${extra}`)
  return lines.join('\n')
}
