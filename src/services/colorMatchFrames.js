// Renderer side of shot color match: grab one small frame per clip and hand
// the pixels to the pure solver in utils/colorMatch.mjs. Local only — no
// ComfyUI, no network, no IPC: frames are decoded the same way the timeline
// still-capture does it (utils/captureTimelineFrame.js).

import useAssetsStore from '../stores/assetsStore'
import { loadClipSourceAtTime } from '../utils/captureTimelineFrame'
import { getRenderAdjustments } from '../utils/clipBypass'
import { getAnimatedAdjustmentSettings } from '../utils/keyframes'
import {
  COLOR_MATCH_MAX_SAMPLES,
  getColorMatchSampleTime,
  matchClipsToReference,
  samplePixels,
} from '../utils/colorMatch.mjs'

const SAMPLE_WIDTH = 96

async function sampleClipFrame(clip, playhead) {
  const asset = useAssetsStore.getState().getAssetById?.(clip.assetId)
  if (!asset?.url) throw new Error(`"${clip.name || 'A clip'}" has no media to sample.`)
  const time = getColorMatchSampleTime(clip, playhead)
  const loaded = await loadClipSourceAtTime(clip, asset, time)
  if (!loaded?.element) throw new Error(`Could not read a frame from "${clip.name || 'a clip'}".`)
  try {
    const sourceWidth = loaded.width || SAMPLE_WIDTH
    const sourceHeight = loaded.height || SAMPLE_WIDTH
    const width = Math.max(1, Math.min(SAMPLE_WIDTH, sourceWidth))
    const height = Math.max(1, Math.round((width * sourceHeight) / sourceWidth))
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    ctx.drawImage(loaded.element, 0, 0, width, height)
    const image = ctx.getImageData(0, 0, width, height)
    return { pixels: samplePixels(image, { maxSamples: COLOR_MATCH_MAX_SAMPLES }), time }
  } finally {
    loaded.cleanup?.()
  }
}

const nextFrame = () => new Promise((resolve) => setTimeout(resolve, 0))

/**
 * Sample the reference (as graded on screen, LUT excluded) and every target
 * (as shot), then solve each target. Returns
 * { ok, error?, matches: [{ clipId, ok, updates, error? }] } — nothing is
 * written; pass the matches to timelineStore.applyColorMatch.
 */
export async function computeColorMatches({ referenceClip, targetClips, playhead, strength = 1, onProgress } = {}) {
  if (!referenceClip) return { ok: false, error: 'Pick a reference shot first.', matches: [] }
  if (!targetClips?.length) return { ok: false, error: 'Select the clips to match first.', matches: [] }
  let reference
  try {
    const sampled = await sampleClipFrame(referenceClip, playhead)
    reference = { pixels: sampled.pixels, settings: getRenderAdjustments(referenceClip, sampled.time - (referenceClip.startTime || 0)) }
  } catch (error) {
    return { ok: false, error: error?.message || 'Could not read the reference frame.', matches: [] }
  }
  const matches = []
  for (let index = 0; index < targetClips.length; index += 1) {
    const clip = targetClips[index]
    onProgress?.(index, targetClips.length)
    await nextFrame()
    try {
      const sampled = await sampleClipFrame(clip, playhead)
      // Model the target with any keyframed controls the match does not write
      // at their sampled values (matched controls that are keyframed are
      // refused by the store anyway).
      const settings = getAnimatedAdjustmentSettings(clip, sampled.time - (clip.startTime || 0)) || clip.adjustments || {}
      const result = matchClipsToReference({ reference, targets: [{ clipId: clip.id, pixels: sampled.pixels, settings }], strength })
      if (!result.ok) return { ok: false, error: result.error, matches: [] }
      matches.push({ ...result.matches[0], baseAdjustments: clip.adjustments })
    } catch (error) {
      matches.push({ clipId: clip.id, ok: false, error: error?.message || 'Could not read a frame.', updates: {} })
    }
  }
  onProgress?.(targetClips.length, targetClips.length)
  return { ok: true, matches }
}
