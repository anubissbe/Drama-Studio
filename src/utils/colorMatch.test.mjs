import test from 'node:test'
import assert from 'node:assert/strict'
import {
  COLOR_MATCH_PATHS,
  blendColorMatch,
  computeColorStats,
  colorStatsDistance,
  getColorMatchCandidates,
  getColorMatchControlRange,
  getColorMatchSampleTime,
  getColorMatchTargets,
  gradePixels,
  matchClipsToReference,
  planColorMatch,
  samplePixels,
  solveColorMatch,
} from './colorMatch.mjs'
import {
  applyAdjustmentSettingsToImageData,
  buildCssFilterFromAdjustments,
  getAdjustmentSvgFilterStages,
  getWhiteBalanceGains,
  needsAdjustmentSvgFilter,
  needsAdvancedColorPass,
  normalizeAdjustmentSettings,
} from './adjustments.js'

// A 48x32 test card: a lightness ramp across, a hue sweep down, and a cast
// applied per channel (cast = [r, g, b] multipliers).
function makeImage({ width = 48, height = 32, cast = [1, 1, 1], lift = 0 } = {}) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const light = 0.08 + (0.84 * (x / (width - 1)))
      const hue = (y / height) * Math.PI * 2
      const chroma = 0.18 * Math.sin((Math.PI * x) / (width - 1))
      const rgb = [
        light + (chroma * Math.cos(hue)),
        light + (chroma * Math.cos(hue - 2.094)),
        light + (chroma * Math.cos(hue + 2.094)),
      ]
      const index = ((y * width) + x) * 4
      for (let c = 0; c < 3; c += 1) data[index + c] = Math.round(Math.max(0, Math.min(1, (rgb[c] * cast[c]) + lift)) * 255)
      data[index + 3] = 255
    }
  }
  return { data, width, height }
}

const castOf = (stats) => Math.hypot(stats.aMean, stats.bMean)
const meanAbsDiff = (left, right) => {
  let sum = 0
  for (let i = 0; i < left.length; i += 1) sum += Math.abs(left[i] - right[i])
  return sum / left.length
}
const gradeFromValues = (values) => ({
  temperature: values.temperature ?? 0, tint: values.tint ?? 0,
  brightness: values.brightness, contrast: values.contrast, saturation: values.saturation, hue: values.hue,
  shadows: { offset: values['shadows.offset'] }, highlights: { gain: values['highlights.gain'] },
})
const withinRanges = (values) => Object.entries(values).every(([path, value]) => {
  const [min, max] = getColorMatchControlRange(path)
  return Number.isFinite(value) && value >= min && value <= max
})

test('sampling downsamples on a grid and skips transparent pixels', () => {
  const image = makeImage({ width: 200, height: 100 })
  const pixels = samplePixels(image, { maxSamples: 500 })
  assert.ok(pixels.length / 3 <= 500 && pixels.length / 3 >= 300)
  for (let i = 3; i < image.data.length; i += 8) image.data[i] = 0
  assert.ok(samplePixels(image, { maxSamples: 500 }).length < pixels.length)
  assert.equal(samplePixels({ data: new Uint8ClampedArray(4), width: 0, height: 0 }).length, 0)
  assert.equal(computeColorStats(new Float32Array(0)), null)
})

test('the float forward model agrees with the renderer CPU grade', () => {
  const image = makeImage()
  const settings = { brightness: -10, contrast: 20, saturation: -30, hue: 25, shadows: { offset: 8 }, highlights: { gain: -12 } }
  const graded = gradePixels(samplePixels(image, { maxSamples: 1e9 }), settings)
  const reference = applyAdjustmentSettingsToImageData({ data: Uint8ClampedArray.from(image.data) }, settings).data
  let worst = 0
  for (let i = 0, p = 0; i < reference.length; i += 4, p += 3) {
    for (let c = 0; c < 3; c += 1) worst = Math.max(worst, Math.abs(graded[p + c] - (reference[i + c] / 255)))
  }
  assert.ok(worst <= 1 / 255 + 1e-6, `max deviation ${worst}`)
})

test('recovers a known grade: matched stats converge on the reference', () => {
  const pixels = samplePixels(makeImage())
  const referenceStats = computeColorStats(gradePixels(pixels, { brightness: -15, contrast: 20, saturation: -35, shadows: { offset: 6 } }))
  const solved = solveColorMatch({ referenceStats, targetPixels: pixels })
  assert.ok(solved.after < solved.before * 0.05, `after ${solved.after} before ${solved.before}`)
  const matched = computeColorStats(gradePixels(pixels, normalizeAdjustmentSettings({
    brightness: solved.values.brightness, contrast: solved.values.contrast, saturation: solved.values.saturation, hue: solved.values.hue,
    shadows: { offset: solved.values['shadows.offset'] }, highlights: { gain: solved.values['highlights.gain'] },
  })))
  assert.ok(Math.abs(matched.lMean - referenceStats.lMean) < 0.01)
  assert.ok(Math.abs(matched.lStd - referenceStats.lStd) < 0.01)
  assert.ok(Math.abs(matched.chroma - referenceStats.chroma) < 0.01)
  assert.ok(solved.values.saturation < -15, 'desaturates toward the duller reference')
})

test('a warm shot matched to a neutral one loses most of its cast', () => {
  const warm = samplePixels(makeImage({ cast: [1.12, 1.0, 0.78] }))
  const neutral = samplePixels(makeImage())
  const referenceStats = computeColorStats(neutral)
  const solved = solveColorMatch({ referenceStats, targetPixels: warm })
  const before = computeColorStats(warm)
  const after = computeColorStats(gradePixels(warm, gradeFromValues(solved.values)))
  const castGapBefore = Math.hypot(before.aMean - referenceStats.aMean, before.bMean - referenceStats.bMean)
  const castGapAfter = Math.hypot(after.aMean - referenceStats.aMean, after.bMean - referenceStats.bMean)
  assert.ok(castGapAfter < castGapBefore * 0.6, `cast gap ${castGapBefore} -> ${castGapAfter}`)
  assert.ok(castOf(after) < castOf(before))
  assert.ok(solved.after < solved.before * 0.5)
})


// E2E video-fx round 1: matching a cool shot to a warm one of the same scene
// wrote hue +49, which turned the red subject teal and the pink background
// salmon. The grade controls are channel-neutral, so a white-balance gap must
// not be "fixed" by rotating every hue.
// A scene like the E2E fixture: a pink background with a red and a green
// subject, shaded left to right, plus a white-balance tint added per channel.
function makeScene({ width = 96, height = 64, tint = [0, 0, 0] } = {}) {
  const data = new Uint8ClampedArray(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const shade = 0.75 + (0.25 * (x / (width - 1)))
      let rgb = [0.95, 0.62, 0.9]
      if (Math.hypot(x - 60, y - 32) < 20) rgb = y < 32 ? [0.8, 0.12, 0.05] : [0.3, 0.85, 0.1]
      else if (Math.hypot(x - 24, y - 34) < 10) rgb = [0.95, 0.55, 0.05]
      const index = ((y * width) + x) * 4
      for (let c = 0; c < 3; c += 1) data[index + c] = Math.round(Math.max(0, Math.min(1, (rgb[c] * shade) + tint[c])) * 255)
      data[index + 3] = 255
    }
  }
  return { data, width, height }
}

test('a white-balance gap is not matched by rotating every hue', () => {
  const warm = samplePixels(makeScene({ tint: [0.06, 0.01, -0.06] }))
  const cool = samplePixels(makeScene({ tint: [-0.06, 0, 0.07] }))
  const solved = solveColorMatch({ referenceStats: computeColorStats(warm), targetPixels: cool })
  assert.ok(Math.abs(solved.values.hue) <= 2, `hue ${solved.values.hue}`)
  const matched = gradePixels(cool, gradeFromValues(solved.values))
  assert.ok(meanAbsDiff(matched, warm) <= meanAbsDiff(cool, warm) * 1.05,
    `per-pixel gap ${meanAbsDiff(cool, warm)} -> ${meanAbsDiff(matched, warm)}`)
})

// E2E video-fx round 2: the same cool-to-warm match (fixture means: warm
// 166/131/143, cool 150/132/159) only lifted the shadows, which made the
// blue cast stronger and the per-pixel gap to the reference grow (35 -> 50).
// With temperature/tint the cast must actually go away.
test('a cool shot matched to a warm one of the same scene loses its blue cast', () => {
  const warm = samplePixels(makeScene({ tint: [0.06, 0.01, -0.06] }))
  const cool = samplePixels(makeScene({ tint: [-0.06, 0, 0.07] }))
  const solved = solveColorMatch({ referenceStats: computeColorStats(warm), targetPixels: cool })
  assert.ok(solved.values.temperature > 10, `temperature ${solved.values.temperature}`)
  assert.ok(Math.abs(solved.values.hue) <= 2, `hue ${solved.values.hue}`)
  const matched = gradePixels(cool, gradeFromValues(solved.values))
  const channelGap = (pixels, c) => {
    let sum = 0
    for (let i = c; i < pixels.length; i += 3) sum += Math.abs(pixels[i] - warm[i])
    return sum / (pixels.length / 3)
  }
  for (let c = 0; c < 3; c += 1) {
    assert.ok(channelGap(matched, c) <= channelGap(cool, c) + 0.01, `channel ${c}: ${channelGap(cool, c)} -> ${channelGap(matched, c)}`)
  }
  assert.ok(meanAbsDiff(matched, warm) < meanAbsDiff(cool, warm) * 0.6,
    `per-pixel gap ${meanAbsDiff(cool, warm)} -> ${meanAbsDiff(matched, warm)}`)
  const [before, after, reference] = [cool, matched, warm].map((pixels) => computeColorStats(pixels).rgbMean)
  assert.ok(Math.abs(after[2] - reference[2]) < Math.abs(before[2] - reference[2]) * 0.5, `blue mean ${before[2]} -> ${after[2]} (ref ${reference[2]})`)
  assert.ok(Math.abs(after[0] - reference[0]) < Math.abs(before[0] - reference[0]) * 0.5, `red mean ${before[0]} -> ${after[0]} (ref ${reference[0]})`)
  assert.ok(solved.after < solved.before * 0.3, `${solved.before} -> ${solved.after}`)
})

test('white balance is one gain per channel in every renderer model', () => {
  const pixels = samplePixels(makeImage())
  const settings = { temperature: 40, tint: -25, contrast: 10, shadows: { offset: 5 } }
  const graded = gradePixels(pixels, settings)
  const image = makeImage()
  const reference = applyAdjustmentSettingsToImageData({ data: Uint8ClampedArray.from(image.data) }, settings).data
  let worst = 0
  for (let i = 0, p = 0; i < reference.length; i += 4, p += 3) {
    for (let c = 0; c < 3; c += 1) worst = Math.max(worst, Math.abs(graded[p + c] - (reference[i + c] / 255)))
  }
  assert.ok(worst <= 1 / 255 + 1e-6, `max deviation ${worst}`)
  const [gr, gg, gb] = getWhiteBalanceGains({ temperature: 40, tint: -25 })
  assert.ok(gr > 1 && gb < 1 && gg > 1, `${gr} ${gg} ${gb}`)
  assert.equal(getWhiteBalanceGains({ temperature: 0, tint: 0 }), null)
  // CSS filters cannot express it, so every renderer must take the advanced path.
  assert.equal(needsAdvancedColorPass({ temperature: 10 }), true)
  assert.equal(needsAdjustmentSvgFilter({ tint: -5 }), true)
  assert.equal(needsAdvancedColorPass({ brightness: 10 }), false)
  assert.equal(buildCssFilterFromAdjustments({ temperature: 50 }), 'none')
  const stages = getAdjustmentSvgFilterStages(normalizeAdjustmentSettings({ temperature: 40, tint: -25, brightness: 10 }))
  assert.equal(stages[0].type, 'channelGain')
  assert.deepEqual(stages[0].slopes, [gr, gg, gb])
})

test('a hue-graded reference is still matched with a hue rotation', () => {
  const pixels = samplePixels(makeImage({ width: 96, height: 64 }))
  const reference = gradePixels(pixels, { hue: 40 })
  const solved = solveColorMatch({ referenceStats: computeColorStats(reference), targetPixels: pixels })
  assert.ok(Math.abs(solved.values.hue - 40) <= 8, `hue ${solved.values.hue}`)
  assert.ok(meanAbsDiff(gradePixels(pixels, gradeFromValues(solved.values)), reference) < meanAbsDiff(pixels, reference) * 0.5)
})

test('strength 0 is identity, strength 1 is the full match, in between blends', () => {
  const base = { brightness: 10, contrast: -5, lut: { lutId: 'look', amount: 50 } }
  const solved = { brightness: 30, contrast: 15, saturation: -40, hue: 0, 'shadows.offset': 0, 'highlights.gain': 0 }
  assert.deepEqual(blendColorMatch(base, solved, 0), {})
  assert.deepEqual(blendColorMatch(base, solved, 1), { brightness: 30, contrast: 15, saturation: -40 })
  assert.deepEqual(blendColorMatch(base, solved, 0.5), { brightness: 20, contrast: 5, saturation: -20 })
  assert.deepEqual(blendColorMatch(base, solved, 7), blendColorMatch(base, solved, 1), 'strength clamps to 1')

  const state = { tracks: [{ id: 'v', type: 'video' }], clips: [{ id: 'a', type: 'video', trackId: 'v', assetId: 'x', adjustments: base }] }
  const result = planColorMatch(state, { matches: [{ clipId: 'a', updates: blendColorMatch(base, solved, 0) }] })
  assert.equal(result.ok, true)
  assert.equal(result.changedCount, 0)
  assert.equal(result.clips, state.clips)
})

test('solved values stay inside the control ranges even for extreme references', () => {
  const pixels = samplePixels(makeImage())
  for (const extreme of [makeImage({ cast: [0, 0, 0] }), makeImage({ lift: 1 }), makeImage({ cast: [3, 0.1, 0.1] })]) {
    const solved = solveColorMatch({ referenceStats: computeColorStats(samplePixels(extreme)), targetPixels: pixels, maxEvaluations: 200 })
    assert.ok(withinRanges(solved.values), JSON.stringify(solved.values))
    assert.deepEqual(Object.keys(solved.values).sort(), [...COLOR_MATCH_PATHS].sort())
    assert.ok(Object.values(solved.values).every(Number.isInteger))
  }
  const blended = blendColorMatch({ hue: 170 }, { hue: 500, brightness: -900 }, 1)
  assert.ok(withinRanges(blended))
})

test('multiple targets are matched independently to one reference', () => {
  const reference = { pixels: samplePixels(makeImage()), settings: { contrast: 10 } }
  const targets = [
    { clipId: 'warm', pixels: samplePixels(makeImage({ cast: [1.1, 1, 0.8] })), settings: {} },
    { clipId: 'dark', pixels: samplePixels(makeImage({ cast: [0.6, 0.6, 0.6] })), settings: { saturation: 12 } },
    { clipId: 'empty', pixels: new Float32Array(0), settings: {} },
  ]
  const result = matchClipsToReference({ reference, targets, strength: 1, maxEvaluations: 240 })
  assert.equal(result.ok, true)
  assert.deepEqual(result.matches.map((match) => match.clipId), ['warm', 'dark', 'empty'])
  for (const match of result.matches.slice(0, 2)) {
    assert.equal(match.ok, true)
    assert.ok(match.after < match.before * 0.5, `${match.clipId}: ${match.before} -> ${match.after}`)
    assert.ok(withinRanges(match.updates))
  }
  assert.ok(result.matches[1].solved.brightness > 10, 'the dark shot is brightened')
  assert.equal(result.matches[2].ok, false)
  // A target that cannot get closer (it already is the reference) writes nothing.
  const same = matchClipsToReference({ reference: { pixels: reference.pixels, settings: {} }, targets: [{ clipId: 'same', pixels: reference.pixels, settings: {} }] })
  assert.equal(same.matches[0].improved, false)
  assert.deepEqual(same.matches[0].updates, {})
  assert.equal(matchClipsToReference({ reference: { pixels: new Float32Array(0) }, targets }).ok, false)
})

test('candidates: selected video/image clips are targets; references come from the playhead or the selection', () => {
  const tracks = [{ id: 'v1', type: 'video' }, { id: 'v2', type: 'video' }, { id: 'lock', type: 'video', locked: true }, { id: 'a', type: 'audio' }]
  const clips = [
    { id: 'shotA', type: 'video', trackId: 'v1', assetId: 'm1', startTime: 0, duration: 4 },
    { id: 'shotB', type: 'image', trackId: 'v1', assetId: 'm2', startTime: 4, duration: 4 },
    { id: 'over', type: 'video', trackId: 'v2', assetId: 'm3', startTime: 1, duration: 5 },
    { id: 'title', type: 'text', trackId: 'v2', startTime: 0, duration: 9 },
    { id: 'locked', type: 'video', trackId: 'lock', assetId: 'm4', startTime: 0, duration: 9 },
    { id: 'music', type: 'audio', trackId: 'a', assetId: 'm5', startTime: 0, duration: 9 },
  ]
  const single = getColorMatchCandidates({ clips, tracks, selectedClipIds: ['shotA', 'title'], playhead: 2 })
  assert.deepEqual(single.targets.map((clip) => clip.id), ['shotA'])
  assert.deepEqual(single.references.map((ref) => ref.clip.id), ['over', 'locked'], 'a locked clip can still be a reference')

  const multi = getColorMatchCandidates({ clips, tracks, selectedClipIds: ['shotA', 'shotB', 'locked'], playhead: 5 })
  assert.deepEqual(multi.targets.map((clip) => clip.id), ['shotA', 'shotB'], 'locked clips are never targets')
  assert.deepEqual(multi.references.map((ref) => [ref.clip.id, ref.source]), [['over', 'playhead'], ['shotA', 'selection'], ['shotB', 'selection']])
  assert.deepEqual(getColorMatchTargets(multi, 'shotA').map((clip) => clip.id), ['shotB'])
  assert.deepEqual(getColorMatchTargets(multi, 'over').map((clip) => clip.id), ['shotA', 'shotB'])

  assert.equal(getColorMatchSampleTime(clips[0], 2), 2)
  assert.equal(getColorMatchSampleTime(clips[1], 2), 6)
})

test('plan writes sparse per-clip values as one atomic change and rejects bad targets', () => {
  const state = {
    tracks: [{ id: 'v', type: 'video' }, { id: 'lock', type: 'video', locked: true }],
    clips: [
      { id: 'a', type: 'video', trackId: 'v', name: 'A', adjustments: { blur: 3, lut: { lutId: 'l', amount: 40 }, shadows: { hue: 20 } }, effects: [{ id: 'fx' }] },
      { id: 'b', type: 'image', trackId: 'v', name: 'B' },
      { id: 'c', type: 'video', trackId: 'lock', name: 'C' },
      { id: 'd', type: 'video', trackId: 'v', name: 'D', keyframes: { saturation: [{ time: 0, value: 5 }] } },
      { id: 't', type: 'text', trackId: 'v' },
    ],
  }
  const before = structuredClone(state)
  const ok = planColorMatch(state, { matches: [
    { clipId: 'a', updates: { brightness: 12, 'shadows.offset': -6 } },
    { clipId: 'b', updates: { saturation: -20, 'highlights.gain': 9 } },
  ] })
  assert.equal(ok.ok, true)
  assert.equal(ok.changedCount, 2)
  assert.deepEqual(ok.clips[0].adjustments, { blur: 3, lut: { lutId: 'l', amount: 40 }, shadows: { hue: 20, offset: -6 }, brightness: 12 })
  assert.equal(ok.clips[0].effects, state.clips[0].effects)
  assert.deepEqual(ok.clips[1].adjustments, { saturation: -20, highlights: { gain: 9 } })
  assert.equal(ok.clips[2], state.clips[2])
  assert.deepEqual(state, before, 'input is not mutated')
  const fresh = planColorMatch(state, { matches: [{ clipId: 'a', updates: { brightness: 12 }, baseAdjustments: state.clips[0].adjustments }] })
  assert.equal(fresh.ok, true, 'an unchanged grade passes the stale check')

  for (const matches of [
    [{ clipId: 'a', updates: { brightness: 12 } }, { clipId: 'c', updates: { brightness: 3 } }],
    [{ clipId: 'd', updates: { saturation: 10 } }],
    [{ clipId: 't', updates: { brightness: 10 } }],
    [{ clipId: 'gone', updates: { brightness: 10 } }],
    [{ clipId: 'a', updates: { blur: 10 } }],
    [{ clipId: 'a', updates: { brightness: 101 } }],
    [{ clipId: 'a', updates: { hue: Number.NaN } }],
    [{ clipId: 'b', updates: { brightness: 10 }, baseAdjustments: { brightness: 0 } }],
    [],
  ]) {
    const rejected = planColorMatch(state, { matches })
    assert.equal(rejected.ok, false, JSON.stringify(matches))
    assert.equal(rejected.clips, state.clips)
  }
  assert.ok(colorStatsDistance(null, {}) === Infinity)
})
