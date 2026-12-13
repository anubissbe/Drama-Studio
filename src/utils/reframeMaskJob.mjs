/**
 * Auto-reframe, ComfyUI path: plan and read the bundled SAM3 mask workflow
 * (public/workflows/mask_generation_text_prompt.json) for subject tracking.
 *
 * The clip's source range is cut to its own file first (FFmpeg in main), so
 * mask frame i is at source time `startSeconds + i / rate`. The loader's
 * force_rate keeps SAM3 to a few frames per second instead of every frame.
 * Pure helpers only; services/autoReframe.js does the I/O.
 */

export const REFRAME_MASK_WORKFLOW_ID = 'mask-gen'
export const REFRAME_MASK_MAX_FRAMES = 240
export const REFRAME_MASK_MAX_RATE = 2
export const DEFAULT_REFRAME_SUBJECT = 'person'

/** Frames per second to ask SAM3 for: 2/s, fewer for long clips (≤ 240 frames). */
export function planMaskSampling(durationSeconds) {
  const duration = Math.max(0.001, Number(durationSeconds) || 0)
  const rate = Math.min(REFRAME_MASK_MAX_RATE, REFRAME_MASK_MAX_FRAMES / duration)
  const roundedRate = Math.max(0.05, Math.round(rate * 1000) / 1000)
  const frameLoadCap = Math.max(1, Math.min(REFRAME_MASK_MAX_FRAMES, Math.ceil(duration * roundedRate) + 1))
  return { rate: roundedRate, frameLoadCap }
}

/**
 * Add the sampling rate to a mask workflow already prepared by
 * modifyMaskWorkflow (services/comfyui.js). Only the VHS video loader takes
 * these inputs; a still-image loader is left alone.
 */
export function applyMaskSampling(workflow, { rate, frameLoadCap }) {
  const next = JSON.parse(JSON.stringify(workflow || {}))
  const loader = next['8']
  if (loader?.class_type === 'VHS_LoadVideo' && loader.inputs) {
    loader.inputs.force_rate = rate
    loader.inputs.frame_load_cap = frameLoadCap
    loader.inputs.skip_first_frames = 0
    loader.inputs.select_every_nth = 1
  }
  return next
}

/** ComfyUI history entry → error text, or null when it did not fail. */
export function getMaskJobError(entry) {
  if (String(entry?.status?.status_str || '').toLowerCase() !== 'error') return null
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : []
  const detail = messages
    .filter((message) => Array.isArray(message) && message[0] === 'execution_error')
    .map((message) => message?.[1]?.exception_message || '')
    .filter(Boolean)
    .join('; ')
  return detail || 'ComfyUI reported an error while finding the subject.'
}

/**
 * Mask images saved by the workflow (node 5, else any image output with our
 * prefix), in batch order.
 */
export function getMaskJobImages(entry, outputPrefix = '') {
  const outputs = entry?.outputs || {}
  const pick = (images) => (Array.isArray(images) ? images : [])
    .filter((image) => image?.filename && (!outputPrefix || String(image.filename).startsWith(outputPrefix)))
  const primary = pick(outputs['5']?.images)
  if (primary.length > 0) return primary
  for (const nodeOutput of Object.values(outputs)) {
    const images = pick(nodeOutput?.images)
    if (images.length > 0) return images
  }
  return []
}

/** Source time of each mask frame. */
export function timeMaskFrames(images, { startSeconds = 0, rate = REFRAME_MASK_MAX_RATE } = {}) {
  const safeRate = Number(rate) > 0 ? Number(rate) : REFRAME_MASK_MAX_RATE
  return (Array.isArray(images) ? images : []).map((image, index) => ({
    ...image,
    time: Math.round((Number(startSeconds) + index / safeRate) * 10000) / 10000,
  }))
}

/**
 * Luma grid from RGBA pixels (ImageData.data), for findMaskBlobs. The mask
 * PNG is white subject on black.
 */
export function rgbaToLumaGrid({ width, height, data }) {
  const w = Math.floor(Number(width) || 0)
  const h = Math.floor(Number(height) || 0)
  const luma = new Uint8Array(w * h)
  if (!data || data.length < w * h * 4) return { width: w, height: h, data: luma }
  for (let i = 0; i < w * h; i += 1) {
    const r = data[i * 4]
    const g = data[i * 4 + 1]
    const b = data[i * 4 + 2]
    luma[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b)
  }
  return { width: w, height: h, data: luma }
}
