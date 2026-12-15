// Storyboard for the Adult Scene flow.
//
// A chain of segments that all share one prompt is one continuous take: fine
// for a slow scene, flat for anything with a beat. Real short films are built
// from shots — a wide that places the bodies, mediums that carry the action,
// details and closes that cut in. This module writes that shot list: one
// prompt per shot, each with its own framing and camera, which is also the
// direction line the opening still of that shot is built from.
//
// Pure module: no imports, no DOM, so node --test can load it directly.

const clean = (value) => String(value || '').replace(/\s+/g, ' ').trim().replace(/[.\s]+$/, '')

export const NSFW_STORYBOARD_LIMITS = Object.freeze({ min: 2, max: 12 })

// Framing beats, in shooting order. `position` is where in the list the beat
// sits (0 = first shot, 1 = last), so a two-shot storyboard gets the wide and
// the close instead of the middle beats.
const BEATS = Object.freeze([
  { position: 0, size: 'Wide establishing shot', camera: 'static camera, the whole room in frame', note: 'place the bodies in the room and show the whole set-up' },
  { position: 0.22, size: 'Medium shot', camera: 'slow push in', note: 'the action begins, waist up' },
  { position: 0.42, size: 'Medium close-up', camera: 'gentle pan with the movement', note: 'hands and torso, the pace picks up' },
  { position: 0.6, size: 'Close-up', camera: 'handheld, following the movement', note: 'skin, contact and breath, faces at the edge of frame' },
  { position: 0.78, size: 'Detail shot', camera: 'locked off, shallow focus', note: 'one detail filling the frame' },
  { position: 0.9, size: 'Close-up on the face', camera: 'slow drift, eyes in focus', note: 'the reaction, mouth and eyes' },
  { position: 1, size: 'Wide closing shot', camera: 'slight pull back, static', note: 'the settle afterwards, both bodies in the room again' },
])

export function clampStoryboardCount(count, fallback = 6) {
  const wanted = Math.round(Number(count))
  const base = Number.isFinite(wanted) && wanted > 0 ? wanted : fallback
  return Math.max(NSFW_STORYBOARD_LIMITS.min, Math.min(NSFW_STORYBOARD_LIMITS.max, base))
}

/** The beat for shot `index` of `count`: evenly spread over the list, so the
 * first shot is always the wide and the last always the settle. */
export function storyboardBeat(index = 0, count = 1) {
  const total = Math.max(1, Math.floor(Number(count) || 1))
  if (total === 1) return BEATS[1]
  const position = Math.min(1, Math.max(0, Number(index) || 0) / (total - 1))
  return BEATS.reduce((best, beat) => (
    Math.abs(beat.position - position) < Math.abs(best.position - position) ? beat : best
  ), BEATS[0])
}

/**
 * One shot line: framing, camera, the beat, then the scene itself.
 * The creator's own direction rides along on every shot.
 */
export function buildStoryboardShot({ index = 0, count = 1, scene = '', direction = '' } = {}) {
  const beat = storyboardBeat(index, count)
  const sceneText = clean(scene)
  const extra = clean(direction)
  const parts = [`${beat.size}. ${beat.camera}. ${beat.note}`]
  if (sceneText) parts.push(`Scene: ${sceneText}`)
  if (extra) parts.push(`Direction: ${extra}`)
  return `${parts.join('. ')}.`
}

/**
 * The whole board.
 * @param {object} options
 * @param {string} [options.scene]      the template's scene text
 * @param {string} [options.direction]  the creator's own direction
 * @param {number} [options.count]      how many shots; clamped to the limits
 * @param {string} [options.wardrobe]   wardrobe words, kept on the still side only
 */
export function buildNsfwStoryboard({ scene = '', direction = '', count = 6, wardrobe = '' } = {}) {
  const total = clampStoryboardCount(count)
  const wardrobeText = clean(wardrobe)
  const shots = Array.from({ length: total }, (_, index) => {
    const beat = storyboardBeat(index, total)
    return {
      index,
      label: `${index + 1}. ${beat.size}`,
      framing: `${beat.size}. ${beat.camera}`,
      note: beat.note,
      prompt: buildStoryboardShot({ index, count: total, scene, direction }),
      keyframeNote: wardrobeText ? `Wardrobe: ${wardrobeText}.` : '',
    }
  })
  return { count: total, shots }
}

/** Patches a shot line after the board was built (the creator edited it). */
export function updateStoryboardShot(shots = [], index = 0, prompt = '') {
  const list = Array.isArray(shots) ? [...shots] : []
  const position = Math.floor(Number(index) || 0)
  if (!list[position]) return list
  list[position] = { ...list[position], prompt: String(prompt ?? '') }
  return list
}

/** The prompts the runner needs, in order, or [] when the board is empty. */
export function storyboardPrompts(shots = []) {
  return (Array.isArray(shots) ? shots : []).map((shot) => clean(shot?.prompt)).filter(Boolean)
}
