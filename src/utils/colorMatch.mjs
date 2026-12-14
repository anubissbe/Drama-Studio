// Shot-to-shot color match. Pure and DOM-free so it runs under node --test.
//
// The match never invents a new color model: it measures a downsampled frame
// of the reference (as graded) and of each target (as shot), then searches the
// grade controls the Inspector already has — white balance (temperature and
// tint), global level, contrast, saturation and hue, plus lift (shadows
// offset) and highlight gain — until the
// target's statistics in OKLab (a perceptual space) line up with the
// reference. The result is written back as ordinary, editable color values.
//
// The forward model is the CPU grade from utils/adjustments.js, so what the
// solver optimizes is what the renderers draw. LUTs are not modeled (the CPU
// path has no LUT stage); a LUT on either clip is left as it is.

import {
  TONAL_ADJUSTMENT_GROUP_KEYS,
  applyAdjustmentGroupToRgb,
  applyWhiteBalanceToRgb,
  getAdjustmentValue,
  getTonalWeight,
  hasAdjustmentGroupEffect,
  hasWhiteBalanceEffect,
  normalizeAdjustmentSettings,
} from './adjustments.js'

/** The grade controls a match writes. Everything else on the clip is kept. */
export const COLOR_MATCH_PATHS = Object.freeze([
  'temperature',
  'tint',
  'brightness',
  'contrast',
  'saturation',
  'hue',
  'shadows.offset',
  'highlights.gain',
])

export const COLOR_MATCH_MAX_SAMPLES = 2048
export const COLOR_MATCH_CLIP_TYPES = Object.freeze(['video', 'image'])

// Control ranges (what the Inspector accepts) and the narrower box the solver
// searches, so a match never lands on a crushed or blown-out extreme.
const CONTROL_RANGE = Object.freeze({ hue: [-180, 180], default: [-100, 100] })
const SOLVE_BOUNDS = Object.freeze({
  temperature: [-80, 80],
  tint: [-60, 60],
  brightness: [-60, 60],
  contrast: [-60, 60],
  saturation: [-100, 80],
  hue: [-180, 180],
  'shadows.offset': [-40, 40],
  'highlights.gain': [-50, 50],
})
const INITIAL_STEP = Object.freeze({
  temperature: 12, tint: 10, brightness: 12, contrast: 15, saturation: 20, hue: 25, 'shadows.offset': 8, 'highlights.gain': 10,
})

export const getColorMatchControlRange = (path) => (
  String(path).endsWith('hue') ? CONTROL_RANGE.hue : CONTROL_RANGE.default
)

const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const finiteOr = (value, fallback) => {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : fallback
}

// ---------------------------------------------------------------------------
// Pixels

/**
 * Downsample an RGBA buffer ({ data, width, height }, 0..255) to at most
 * `maxSamples` float RGB triples (0..1) on a regular grid. Transparent pixels
 * are skipped. Returns a Float32Array of length 3 * count.
 */
export function samplePixels(image, { maxSamples = COLOR_MATCH_MAX_SAMPLES } = {}) {
  const data = image?.data
  const width = Math.max(0, Math.floor(Number(image?.width) || 0))
  const height = Math.max(0, Math.floor(Number(image?.height) || 0))
  if (!data || !width || !height || data.length < width * height * 4) return new Float32Array(0)
  const limit = Math.max(1, Math.floor(maxSamples))
  const stride = Math.max(1, Math.ceil(Math.sqrt((width * height) / limit)))
  const out = []
  for (let y = Math.floor(stride / 2); y < height; y += stride) {
    for (let x = Math.floor(stride / 2); x < width; x += stride) {
      const index = ((y * width) + x) * 4
      if (data[index + 3] < 8) continue
      out.push(data[index] / 255, data[index + 1] / 255, data[index + 2] / 255)
    }
  }
  return Float32Array.from(out)
}

/**
 * Float twin of applyAdjustmentSettingsToImageData (no 8-bit rounding, which
 * would make the search surface stair-stepped). LUTs are not applied.
 */
export function gradePixels(pixels, settings = {}) {
  const normalized = normalizeAdjustmentSettings(settings)
  const balanceOn = hasWhiteBalanceEffect(normalized)
  const globalOn = hasAdjustmentGroupEffect(normalized)
  const tonal = TONAL_ADJUSTMENT_GROUP_KEYS.filter((key) => hasAdjustmentGroupEffect(normalized[key]))
  const out = new Float32Array(pixels.length)
  for (let i = 0; i < pixels.length; i += 3) {
    const original = [pixels[i], pixels[i + 1], pixels[i + 2]]
    const balanced = balanceOn ? applyWhiteBalanceToRgb(original, normalized) : original
    const graded = globalOn ? applyAdjustmentGroupToRgb(balanced, normalized) : balanced
    let r = graded[0]
    let g = graded[1]
    let b = graded[2]
    if (tonal.length) {
      const luminance = (0.2126 * graded[0]) + (0.7152 * graded[1]) + (0.0722 * graded[2])
      for (const key of tonal) {
        const weight = getTonalWeight(key, luminance)
        if (weight <= 0) continue
        const zone = applyAdjustmentGroupToRgb(graded, normalized[key])
        r += (zone[0] - r) * weight
        g += (zone[1] - g) * weight
        b += (zone[2] - b) * weight
      }
    }
    out[i] = clamp(r, 0, 1)
    out[i + 1] = clamp(g, 0, 1)
    out[i + 2] = clamp(b, 0, 1)
  }
  return out
}

// ---------------------------------------------------------------------------
// Statistics (OKLab)

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)

export function rgbToOklab(r, g, b) {
  const lr = toLinear(r)
  const lg = toLinear(g)
  const lb = toLinear(b)
  const l = Math.cbrt((0.4122214708 * lr) + (0.5363325363 * lg) + (0.0514459929 * lb))
  const m = Math.cbrt((0.2119034982 * lr) + (0.6806995451 * lg) + (0.1073969566 * lb))
  const s = Math.cbrt((0.0883024619 * lr) + (0.2817188376 * lg) + (0.6299787005 * lb))
  return [
    (0.2104542553 * l) + (0.7936177850 * m) - (0.0040720468 * s),
    (1.9779984951 * l) - (2.4285922050 * m) + (0.4505937099 * s),
    (0.0259040371 * l) + (0.7827717662 * m) - (0.8086757660 * s),
  ]
}

const percentile = (sorted, p) => {
  if (!sorted.length) return 0
  const position = clamp(p, 0, 1) * (sorted.length - 1)
  const lower = Math.floor(position)
  const upper = Math.min(sorted.length - 1, lower + 1)
  return sorted[lower] + ((sorted[upper] - sorted[lower]) * (position - lower))
}

/** Mean/spread/percentiles of lightness plus mean color cast and chroma. */
export function computeColorStats(pixels) {
  const count = Math.floor((pixels?.length || 0) / 3)
  if (!count) return null
  const lightness = new Float64Array(count)
  let lSum = 0
  let aSum = 0
  let bSum = 0
  let chromaSum = 0
  const rgbSum = [0, 0, 0]
  for (let i = 0; i < count; i += 1) {
    rgbSum[0] += pixels[i * 3]
    rgbSum[1] += pixels[(i * 3) + 1]
    rgbSum[2] += pixels[(i * 3) + 2]
    const [L, a, b] = rgbToOklab(pixels[i * 3], pixels[(i * 3) + 1], pixels[(i * 3) + 2])
    lightness[i] = L
    lSum += L
    aSum += a
    bSum += b
    chromaSum += Math.hypot(a, b)
  }
  const lMean = lSum / count
  let variance = 0
  for (let i = 0; i < count; i += 1) variance += (lightness[i] - lMean) ** 2
  lightness.sort()
  const aMean = aSum / count
  const bMean = bSum / count
  return {
    count,
    lMean,
    lStd: Math.sqrt(variance / count),
    l05: percentile(lightness, 0.05),
    l50: percentile(lightness, 0.5),
    l95: percentile(lightness, 0.95),
    aMean,
    bMean,
    chroma: chromaSum / count,
    rgbMean: rgbSum.map((sum) => sum / count),
    hueHistogram: centeredHueHistogram(pixels, count, aMean, bMean),
  }
}

// Hue layout of the picture with the overall cast taken out: OKLab a/b of
// each pixel minus the mean a/b, binned by angle and weighted by that
// centered chroma. A white-balance cast shifts every pixel by about the same
// a/b offset, so it barely changes this histogram; a hue rotation turns the
// whole histogram. Comparing it tells "the reference is hue-graded" (rotate)
// apart from "the reference is warmer" (do not rotate every color).
const HUE_BINS = 24
const HUE_MIN_CHROMA = 0.01
// How much closer (L1) a rotation must bring the hue layouts before the
// solver may use the hue control at all.
const HUE_LAYOUT_MARGIN = 0.1
// Weight of the hue-layout distance in the hue (rotation) search. Small next
// to a real stats gap, decisive when the stats are already matched.
const HUE_LAYOUT_WEIGHT = 1e-3
function centeredHueHistogram(pixels, count, aMean, bMean) {
  const bins = new Float64Array(HUE_BINS)
  let total = 0
  for (let i = 0; i < count; i += 1) {
    const [, a, b] = rgbToOklab(pixels[i * 3], pixels[(i * 3) + 1], pixels[(i * 3) + 2])
    const da = a - aMean
    const db = b - bMean
    const weight = Math.hypot(da, db)
    if (weight < HUE_MIN_CHROMA) continue
    const position = ((Math.atan2(db, da) / (2 * Math.PI)) + 1) * HUE_BINS
    const lower = Math.floor(position)
    const fraction = position - lower
    bins[lower % HUE_BINS] += weight * (1 - fraction)
    bins[(lower + 1) % HUE_BINS] += weight * fraction
    total += weight
  }
  if (total <= 0) return null
  for (let i = 0; i < HUE_BINS; i += 1) bins[i] /= total
  return bins
}

/** L1 distance between two centered hue histograms (0 = same layout, 2 = disjoint). */
export function hueLayoutDistance(stats, reference, shift = 0) {
  const left = stats?.hueHistogram
  const right = reference?.hueHistogram
  if (!left || !right) return 0
  let sum = 0
  for (let i = 0; i < left.length; i += 1) sum += Math.abs(left[(i + shift) % left.length] - right[i])
  return sum
}

/**
 * How much a hue rotation could line the target's hue layout up with the
 * reference's: the drop in hueLayoutDistance from the unrotated layout to the
 * best whole-bin rotation. About 0 when the two shots already share a hue
 * layout (a white-balance gap, or the same scene), or when the layout gives
 * no clue (every hue equally present).
 */
export function hueRotationEvidence(stats, reference) {
  return bestHueLayoutShift(stats, reference).evidence
}

/** Best whole-bin rotation of the hue layout, in degrees (-180..180), and its evidence. */
export function bestHueLayoutShift(stats, reference) {
  const bins = stats?.hueHistogram?.length || 0
  if (!bins || !reference?.hueHistogram) return { degrees: 0, evidence: 0 }
  const unrotated = hueLayoutDistance(stats, reference, 0)
  let best = unrotated
  let bestShift = 0
  for (let shift = 1; shift < bins; shift += 1) {
    const distance = hueLayoutDistance(stats, reference, shift)
    if (distance < best) { best = distance; bestShift = shift }
  }
  const degrees = ((bestShift * 360) / bins)
  return { degrees: degrees > 180 ? degrees - 360 : degrees, evidence: unrotated - best }
}

/** Weighted distance between two stat sets (0 = identical). */
export function colorStatsDistance(stats, reference) {
  if (!stats || !reference) return Infinity
  const d = (key, weight) => weight * ((stats[key] - reference[key]) ** 2)
  return d('lMean', 4) + d('lStd', 4) + d('l05', 1) + d('l50', 1) + d('l95', 1)
    + d('aMean', 16) + d('bMean', 16) + d('chroma', 8)
}

// ---------------------------------------------------------------------------
// Solver

const settingsWith = (base, paths, vector) => {
  const next = { ...base }
  paths.forEach((path, index) => {
    const [group, key] = path.split('.')
    if (key) next[group] = { ...next[group], [key]: vector[index] }
    else next[group] = vector[index]
  })
  return next
}

// Compact Nelder–Mead with the vertices projected into the solve box.
function nelderMead(evaluate, start, steps, bounds, { maxEvaluations = 360, tolerance = 1e-10 } = {}) {
  const dims = start.length
  const project = (point) => point.map((value, i) => clamp(value, bounds[i][0], bounds[i][1]))
  let evaluations = 0
  const score = (point) => { evaluations += 1; return evaluate(point) }
  let simplex = [project(start)]
  for (let i = 0; i < dims; i += 1) {
    const point = [...start]
    point[i] += (point[i] + steps[i] > bounds[i][1]) ? -steps[i] : steps[i]
    simplex.push(project(point))
  }
  let values = simplex.map(score)
  while (evaluations < maxEvaluations) {
    const order = values.map((value, index) => index).sort((a, b) => values[a] - values[b])
    simplex = order.map((index) => simplex[index])
    values = order.map((index) => values[index])
    if (Math.abs(values[dims] - values[0]) < tolerance) break
    const centroid = new Array(dims).fill(0)
    for (let v = 0; v < dims; v += 1) for (let i = 0; i < dims; i += 1) centroid[i] += simplex[v][i] / dims
    const along = (t) => project(centroid.map((c, i) => c + (t * (simplex[dims][i] - c))))
    const reflected = along(-1)
    const reflectedValue = score(reflected)
    if (reflectedValue < values[0]) {
      const expanded = along(-2)
      const expandedValue = score(expanded)
      if (expandedValue < reflectedValue) { simplex[dims] = expanded; values[dims] = expandedValue } else { simplex[dims] = reflected; values[dims] = reflectedValue }
      continue
    }
    if (reflectedValue < values[dims - 1]) { simplex[dims] = reflected; values[dims] = reflectedValue; continue }
    const contracted = reflectedValue < values[dims] ? along(-0.5) : along(0.5)
    const contractedValue = score(contracted)
    if (contractedValue < Math.min(reflectedValue, values[dims])) { simplex[dims] = contracted; values[dims] = contractedValue; continue }
    for (let v = 1; v <= dims; v += 1) {
      simplex[v] = project(simplex[v].map((value, i) => simplex[0][i] + (0.5 * (value - simplex[0][i]))))
      values[v] = score(simplex[v])
    }
  }
  const best = values.indexOf(Math.min(...values))
  return { point: simplex[best], value: values[best], evaluations }
}

// Closed-form white-balance seed: the temperature/tint whose channel gains
// (getWhiteBalanceGains) turn the source's mean R:B and G:(R+B)/2 ratios into
// the reference's. Clamped to the solve box.
function guessWhiteBalance(sourceMean, referenceMean) {
  const safe = (value) => Math.max(1e-4, finiteOr(value, 0))
  if (!sourceMean || !referenceMean) return { temperature: 0, tint: 0 }
  const [sr, sg, sb] = sourceMean.map(safe)
  const [rr, rg, rb] = referenceMean.map(safe)
  const redBlue = (rr / rb) / (sr / sb)
  const temperature = ((redBlue - 1) / (0.3 * (redBlue + 1))) * 100
  const green = (rg / ((rr + rb) / 2)) / (sg / ((sr + sb) / 2))
  const tint = ((1 - green) / (0.2 + (0.1 * green))) * 100
  return {
    temperature: clamp(Number.isFinite(temperature) ? temperature : 0, ...SOLVE_BOUNDS.temperature),
    tint: clamp(Number.isFinite(tint) ? tint : 0, ...SOLVE_BOUNDS.tint),
  }
}

/**
 * Solve the grade that makes `targetPixels` (ungraded source samples) look like
 * `referenceStats` (stats of the reference as graded). Controls outside
 * COLOR_MATCH_PATHS keep the target's current values from `baseSettings`.
 * Returns { values: { path: number }, before, after } with values rounded and
 * clamped to the control ranges.
 *
 * A white-balance gap (one shot warmer or cooler than the other) is matched
 * with temperature and tint: per-channel gains that move the mean a/b
 * without touching the hue layout. Without them the channel-neutral
 * controls can only lift or rotate, which pushes the cast the wrong way
 * (E2E video-fx rounds 1 and 2).
 *
 * Hue is special. Rotating every hue to move the mean a/b recolors the
 * subject (red turns teal) and makes the shot look less like the reference.
 * So hue is held, and only searched when the cast-free hue layouts show the
 * reference is rotated (it really is hue-graded); that rotation is kept only
 * when it brings the layouts closer.
 */
export function solveColorMatch({ referenceStats, targetPixels, baseSettings = {}, maxEvaluations = 360 } = {}) {
  if (!referenceStats || !targetPixels?.length) return null
  const base = normalizeAdjustmentSettings(baseSettings)
  const paths = COLOR_MATCH_PATHS
  const hueIndex = paths.indexOf('hue')
  const regularization = 2e-5
  const statsFor = (vector) => computeColorStats(gradePixels(targetPixels, settingsWith(base, paths, vector)))
  // `layoutWeight` > 0 also scores the hue layout: once the layouts say the
  // reference is hue-rotated, mean statistics alone cannot tell a rotation
  // from a white-balance shift (white balance can null the mean cast too).
  const evaluate = (vector, layoutWeight = 0) => {
    const penalty = vector.reduce((sum, value) => sum + ((value / 100) ** 2), 0)
    const stats = statsFor(vector)
    const layout = layoutWeight > 0 ? layoutWeight * hueLayoutDistance(stats, referenceStats) : 0
    return colorStatsDistance(stats, referenceStats) + (regularization * penalty) + layout
  }
  const current = paths.map((path) => finiteOr(getAdjustmentValue(base, path), 0))
  const before = colorStatsDistance(computeColorStats(gradePixels(targetPixels, base)), referenceStats)

  // Seed from a few closed-form guesses so hue (a periodic control whose sign
  // convention differs from OKLab's) and saturation start in the right basin.
  const sourceStats = computeColorStats(targetPixels)
  const sourceCast = Math.hypot(sourceStats.aMean, sourceStats.bMean)
  const referenceCast = Math.hypot(referenceStats.aMean, referenceStats.bMean)
  const saturationGuess = sourceStats.chroma > 0.004 ? clamp(((referenceStats.chroma / sourceStats.chroma) - 1) * 100, -100, 80) : 0
  const hueGuess = sourceCast > 0.008 && referenceCast > 0.008
    ? (((Math.atan2(referenceStats.bMean, referenceStats.aMean) - Math.atan2(sourceStats.bMean, sourceStats.aMean)) * 180) / Math.PI)
    : 0
  const wrappedHue = ((((hueGuess + 180) % 360) + 360) % 360) - 180
  const { temperature: temperatureGuess, tint: tintGuess } = guessWhiteBalance(sourceStats.rgbMean, referenceStats.rgbMean)
  const guessFor = { saturation: saturationGuess, temperature: temperatureGuess, tint: tintGuess }
  const guess = (hue) => paths.map((path) => (path === 'hue' ? hue : (guessFor[path] ?? 0)))
  const balanceOnly = paths.map((path) => (path === 'temperature' ? temperatureGuess : path === 'tint' ? tintGuess : 0))

  // Nelder–Mead over the active controls only; a held control keeps `fixed`.
  const search = (active, seeds, fixed, layoutWeight = 0) => {
    const indices = paths.map((path, index) => index).filter((index) => active.includes(paths[index]))
    const expand = (sub) => { const full = [...fixed]; indices.forEach((index, i) => { full[index] = sub[i] }); return full }
    const reduce = (full) => indices.map((index) => full[index])
    const objective = (sub) => evaluate(expand(sub), layoutWeight)
    let start = reduce(seeds[0])
    let startValue = Infinity
    for (const seed of seeds) {
      const value = objective(reduce(seed))
      if (value < startValue) { start = reduce(seed); startValue = value }
    }
    const steps = indices.map((index) => INITIAL_STEP[paths[index]])
    const bounds = indices.map((index) => SOLVE_BOUNDS[paths[index]])
    const first = nelderMead(objective, start, steps, bounds, { maxEvaluations: Math.ceil(maxEvaluations * 0.6) })
    // One restart around the best point escapes an early collapsed simplex.
    const second = nelderMead(objective, first.point, steps.map((step) => step / 3), bounds, { maxEvaluations: Math.floor(maxEvaluations * 0.4) })
    const best = second.value <= first.value ? second : first
    return { point: expand(best.point), value: best.value }
  }

  const held = search(
    paths.filter((path) => path !== 'hue'),
    [
      current,
      current.map((value, index) => (index === hueIndex ? value : 0)),
      guess(current[hueIndex]),
      balanceOnly.map((value, index) => (index === hueIndex ? current[hueIndex] : value)),
    ],
    current,
  )
  let best = held
  // Only search hue when the hue layouts themselves say the reference is
  // rotated, and keep the rotation only when it brings the layouts closer.
  const layoutShift = bestHueLayoutShift(statsFor(current), referenceStats)
  if (layoutShift.evidence > HUE_LAYOUT_MARGIN) {
    // Seed from the cast angle and from the hue-layout rotation (both signs:
    // the hue control's direction differs from OKLab's angle).
    const hueSeeds = [0, wrappedHue, -wrappedHue, layoutShift.degrees, -layoutShift.degrees]
    const free = search(paths, [current, paths.map(() => 0), held.point, ...hueSeeds.map(guess)], current, HUE_LAYOUT_WEIGHT)
    if (free.value < evaluate(held.point, HUE_LAYOUT_WEIGHT)
      && hueLayoutDistance(statsFor(free.point), referenceStats) < hueLayoutDistance(statsFor(held.point), referenceStats)) {
      best = { point: free.point, value: evaluate(free.point) }
    }
  }
  // Keep the current grade when the search found nothing better.
  const solved = best.value < evaluate(current) ? best.point : current

  const values = {}
  paths.forEach((path, index) => {
    const [min, max] = getColorMatchControlRange(path)
    values[path] = clamp(Math.round(solved[index]), min, max) || 0
  })
  const after = colorStatsDistance(statsFor(paths.map((path) => values[path])), referenceStats)
  return { values, before, after }
}

/**
 * Mix the solved values with the clip's current ones. Strength 0 returns no
 * changes; 1 returns the full match. Only paths that actually change are
 * returned, clamped to the control ranges.
 */
export function blendColorMatch(baseSettings = {}, solvedValues = {}, strength = 1) {
  const amount = clamp(finiteOr(strength, 1), 0, 1)
  const base = normalizeAdjustmentSettings(baseSettings)
  const updates = {}
  if (amount === 0) return updates
  for (const path of COLOR_MATCH_PATHS) {
    if (!Object.hasOwn(solvedValues, path)) continue
    const current = finiteOr(getAdjustmentValue(base, path), 0)
    const target = finiteOr(solvedValues[path], current)
    const [min, max] = getColorMatchControlRange(path)
    const next = clamp(Math.round(current + ((target - current) * amount)), min, max)
    if (Math.abs(next - current) >= 0.5) updates[path] = next
  }
  return updates
}

/**
 * Whole flow on prepared samples: one reference, many targets. `reference` is
 * { pixels, settings } (settings = how the reference is graded on screen);
 * each target is { clipId, pixels, settings }.
 */
export function matchClipsToReference({ reference, targets = [], strength = 1, maxEvaluations } = {}) {
  const referenceStats = computeColorStats(gradePixels(reference?.pixels || new Float32Array(0), reference?.settings || {}))
  if (!referenceStats) return { ok: false, error: 'The reference frame has no visible pixels.', matches: [] }
  const matches = []
  for (const target of targets) {
    const solved = solveColorMatch({ referenceStats, targetPixels: target.pixels, baseSettings: target.settings, maxEvaluations })
    if (!solved) { matches.push({ clipId: target.clipId, ok: false, error: 'No visible pixels to match.', updates: {} }); continue }
    // Never write a "match" that leaves the shot no closer to the reference.
    const improved = solved.after < solved.before
    matches.push({
      clipId: target.clipId,
      ok: true,
      improved,
      updates: improved ? blendColorMatch(target.settings, solved.values, strength) : {},
      solved: solved.values,
      before: solved.before,
      after: solved.after,
    })
  }
  return { ok: true, matches }
}

// ---------------------------------------------------------------------------
// Timeline planning

const isMatchableClip = (clip, track) => Boolean(clip && track
  && track.type === 'video' && COLOR_MATCH_CLIP_TYPES.includes(clip.type) && clip.assetId)

/**
 * Who can be matched and to what. Targets are the selected video/image clips
 * on unlocked video tracks. References are such clips under the playhead that
 * are not selected, plus — when two or more are selected — each selected one
 * (picking it makes the other selected clips the targets).
 */
export function getColorMatchCandidates({ clips = [], tracks = [], selectedClipIds = [], playhead = 0 } = {}) {
  const trackById = new Map(tracks.map((track) => [track.id, track]))
  const trackIndex = new Map(tracks.map((track, index) => [track.id, index]))
  const selected = new Set(selectedClipIds)
  const targets = clips.filter((clip) => selected.has(clip.id)
    && isMatchableClip(clip, trackById.get(clip.trackId)) && trackById.get(clip.trackId)?.locked !== true)
  const time = finiteOr(playhead, 0)
  const underPlayhead = clips
    .filter((clip) => !selected.has(clip.id) && isMatchableClip(clip, trackById.get(clip.trackId))
      && time >= clip.startTime && time < clip.startTime + clip.duration)
    .sort((a, b) => (trackIndex.get(a.trackId) ?? 0) - (trackIndex.get(b.trackId) ?? 0))
  const references = [
    ...underPlayhead.map((clip) => ({ clip, source: 'playhead' })),
    ...(targets.length >= 2 ? targets.map((clip) => ({ clip, source: 'selection' })) : []),
  ]
  return { targets, references }
}

/** Targets for a chosen reference: the candidates minus the reference itself. */
export const getColorMatchTargets = (candidates, referenceId) => (
  (candidates?.targets || []).filter((clip) => clip.id !== referenceId)
)

/** Frame time to sample a clip at: the playhead when it is over the clip, else the clip's middle. */
export function getColorMatchSampleTime(clip, playhead) {
  const start = finiteOr(clip?.startTime, 0)
  const duration = Math.max(0, finiteOr(clip?.duration, 0))
  const time = finiteOr(playhead, NaN)
  if (Number.isFinite(time) && time >= start && time < start + duration) return time
  return start + (duration / 2)
}

/**
 * Pure write plan for the store: apply each clip's color updates as sparse
 * adjustment writes (LUT, blur and unknown settings survive). Atomic — any
 * invalid target rejects the whole match. A match may carry `baseAdjustments`
 * (the clip's adjustments object when it was sampled); if the clip's grade has
 * been replaced since, the whole match is refused instead of overwriting it.
 */
export function planColorMatch(state, { matches = [] } = {}) {
  const fail = (error) => ({ ok: false, error, changedCount: 0, clips: state.clips })
  if (!Array.isArray(matches) || !matches.length) return fail('Nothing to match.')
  const trackById = new Map((state.tracks || []).map((track) => [track.id, track]))
  const clipById = new Map((state.clips || []).map((clip) => [clip.id, clip]))
  const changes = new Map()
  for (const match of matches) {
    const clip = clipById.get(match?.clipId)
    const track = clip && trackById.get(clip.trackId)
    if (!clip || !track) return fail('A clip to match is no longer on the timeline.')
    if (track.locked === true) return fail('Unlock the track before matching its clips.')
    if (track.type !== 'video' || !COLOR_MATCH_CLIP_TYPES.includes(clip.type)) return fail('Only video and image clips can be color matched.')
    // The match was solved from the grade the clip had when sampling started;
    // if it was edited meanwhile, the blend would overwrite that edit.
    if (Object.hasOwn(match, 'baseAdjustments') && match.baseAdjustments !== clip.adjustments) {
      return fail(`"${clip.name || 'A clip'}" changed while matching. Try again.`)
    }
    const updates = match.updates && typeof match.updates === 'object' ? match.updates : {}
    const adjustments = { ...clip.adjustments }
    let changed = false
    for (const [path, value] of Object.entries(updates)) {
      if (!COLOR_MATCH_PATHS.includes(path)) return fail(`"${path}" is not a color match control.`)
      const [min, max] = getColorMatchControlRange(path)
      if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) return fail(`${path} must stay between ${min} and ${max}.`)
      if (Array.isArray(clip.keyframes?.[path]) && clip.keyframes[path].length) {
        return fail(`"${clip.name || 'A clip'}" has animated color (${path}). Remove those keyframes to match it.`)
      }
      const current = finiteOr(getAdjustmentValue(normalizeAdjustmentSettings(clip.adjustments), path), 0)
      if (Math.abs(current - value) < 1e-7) continue
      const [group, key] = path.split('.')
      if (key) adjustments[group] = { ...adjustments[group], [key]: value }
      else adjustments[group] = value
      changed = true
    }
    if (changed) changes.set(clip.id, { ...clip, adjustments })
  }
  return {
    ok: true,
    changedCount: changes.size,
    clips: changes.size ? state.clips.map((clip) => changes.get(clip.id) || clip) : state.clips,
  }
}
