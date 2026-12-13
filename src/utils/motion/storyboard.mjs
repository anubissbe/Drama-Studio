// Motion Studio storyboard: hand edits to an AI scene plan before approval.
// Pure data only. Every helper takes the plan in ref form (e1, e2… as the
// workspace shows it), applies one edit and runs the result back through
// normalizePlan, so refs stay valid and the plan keeps the same shape the
// AI path produces. Bad input throws with a message the UI can show.

import { normalizePlan } from './contracts.mjs'

/** Roles a storyboard shot may use: pictures only, never audio. */
export const SHOT_ROLES = ['footage', 'image']

/** Inventory items a shot may be swapped for. */
export function shotChoices(inventory = []) {
  return inventory.filter((item) => SHOT_ROLES.includes(item.role) && (item.type === 'video' || item.type === 'image'))
}

/**
 * What to draw for an element: an image's own URL, a video's poster, or
 * nothing (the UI then shows the role icon).
 */
export function shotThumbnail(asset) {
  if (!asset) return { kind: 'none', url: null }
  if (asset.type === 'image' && asset.url) return { kind: 'image', url: String(asset.url) }
  if (asset.type === 'video' && asset.poster?.url) return { kind: 'video', url: String(asset.poster.url) }
  return { kind: 'none', url: null }
}

const cloneScenes = (plan) => (Array.isArray(plan?.scenes) ? plan.scenes : []).map((scene) => ({
  ...scene,
  shots: (Array.isArray(scene?.shots) ? scene.shots : []).map((shot) => ({ ...shot })),
}))

const sceneAt = (scenes, sceneIndex) => {
  const scene = Number.isInteger(sceneIndex) ? scenes[sceneIndex] : undefined
  if (!scene) throw new Error('That scene is no longer in the plan.')
  return scene
}

const shotAt = (scene, shotIndex) => {
  if (!Number.isInteger(shotIndex) || shotIndex < 0 || shotIndex >= scene.shots.length) throw new Error('That shot is no longer in the scene.')
  return shotIndex
}

const rebuild = (plan, scenes, inventory) => normalizePlan({ title: plan?.title, logline: plan?.logline, scenes }, inventory)

/** Put another footage or image element in a shot's place (fills a "Needs" shot too). */
export function swapShot(plan, inventory, sceneIndex, shotIndex, ref) {
  const scenes = cloneScenes(plan)
  const scene = sceneAt(scenes, sceneIndex)
  shotAt(scene, shotIndex)
  const item = shotChoices(inventory).find((choice) => choice.ref === ref)
  if (!item) throw new Error('Pick a video or image from the ticked elements.')
  const old = scene.shots[shotIndex]
  scene.shots[shotIndex] = { ref: item.ref, note: old.note || old.need || '' }
  return rebuild(plan, scenes, inventory)
}

/** Remove a shot. A scene left with no shots and no overlay text is dropped. */
export function removeShot(plan, inventory, sceneIndex, shotIndex) {
  const scenes = cloneScenes(plan)
  const scene = sceneAt(scenes, sceneIndex)
  shotAt(scene, shotIndex)
  scene.shots.splice(shotIndex, 1)
  return rebuild(plan, scenes, inventory)
}

/** Move a shot to another place within the same scene. */
export function moveShot(plan, inventory, sceneIndex, fromIndex, toIndex) {
  const scenes = cloneScenes(plan)
  const scene = sceneAt(scenes, sceneIndex)
  shotAt(scene, fromIndex)
  shotAt(scene, toIndex)
  const [shot] = scene.shots.splice(fromIndex, 1)
  scene.shots.splice(toIndex, 0, shot)
  return rebuild(plan, scenes, inventory)
}

/** Set a scene's length in seconds (normalizePlan keeps it within 1–600). */
export function setSceneSeconds(plan, inventory, sceneIndex, seconds) {
  const value = typeof seconds === 'string' && !seconds.trim() ? NaN : Number(seconds)
  if (!Number.isFinite(value) || value <= 0) throw new Error('Enter a length in seconds.')
  const scenes = cloneScenes(plan)
  sceneAt(scenes, sceneIndex).seconds = value
  return rebuild(plan, scenes, inventory)
}

/** Set (or clear) the text shown over a scene. */
export function setSceneOverlay(plan, inventory, sceneIndex, text) {
  const scenes = cloneScenes(plan)
  sceneAt(scenes, sceneIndex).overlay = String(text ?? '')
  return rebuild(plan, scenes, inventory)
}
