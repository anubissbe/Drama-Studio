/**
 * Auto-reframe: turn a per-frame subject position into a smooth camera path
 * and then into editable position keyframes on a clip's transform.
 *
 * Pure module (no stores, no DOM) so every step is testable with node --test.
 * Coordinates are normalized to the source picture as it is displayed
 * (0..1, rotation metadata already applied): x = 0 is the left edge, y = 0
 * the top. Times are seconds in the clip's SOURCE media unless a name says
 * "clip time" (seconds from the clip's start on the timeline).
 *
 * Pipeline:
 *   analysis (SAM3 masks or the motion/saliency fallback) → samples + cuts
 *   → smoothSubjectTrack (moving average, dead zone, max pan speed, reset at
 *     scene cuts) → buildReframeKeyframes (positionX/positionY keyframes)
 *   → or, for "Follow subject" exports, getFollowSubjectRect per frame.
 */

export const REFRAME_TRACK_VERSION = 1

export const REFRAME_DEFAULTS = Object.freeze({
  // Keyframe spacing on the timeline, in seconds.
  keyframeInterval: 0.5,
  // Moving-average window, in seconds.
  smoothingSeconds: 1,
  // Fastest the virtual camera may pan, in source widths/heights per second.
  maxPanSpeed: 0.3,
  // The camera holds while the subject stays this close to the current
  // framing center (fraction of the source width/height).
  deadZone: 0.04,
  // Clips shorter than this get one static framing instead of keyframes.
  minClipSeconds: 1,
  // Mean absolute luma change (0..1) between analysis frames that counts as
  // a scene cut in the motion fallback.
  sceneCutThreshold: 0.2,
  // Mask blobs smaller than this fraction of the frame are ignored.
  minBlobArea: 0.002,
})

const EPSILON = 1e-6

const clamp = (value, min, max) => Math.min(max, Math.max(min, value))
const clamp01 = (value) => clamp(value, 0, 1)
const finite = (value) => typeof value === 'number' && Number.isFinite(value)
const round = (value, digits = 3) => {
  const factor = 10 ** digits
  return Math.round(value * factor) / factor
}

/**
 * Clean analysis samples: finite times, sorted, coordinates clamped to 0..1.
 * A sample without a usable position keeps x/y = null ("subject not seen").
 *
 * @param {Array<{time:number,x?:number|null,y?:number|null,confidence?:number}>} samples
 */
export function normalizeSubjectSamples(samples) {
  if (!Array.isArray(samples)) return []
  return samples
    .filter((sample) => sample && finite(Number(sample.time)))
    .map((sample) => {
      const x = Number(sample.x)
      const y = Number(sample.y)
      const seen = sample.x !== null && sample.y !== null && sample.x !== undefined && sample.y !== undefined && finite(x) && finite(y)
      const confidence = finite(Number(sample.confidence)) ? clamp01(Number(sample.confidence)) : 1
      return {
        time: Number(sample.time),
        x: seen ? clamp01(x) : null,
        y: seen ? clamp01(y) : null,
        confidence: seen ? confidence : 0,
      }
    })
    .sort((a, b) => a.time - b.time)
}

/** Sorted, de-duplicated finite cut times. */
export function normalizeCuts(cuts) {
  if (!Array.isArray(cuts)) return []
  const sorted = cuts.map(Number).filter(finite).sort((a, b) => a - b)
  return sorted.filter((value, index) => index === 0 || value - sorted[index - 1] > EPSILON)
}

/** Index of the shot (between scene cuts) that `time` falls in. */
export function getSegmentIndex(time, cuts = []) {
  let index = 0
  for (const cut of cuts) {
    if (time + EPSILON >= cut) index += 1
    else break
  }
  return index
}

function fillMissing(points) {
  const filled = points.map((point) => ({ ...point }))
  let last = null
  for (const point of filled) {
    if (point.x === null) {
      if (last) { point.x = last.x; point.y = last.y }
    } else {
      last = point
    }
  }
  let next = null
  for (let index = filled.length - 1; index >= 0; index -= 1) {
    const point = filled[index]
    if (point.x === null) {
      if (next) { point.x = next.x; point.y = next.y }
    } else {
      next = point
    }
  }
  for (const point of filled) {
    if (point.x === null) { point.x = 0.5; point.y = 0.5 }
  }
  return filled
}

function movingAverage(points, windowSeconds) {
  const half = Math.max(0, windowSeconds) / 2
  if (half <= 0 || points.length < 2) return points.map((point) => ({ ...point }))
  return points.map((point) => {
    let sumX = 0
    let sumY = 0
    let weight = 0
    for (const other of points) {
      if (Math.abs(other.time - point.time) > half + EPSILON) continue
      // Seen samples count fully; filled-in gaps count a little so a brief
      // miss does not yank the average toward the held value.
      const w = other.confidence > 0 ? Math.max(0.05, other.confidence) : 0.05
      sumX += other.x * w
      sumY += other.y * w
      weight += w
    }
    return weight > 0 ? { ...point, x: sumX / weight, y: sumY / weight } : { ...point }
  })
}

function followAxis(camera, target, deadZone, maxStep) {
  const delta = target - camera
  if (Math.abs(delta) <= deadZone) return camera
  // Move just enough to bring the subject back to the dead-zone edge, no
  // faster than the pan-speed limit.
  const wanted = delta - Math.sign(delta) * deadZone
  return camera + clamp(wanted, -maxStep, maxStep)
}

/**
 * Smooth a subject track into a camera path. Each shot (span between scene
 * cuts) is smoothed on its own: the camera starts on the subject at the
 * first sample after a cut instead of panning across the cut.
 *
 * @param {Array} samples - analysis samples (see normalizeSubjectSamples)
 * @param {object} [options]
 * @param {number[]} [options.cuts] - scene-cut times (source seconds)
 * @param {number} [options.smoothingSeconds]
 * @param {number} [options.maxPanSpeed]
 * @param {number} [options.deadZone]
 * @returns {{ points: Array<{time:number,x:number,y:number,segment:number}>, cuts: number[] }}
 */
export function smoothSubjectTrack(samples, options = {}) {
  const {
    cuts: rawCuts = [],
    smoothingSeconds = REFRAME_DEFAULTS.smoothingSeconds,
    maxPanSpeed = REFRAME_DEFAULTS.maxPanSpeed,
    deadZone = REFRAME_DEFAULTS.deadZone,
  } = options
  const cuts = normalizeCuts(rawCuts)
  const normalized = normalizeSubjectSamples(samples)
  if (normalized.length === 0) return { points: [], cuts }

  const segments = new Map()
  for (const sample of normalized) {
    const segment = getSegmentIndex(sample.time, cuts)
    if (!segments.has(segment)) segments.set(segment, [])
    segments.get(segment).push(sample)
  }

  const points = []
  for (const [segment, segmentSamples] of [...segments.entries()].sort((a, b) => a[0] - b[0])) {
    const averaged = movingAverage(fillMissing(segmentSamples), smoothingSeconds)
    let cameraX = averaged[0].x
    let cameraY = averaged[0].y
    let previousTime = averaged[0].time
    averaged.forEach((point, index) => {
      if (index > 0) {
        const dt = Math.max(0, point.time - previousTime)
        const maxStep = Math.max(0, maxPanSpeed) * dt
        cameraX = followAxis(cameraX, point.x, deadZone, maxStep)
        cameraY = followAxis(cameraY, point.y, deadZone, maxStep)
        previousTime = point.time
      }
      points.push({ time: point.time, x: clamp01(cameraX), y: clamp01(cameraY), segment })
    })
  }
  return { points, cuts }
}

/**
 * Camera center at a source time. Interpolates only inside one shot: on the
 * far side of a scene cut it holds the nearest point of the right shot.
 */
export function sampleTrackAt(track, time) {
  const points = Array.isArray(track?.points) ? track.points : []
  if (points.length === 0) return { x: 0.5, y: 0.5 }
  const cuts = normalizeCuts(track?.cuts)
  const segment = getSegmentIndex(time, cuts)
  let shot = points.filter((point) => (finite(point.segment) ? point.segment : getSegmentIndex(point.time, cuts)) === segment)
  if (shot.length === 0) {
    // No analysis sample landed in this shot (very short shot): use the
    // closest point in time.
    shot = [points.reduce((best, point) => (Math.abs(point.time - time) < Math.abs(best.time - time) ? point : best), points[0])]
  }
  if (time <= shot[0].time) return { x: shot[0].x, y: shot[0].y }
  const last = shot[shot.length - 1]
  if (time >= last.time) return { x: last.x, y: last.y }
  for (let index = 0; index < shot.length - 1; index += 1) {
    const a = shot[index]
    const b = shot[index + 1]
    if (time >= a.time && time <= b.time) {
      const span = b.time - a.time
      const t = span > EPSILON ? (time - a.time) / span : 0
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
    }
  }
  return { x: last.x, y: last.y }
}

/**
 * Geometry of a source filling a frame of another aspect. The editor first
 * fits the source inside the frame (letterbox); `fillScale` is the uniform
 * clip scale (1 = 100 %) that makes it cover the frame instead.
 */
export function getFillGeometry({ sourceWidth, sourceHeight, frameWidth, frameHeight }) {
  const sw = Math.max(1, Number(sourceWidth) || 1)
  const sh = Math.max(1, Number(sourceHeight) || 1)
  const fw = Math.max(1, Number(frameWidth) || 1)
  const fh = Math.max(1, Number(frameHeight) || 1)
  const fit = Math.min(fw / sw, fh / sh)
  const fitWidth = sw * fit
  const fitHeight = sh * fit
  const fillScale = Math.max(fw / fitWidth, fh / fitHeight)
  return {
    frameWidth: fw,
    frameHeight: fh,
    fitWidth,
    fitHeight,
    fitX: (fw - fitWidth) / 2,
    fitY: (fh - fitHeight) / 2,
    fillScale,
    // Visible share of the source along each axis once it fills the frame.
    windowWidth: Math.min(1, fw / (fitWidth * fillScale)),
    windowHeight: Math.min(1, fh / (fitHeight * fillScale)),
  }
}

/** Do the source and frame aspect ratios differ enough to need reframing? */
export function aspectDiffers({ sourceWidth, sourceHeight, frameWidth, frameHeight }, tolerance = 0.02) {
  const sourceAspect = (Number(sourceWidth) || 0) / (Number(sourceHeight) || 1)
  const frameAspect = (Number(frameWidth) || 0) / (Number(frameHeight) || 1)
  if (!(sourceAspect > 0) || !(frameAspect > 0)) return false
  return Math.abs(Math.log(sourceAspect / frameAspect)) > tolerance
}

/**
 * The part of the source that stays visible when the frame follows `center`,
 * in normalized source coordinates. The window never leaves the picture.
 */
export function computeCropWindow({ sourceWidth, sourceHeight, frameWidth, frameHeight, center }) {
  const geometry = getFillGeometry({ sourceWidth, sourceHeight, frameWidth, frameHeight })
  const width = geometry.windowWidth
  const height = geometry.windowHeight
  const cx = clamp(finite(center?.x) ? center.x : 0.5, width / 2, 1 - width / 2)
  const cy = clamp(finite(center?.y) ? center.y : 0.5, height / 2, 1 - height / 2)
  return { x: cx - width / 2, y: cy - height / 2, width, height, centerX: cx, centerY: cy }
}

/**
 * Clip transform values that fill the frame and put `center` in the middle
 * (as far as the picture edges allow). Matches applyClipTransform in
 * services/exporter.js: scale happens around the anchor point.
 *
 * @returns {{ scale:number, positionX:number, positionY:number }} scale in %, positions in timeline px
 */
export function computeReframeTransform({ sourceWidth, sourceHeight, frameWidth, frameHeight, center, scale = null, anchorX = 50, anchorY = 50, flipH = false, flipV = false }) {
  const geometry = getFillGeometry({ sourceWidth, sourceHeight, frameWidth, frameHeight })
  const s = Math.max(geometry.fillScale, finite(scale) && scale > 0 ? scale : 0)
  const scaledWidth = geometry.fitWidth * s
  const scaledHeight = geometry.fitHeight * s
  const windowWidth = Math.min(1, geometry.frameWidth / scaledWidth)
  const windowHeight = Math.min(1, geometry.frameHeight / scaledHeight)
  let cx = clamp(finite(center?.x) ? center.x : 0.5, windowWidth / 2, 1 - windowWidth / 2)
  let cy = clamp(finite(center?.y) ? center.y : 0.5, windowHeight / 2, 1 - windowHeight / 2)
  if (flipH) cx = 1 - cx
  if (flipV) cy = 1 - cy
  const anchorPxX = geometry.fitWidth * ((finite(anchorX) ? anchorX : 50) / 100)
  const anchorPxY = geometry.fitHeight * ((finite(anchorY) ? anchorY : 50) / 100)
  // Left edge of the scaled picture = fitX + positionX + anchorPx * (1 - s);
  // we want it at frameWidth / 2 - cx * scaledWidth.
  const positionX = geometry.frameWidth / 2 - cx * scaledWidth - geometry.fitX - anchorPxX * (1 - s)
  const positionY = geometry.frameHeight / 2 - cy * scaledHeight - geometry.fitY - anchorPxY * (1 - s)
  return { scale: round(s * 100, 3), positionX: round(positionX, 2), positionY: round(positionY, 2) }
}

function median(values) {
  if (values.length === 0) return 0.5
  const sorted = [...values].sort((a, b) => a - b)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
}

function findCutBetween(t0, t1, sourceTimeAt, cuts) {
  const s0 = getSegmentIndex(sourceTimeAt(t0), cuts)
  let lo = t0
  let hi = t1
  for (let i = 0; i < 30 && hi - lo > 1e-4; i += 1) {
    const mid = (lo + hi) / 2
    if (getSegmentIndex(sourceTimeAt(mid), cuts) === s0) lo = mid
    else hi = mid
  }
  return hi
}

function assignEasing(frames) {
  const stationary = (a, b) => !a || !b || Math.abs(a.value - b.value) < 0.5
  return frames.map((frame, index) => {
    if (frame.easing === 'hold') return frame
    const next = frames[index + 1]
    const previous = frames[index - 1]
    const afterNext = frames[index + 2]
    if (!next) return { ...frame, easing: 'linear' }
    // Ease where the camera starts or stops; keep steady pans linear so the
    // camera does not stutter at every keyframe.
    const startsOrStops = stationary(previous, frame) || stationary(next, afterNext) || previous?.easing === 'hold'
    return { ...frame, easing: startsOrStops ? 'easeInOut' : 'linear' }
  })
}

function collapseStationary(frames) {
  if (frames.length <= 2) return frames
  const kept = [frames[0]]
  for (let index = 1; index < frames.length - 1; index += 1) {
    const previous = kept[kept.length - 1]
    const frame = frames[index]
    const next = frames[index + 1]
    const flat = Math.abs(previous.value - frame.value) < 0.5 && Math.abs(frame.value - next.value) < 0.5
    if (flat && previous.easing !== 'hold' && frame.easing !== 'hold') continue
    kept.push(frame)
  }
  kept.push(frames[frames.length - 1])
  return kept
}

/**
 * Turn a smoothed camera path into clip keyframes.
 *
 * @param {object} options
 * @param {{points:Array,cuts:number[]}} options.track - from smoothSubjectTrack
 * @param {number} options.clipDuration - clip length on the timeline (s)
 * @param {(clipTime:number)=>number} [options.sourceTimeAt] - clip time → source time (speed, trim, reverse)
 * @param {number} options.sourceWidth - displayed source width
 * @param {number} options.sourceHeight
 * @param {number} options.frameWidth - timeline width
 * @param {number} options.frameHeight
 * @param {object} [options.transform] - the clip's current transform (anchor, flip, scale)
 * @param {number} [options.interval]
 * @param {number} [options.fps] - timeline fps, for the one-frame hold before a cut
 * @returns {{ transform: object, keyframes: { positionX?: Array, positionY?: Array }, isStatic: boolean, keyframeCount: number }}
 */
export function buildReframeKeyframes({
  track,
  clipDuration,
  sourceTimeAt = (clipTime) => clipTime,
  sourceWidth,
  sourceHeight,
  frameWidth,
  frameHeight,
  transform = {},
  interval = REFRAME_DEFAULTS.keyframeInterval,
  fps = 30,
  minClipSeconds = REFRAME_DEFAULTS.minClipSeconds,
}) {
  const duration = Math.max(0, Number(clipDuration) || 0)
  const cuts = normalizeCuts(track?.cuts)
  const userScale = Math.min(Number(transform?.scaleX) || 100, Number(transform?.scaleY) || 100) / 100
  const placement = (center) => computeReframeTransform({
    sourceWidth, sourceHeight, frameWidth, frameHeight, center,
    scale: userScale,
    anchorX: transform?.anchorX ?? 50,
    anchorY: transform?.anchorY ?? 50,
    flipH: !!transform?.flipH,
    flipV: !!transform?.flipV,
  })
  const base = placement({ x: 0.5, y: 0.5 })
  const scaleValues = { scaleX: base.scale, scaleY: base.scale }

  if (duration < minClipSeconds || !(track?.points?.length > 0)) {
    // Too short to pan usefully: one framing on the median subject position.
    const startSource = sourceTimeAt(0)
    const endSource = sourceTimeAt(duration)
    const lo = Math.min(startSource, endSource) - EPSILON
    const hi = Math.max(startSource, endSource) + EPSILON
    const inside = (track?.points || []).filter((point) => point.time >= lo && point.time <= hi)
    const pool = inside.length > 0 ? inside : (track?.points || [])
    const center = pool.length > 0
      ? { x: median(pool.map((point) => point.x)), y: median(pool.map((point) => point.y)) }
      : { x: 0.5, y: 0.5 }
    const value = placement(center)
    return {
      transform: { ...scaleValues, positionX: value.positionX, positionY: value.positionY },
      keyframes: {},
      isStatic: true,
      keyframeCount: 0,
    }
  }

  const step = Math.max(0.1, Number(interval) || REFRAME_DEFAULTS.keyframeInterval)
  const times = []
  for (let t = 0; t < duration - EPSILON; t += step) times.push(round(t, 4))
  times.push(round(duration, 4))

  const holdGap = Math.max(1 / Math.max(1, Number(fps) || 30), 0.02)
  const entries = []
  const push = (time, easing) => {
    const center = sampleTrackAt(track, sourceTimeAt(time))
    const value = placement(center)
    entries.push({ time: round(time, 4), x: value.positionX, y: value.positionY, easing })
  }
  for (let index = 0; index < times.length; index += 1) {
    const time = times[index]
    const next = times[index + 1]
    push(time, null)
    if (next === undefined || cuts.length === 0) continue
    const a = getSegmentIndex(sourceTimeAt(time), cuts)
    const b = getSegmentIndex(sourceTimeAt(next), cuts)
    if (a === b) continue
    // Scene cut between two keyframes: hold the old framing to the frame
    // before the cut, then jump.
    const cutTime = findCutBetween(time, next, sourceTimeAt, cuts)
    const holdTime = cutTime - holdGap
    if (holdTime > time + holdGap / 2) {
      const center = sampleTrackAt(track, sourceTimeAt(holdTime))
      const value = placement(center)
      entries.push({ time: round(holdTime, 4), x: value.positionX, y: value.positionY, easing: 'hold' })
    } else {
      entries[entries.length - 1].easing = 'hold'
    }
    if (next - cutTime > holdGap / 2) push(cutTime, null)
  }

  const axis = (key) => collapseStationary(assignEasing(entries.map((entry) => ({ time: entry.time, value: entry[key], easing: entry.easing }))))
    .map((frame) => ({ time: frame.time, value: frame.value, easing: frame.easing || 'linear' }))
  const keyframes = {}
  const nextTransform = { ...scaleValues }
  for (const [key, field] of [['positionX', 'x'], ['positionY', 'y']]) {
    const values = entries.map((entry) => entry[field])
    const moves = Math.max(...values) - Math.min(...values) >= 0.5
    if (moves) keyframes[key] = axis(field)
    else nextTransform[key] = values[0]
  }
  const keyframeCount = Object.values(keyframes).reduce((sum, list) => sum + list.length, 0)
  if (keyframeCount === 0) {
    return { transform: { ...nextTransform, positionX: entries[0].x, positionY: entries[0].y }, keyframes: {}, isStatic: true, keyframeCount: 0 }
  }
  // Keep the static value of a keyframed axis in sync with its first key.
  if (keyframes.positionX) nextTransform.positionX = keyframes.positionX[0].value
  if (keyframes.positionY) nextTransform.positionY = keyframes.positionY[0].value
  return { transform: nextTransform, keyframes, isStatic: false, keyframeCount }
}

// ---------------------------------------------------------------------------
// Analysis adapters
// ---------------------------------------------------------------------------

/**
 * Connected regions (4-neighbour) of a mask grid. `data` holds one value per
 * cell (0..255 or 0..1); cells at or above `threshold` are "subject".
 *
 * @returns {Array<{area:number,cx:number,cy:number,minX:number,minY:number,maxX:number,maxY:number}>}
 *          area is a fraction of the frame; coordinates are normalized.
 */
export function findMaskBlobs({ width, height, data }, { threshold = 128 } = {}) {
  const w = Math.max(0, Math.floor(Number(width) || 0))
  const h = Math.max(0, Math.floor(Number(height) || 0))
  if (!w || !h || !data || data.length < w * h) return []
  const on = new Uint8Array(w * h)
  for (let i = 0; i < w * h; i += 1) on[i] = Number(data[i]) >= threshold ? 1 : 0
  const seen = new Uint8Array(w * h)
  const blobs = []
  const stack = []
  for (let start = 0; start < w * h; start += 1) {
    if (!on[start] || seen[start]) continue
    seen[start] = 1
    stack.push(start)
    let count = 0
    let sumX = 0
    let sumY = 0
    let minX = w
    let minY = h
    let maxX = 0
    let maxY = 0
    while (stack.length) {
      const index = stack.pop()
      const x = index % w
      const y = (index - x) / w
      count += 1
      sumX += x
      sumY += y
      if (x < minX) minX = x
      if (y < minY) minY = y
      if (x > maxX) maxX = x
      if (y > maxY) maxY = y
      const neighbours = [
        x > 0 ? index - 1 : -1,
        x < w - 1 ? index + 1 : -1,
        y > 0 ? index - w : -1,
        y < h - 1 ? index + w : -1,
      ]
      for (const n of neighbours) {
        if (n >= 0 && on[n] && !seen[n]) { seen[n] = 1; stack.push(n) }
      }
    }
    blobs.push({
      area: count / (w * h),
      cx: (sumX / count + 0.5) / w,
      cy: (sumY / count + 0.5) / h,
      minX: minX / w,
      minY: minY / h,
      maxX: (maxX + 1) / w,
      maxY: (maxY + 1) / h,
    })
  }
  return blobs
}

/**
 * Several subjects: follow the largest, preferring the one near the
 * previous framing (or the frame center at the start).
 */
export function pickSubjectBlob(blobs, { previous = null, minArea = REFRAME_DEFAULTS.minBlobArea } = {}) {
  const candidates = (Array.isArray(blobs) ? blobs : []).filter((blob) => blob && blob.area >= minArea && finite(blob.cx) && finite(blob.cy))
  if (candidates.length === 0) return null
  const reference = previous && finite(previous.x) && finite(previous.y) ? previous : { x: 0.5, y: 0.5 }
  let best = null
  let bestScore = -Infinity
  for (const blob of candidates) {
    const distance = Math.hypot(blob.cx - reference.x, blob.cy - reference.y) / Math.SQRT2
    const score = blob.area * (1 - 0.6 * distance)
    if (score > bestScore) { bestScore = score; best = blob }
  }
  return best
}

/** Bounding boxes ({x,y,width,height}, normalized) → blobs for pickSubjectBlob. */
export function boxesToBlobs(boxes) {
  return (Array.isArray(boxes) ? boxes : [])
    .map((box) => ({ x: Number(box?.x), y: Number(box?.y), width: Number(box?.width), height: Number(box?.height) }))
    .filter((box) => [box.x, box.y, box.width, box.height].every(finite) && box.width > 0 && box.height > 0)
    .map((box) => ({
      area: box.width * box.height,
      cx: clamp01(box.x + box.width / 2),
      cy: clamp01(box.y + box.height / 2),
      minX: box.x,
      minY: box.y,
      maxX: box.x + box.width,
      maxY: box.y + box.height,
    }))
}

/**
 * SAM3 mask frames → subject samples. Each frame is
 * `{ time, grid: {width,height,data} }` (decoded mask image) or
 * `{ time, boxes: [...] }`. Frames without a subject give x/y = null so the
 * smoother holds the last framing.
 */
export function maskFramesToSamples(frames, options = {}) {
  const samples = []
  let previous = null
  for (const frame of Array.isArray(frames) ? frames : []) {
    if (!frame || !finite(Number(frame.time))) continue
    const blobs = frame.grid ? findMaskBlobs(frame.grid, options) : boxesToBlobs(frame.boxes)
    const blob = pickSubjectBlob(blobs, { previous, minArea: options.minArea })
    if (blob) {
      previous = { x: blob.cx, y: blob.cy }
      samples.push({ time: Number(frame.time), x: blob.cx, y: blob.cy, confidence: 1 })
    } else {
      samples.push({ time: Number(frame.time), x: null, y: null, confidence: 0 })
    }
  }
  return samples
}

/**
 * ComfyUI-free fallback: subject estimate from small grayscale frames
 * (FFmpeg `-pix_fmt gray`, one byte per pixel, frames back to back).
 * Motion between frames dominates; local contrast keeps a still subject in
 * view. A large jump in average picture change marks a scene cut, and the
 * motion term is skipped on that frame.
 *
 * @param {object} input
 * @param {Uint8Array|number[]} input.data
 * @param {number} input.width
 * @param {number} input.height
 * @param {number} input.fps - analysis frames per second
 * @param {number} [input.startTime] - source time of the first frame
 * @returns {{ samples: Array, cuts: number[] }}
 */
export function analyzeLumaFrames({ data, width, height, fps, startTime = 0 }, options = {}) {
  const { sceneCutThreshold = REFRAME_DEFAULTS.sceneCutThreshold, minArea = REFRAME_DEFAULTS.minBlobArea } = options
  const w = Math.floor(Number(width) || 0)
  const h = Math.floor(Number(height) || 0)
  const rate = Number(fps) > 0 ? Number(fps) : 1
  const frameSize = w * h
  if (!w || !h || !data || data.length < frameSize) return { samples: [], cuts: [] }
  const frameCount = Math.floor(data.length / frameSize)
  const samples = []
  const cuts = []
  const weights = new Float32Array(frameSize)
  const selected = new Uint8Array(frameSize)
  let previous = null
  let previousCenter = null
  for (let frame = 0; frame < frameCount; frame += 1) {
    const offset = frame * frameSize
    const time = Number(startTime) + frame / rate
    let mean = 0
    for (let i = 0; i < frameSize; i += 1) mean += data[offset + i]
    mean /= frameSize
    let diff = 0
    if (previous !== null) {
      for (let i = 0; i < frameSize; i += 1) diff += Math.abs(data[offset + i] - data[previous + i])
      diff /= frameSize * 255
    }
    const isCut = previous !== null && diff >= sceneCutThreshold
    if (isCut) { cuts.push(round(time, 4)); previousCenter = null }
    const useMotion = previous !== null && !isCut
    let total = 0
    let sumSq = 0
    for (let i = 0; i < frameSize; i += 1) {
      const value = data[offset + i]
      const motion = useMotion ? Math.abs(value - data[previous + i]) : 0
      const contrast = Math.abs(value - mean)
      const weight = motion * 1.5 + contrast * 0.35
      weights[i] = weight
      total += weight
      sumSq += weight * weight
    }
    const avg = total / frameSize
    const std = Math.sqrt(Math.max(0, sumSq / frameSize - avg * avg))
    if (avg < 1) {
      // Flat frame (black, fade): nothing to follow.
      samples.push({ time: round(time, 4), x: null, y: null, confidence: 0 })
      previous = offset
      continue
    }
    const cutoff = avg + std
    let count = 0
    for (let i = 0; i < frameSize; i += 1) {
      selected[i] = weights[i] >= cutoff ? 255 : 0
      if (selected[i]) count += 1
    }
    const blob = count > 0
      ? pickSubjectBlob(findMaskBlobs({ width: w, height: h, data: selected }), { previous: previousCenter, minArea })
      : null
    if (blob) {
      previousCenter = { x: blob.cx, y: blob.cy }
      samples.push({ time: round(time, 4), x: blob.cx, y: blob.cy, confidence: clamp01(std / (avg + EPSILON)) })
    } else {
      samples.push({ time: round(time, 4), x: null, y: null, confidence: 0 })
    }
    previous = offset
  }
  return { samples, cuts }
}

// ---------------------------------------------------------------------------
// Stored track + export
// ---------------------------------------------------------------------------

/**
 * Compact record saved on the clip (`clip.reframe`) so "Follow subject"
 * exports and later re-applies use the same smoothed path.
 */
export function createReframeRecord({ track, method, sourceWidth, sourceHeight, range, keyframed = false, prompt = '' }) {
  const points = (track?.points || []).map((point) => ({
    t: round(point.time, 3),
    x: round(point.x, 4),
    y: round(point.y, 4),
    s: point.segment || 0,
  }))
  return {
    version: REFRAME_TRACK_VERSION,
    method: method === 'subject-mask' ? 'subject-mask' : 'motion',
    prompt: method === 'subject-mask' ? String(prompt || '').slice(0, 120) : '',
    sourceWidth: Math.round(Number(sourceWidth) || 0),
    sourceHeight: Math.round(Number(sourceHeight) || 0),
    range: Array.isArray(range) ? range.map((value) => round(Number(value) || 0, 3)) : null,
    cuts: normalizeCuts(track?.cuts).map((value) => round(value, 3)),
    points,
    keyframed: Boolean(keyframed),
  }
}

/** Track back from a stored record, or null when the record is unusable. */
export function readReframeRecord(record) {
  if (!record || record.version !== REFRAME_TRACK_VERSION || !Array.isArray(record.points) || record.points.length === 0) return null
  const points = record.points
    .filter((point) => point && [point.t, point.x, point.y].every((value) => finite(Number(value))))
    .map((point) => ({ time: Number(point.t), x: clamp01(Number(point.x)), y: clamp01(Number(point.y)), segment: finite(Number(point.s)) ? Number(point.s) : 0 }))
    .sort((a, b) => a.time - b.time)
  if (points.length === 0) return null
  return { points, cuts: normalizeCuts(record.cuts) }
}

export const FOLLOW_SUBJECT_FRAMING_VALUES = Object.freeze(['follow', 'follow_subject', 'follow-subject'])

/** Is this export deliveryFraming value "Follow subject"? */
export function isFollowSubjectFraming(value) {
  return FOLLOW_SUBJECT_FRAMING_VALUES.includes(String(value || '').trim().toLowerCase())
}

/**
 * "Follow subject" delivery framing: move the clip's fill rectangle so the
 * subject sits in the middle of the export frame, never exposing an edge.
 * `rect` is the fill draw rect from getBaseDrawRect(..., 'fill').
 */
export function getFollowSubjectRect(rect, { track, sourceTime, canvasWidth, canvasHeight, flipH = false, flipV = false }) {
  if (!rect || !track) return rect
  const center = sampleTrackAt(track, sourceTime)
  let cx = center.x
  let cy = center.y
  if (flipH) cx = 1 - cx
  if (flipV) cy = 1 - cy
  const x = rect.width > canvasWidth
    ? clamp(canvasWidth / 2 - cx * rect.width, canvasWidth - rect.width, 0)
    : rect.x
  const y = rect.height > canvasHeight
    ? clamp(canvasHeight / 2 - cy * rect.height, canvasHeight - rect.height, 0)
    : rect.y
  return { ...rect, x, y }
}

/**
 * Can this clip be auto-reframed? Returns { ok, reason, aspectDiffers }.
 * Video only; the clip must not be rotated or have animated scale/rotation,
 * because the framing math assumes an upright picture.
 */
export function checkAutoReframeEligibility({ clip, sourceWidth, sourceHeight, frameWidth, frameHeight }) {
  if (!clip) return { ok: false, reason: 'Select a video clip on the timeline first.' }
  if (clip.type !== 'video') return { ok: false, reason: 'Auto-reframe works on video clips.' }
  if (!clip.assetId) return { ok: false, reason: 'This clip has no source media.' }
  if (!(Number(sourceWidth) > 0) || !(Number(sourceHeight) > 0)) {
    return { ok: false, reason: 'The size of this video is unknown yet. Wait for it to finish loading.' }
  }
  const rotation = Number(clip.transform?.rotation) || 0
  if (Math.abs(((rotation % 360) + 360) % 360) > 0.5 && Math.abs(((rotation % 360) + 360) % 360 - 360) > 0.5) {
    return { ok: false, reason: 'Set the clip rotation back to 0° first.' }
  }
  const keyframes = clip.keyframes || {}
  for (const property of ['scaleX', 'scaleY', 'rotation']) {
    if (Array.isArray(keyframes[property]) && keyframes[property].length > 0) {
      return { ok: false, reason: 'This clip has animated scale or rotation. Remove those keyframes first.' }
    }
  }
  return { ok: true, reason: '', aspectDiffers: aspectDiffers({ sourceWidth, sourceHeight, frameWidth, frameHeight }) }
}

/**
 * Rotated phone footage: the asset may report its coded size (landscape)
 * while the analysis decoded upright frames (portrait). Trust the decoded
 * orientation.
 */
export function orientSourceSize({ width, height }, analysisSize) {
  const w = Number(width) || 0
  const h = Number(height) || 0
  const aw = Number(analysisSize?.width) || 0
  const ah = Number(analysisSize?.height) || 0
  if (!(w > 0 && h > 0 && aw > 0 && ah > 0)) return { width: w || aw, height: h || ah }
  const assetLandscape = w >= h
  const analysisLandscape = aw >= ah
  if (assetLandscape !== analysisLandscape && Math.abs(w - h) > 2 && Math.abs(aw - ah) > 2) {
    return { width: h, height: w }
  }
  return { width: w, height: h }
}
