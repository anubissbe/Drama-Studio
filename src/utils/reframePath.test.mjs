import test from 'node:test'
import assert from 'node:assert/strict'
import {
  REFRAME_DEFAULTS,
  analyzeLumaFrames,
  aspectDiffers,
  boxesToBlobs,
  buildReframeKeyframes,
  checkAutoReframeEligibility,
  computeCropWindow,
  computeReframeTransform,
  createReframeRecord,
  findMaskBlobs,
  getFollowSubjectRect,
  maskFramesToSamples,
  orientSourceSize,
  pickSubjectBlob,
  readReframeRecord,
  sampleTrackAt,
  smoothSubjectTrack,
} from './reframePath.mjs'

// Same math as getBaseDrawRect / applyClipTransform in services/exporter.js
// (that module needs a browser, so the geometry is mirrored here).
const getBaseDrawRect = (assetWidth, assetHeight, canvasWidth, canvasHeight, fitMode = 'fit') => {
  const scale = fitMode === 'fill'
    ? Math.max(canvasWidth / assetWidth, canvasHeight / assetHeight)
    : Math.min(canvasWidth / assetWidth, canvasHeight / assetHeight)
  const width = assetWidth * scale
  const height = assetHeight * scale
  return { width, height, x: (canvasWidth - width) / 2, y: (canvasHeight - height) / 2 }
}
// Where normalized source point (u, v) lands on the canvas.
const applyClipTransformMath = (rect, transform, u, v) => {
  const { positionX = 0, positionY = 0, scaleX = 100, scaleY = 100, anchorX = 50, anchorY = 50, flipH = false, flipV = false } = transform
  const anchorPxX = rect.width * (anchorX / 100)
  const anchorPxY = rect.height * (anchorY / 100)
  const sx = (scaleX / 100) * (flipH ? -1 : 1)
  const sy = (scaleY / 100) * (flipV ? -1 : 1)
  const localX = u * rect.width - anchorPxX
  const localY = v * rect.height - anchorPxY
  return { x: rect.x + anchorPxX + positionX + localX * sx, y: rect.y + anchorPxY + positionY + localY * sy }
}

const WIDE = { sourceWidth: 1920, sourceHeight: 1080 }
const VERTICAL = { frameWidth: 1080, frameHeight: 1920 }

const track = (pairs, step = 0.25) => pairs.map(([x, y], index) => ({ time: index * step, x, y }))

test('moving average removes jitter around a still subject', () => {
  const samples = Array.from({ length: 41 }, (_, i) => ({ time: i * 0.25, x: 0.5 + (i % 2 ? 0.03 : -0.03), y: 0.5 }))
  const { points } = smoothSubjectTrack(samples, { deadZone: 0, maxPanSpeed: 10 })
  const middle = points.slice(4, -4)
  for (const point of middle) assert.ok(Math.abs(point.x - 0.5) <= 0.0061, `x=${point.x}`)
})

test('dead zone keeps the camera still for small subject moves', () => {
  const samples = track([[0.5, 0.5], [0.52, 0.5], [0.48, 0.5], [0.53, 0.5], [0.5, 0.5]])
  const { points } = smoothSubjectTrack(samples, { smoothingSeconds: 0, deadZone: 0.04 })
  assert.ok(points.every((point) => point.x === 0.5), JSON.stringify(points))
})

test('dead zone still follows a real move, stopping at the zone edge', () => {
  const samples = track([[0.5, 0.5], [0.7, 0.5], [0.7, 0.5], [0.7, 0.5], [0.7, 0.5], [0.7, 0.5]], 1)
  const { points } = smoothSubjectTrack(samples, { smoothingSeconds: 0, deadZone: 0.05, maxPanSpeed: 10 })
  assert.ok(Math.abs(points.at(-1).x - 0.65) < 1e-9)
})

test('pan speed is clamped', () => {
  const samples = [{ time: 0, x: 0.1, y: 0.5 }, ...Array.from({ length: 8 }, (_, i) => ({ time: (i + 1) * 0.5, x: 0.9, y: 0.5 }))]
  const { points } = smoothSubjectTrack(samples, { smoothingSeconds: 0, deadZone: 0, maxPanSpeed: 0.2 })
  for (let i = 1; i < points.length; i += 1) {
    const speed = Math.abs(points[i].x - points[i - 1].x) / (points[i].time - points[i - 1].time)
    assert.ok(speed <= 0.2 + 1e-9, `speed ${speed}`)
  }
  assert.ok(points.at(-1).x > 0.85)
})

test('smoothing resets at scene cuts instead of panning across them', () => {
  const samples = [
    ...Array.from({ length: 8 }, (_, i) => ({ time: i * 0.25, x: 0.2, y: 0.5 })),
    ...Array.from({ length: 8 }, (_, i) => ({ time: 2 + i * 0.25, x: 0.8, y: 0.5 })),
  ]
  const result = smoothSubjectTrack(samples, { cuts: [2], maxPanSpeed: 0.05 })
  const after = result.points.find((point) => point.time === 2)
  assert.equal(after.segment, 1)
  assert.ok(Math.abs(after.x - 0.8) < 1e-9, 'first point after the cut starts on the subject')
  assert.ok(Math.abs(sampleTrackAt(result, 1.99).x - 0.2) < 1e-9, 'no blending across the cut')
  assert.ok(Math.abs(sampleTrackAt(result, 2.1).x - 0.8) < 1e-9)
})

test('missing detections hold the last framing', () => {
  const samples = [{ time: 0, x: 0.3, y: 0.4 }, { time: 0.5, x: null, y: null }, { time: 1, x: null, y: null }]
  const { points } = smoothSubjectTrack(samples, { smoothingSeconds: 0 })
  assert.deepEqual(points.map((point) => point.x), [0.3, 0.3, 0.3])
})

test('crop window stays inside the frame for any center', () => {
  for (const x of [-1, 0, 0.1, 0.5, 0.9, 1, 2]) {
    const window = computeCropWindow({ ...WIDE, ...VERTICAL, center: { x, y: 0.5 } })
    assert.ok(window.x >= -1e-9 && window.x + window.width <= 1 + 1e-9, `x=${x} → ${JSON.stringify(window)}`)
    assert.ok(Math.abs(window.width - (1080 / 1920) * (1080 / 1920)) < 1e-9)
    assert.equal(window.height, 1)
  }
})

test('reframe transform fills a vertical frame and centers the subject', () => {
  const center = computeReframeTransform({ ...WIDE, ...VERTICAL, center: { x: 0.5, y: 0.5 } })
  assert.ok(Math.abs(center.scale - (1920 / 607.5) * 100) < 0.01)
  assert.equal(center.positionX, 0)
  assert.equal(center.positionY, 0)

  // Subject at 60 %: the picture moves left so it lands mid-frame.
  const right = computeReframeTransform({ ...WIDE, ...VERTICAL, center: { x: 0.6, y: 0.5 } })
  const scaledWidth = 1080 * (right.scale / 100)
  assert.ok(Math.abs(right.positionX - (-0.1 * scaledWidth)) < 0.05)

  // Far edge: clamped so no black shows.
  const edge = computeReframeTransform({ ...WIDE, ...VERTICAL, center: { x: 1, y: 0.5 } })
  assert.ok(Math.abs(edge.positionX + (scaledWidth - 1080) / 2) < 0.05)
})

test('reframe transform matches the renderer geometry with a non-center anchor and flip', () => {
  const frame = { frameWidth: 1080, frameHeight: 1080 }
  for (const transform of [{ anchorX: 20, anchorY: 70 }, { anchorX: 50, anchorY: 50, flipH: true }]) {
    const result = computeReframeTransform({ ...WIDE, ...frame, center: { x: 0.7, y: 0.5 }, ...transform })
    const rect = getBaseDrawRect(1920, 1080, 1080, 1080)
    const mapped = applyClipTransformMath(rect, { ...transform, positionX: result.positionX, positionY: result.positionY, scaleX: result.scale, scaleY: result.scale }, 0.7, 0.5)
    assert.ok(Math.abs(mapped.x - 540) < 0.1, `subject lands at ${mapped.x}`)
  }
})

test('keyframes from a synthetic center track: every 0.5 s, editable, inside the frame', () => {
  const samples = Array.from({ length: 41 }, (_, i) => ({ time: i * 0.1, x: 0.3 + 0.4 * (i / 40), y: 0.5 }))
  const smoothed = smoothSubjectTrack(samples, { deadZone: 0, maxPanSpeed: 1, smoothingSeconds: 0.2 })
  const result = buildReframeKeyframes({ track: smoothed, clipDuration: 4, ...WIDE, ...VERTICAL })
  assert.equal(result.isStatic, false)
  assert.ok(Array.isArray(result.keyframes.positionX))
  assert.equal(result.keyframes.positionY, undefined, 'vertical frame from a wide source only pans sideways')
  assert.equal(result.transform.positionY, 0)
  const times = result.keyframes.positionX.map((frame) => frame.time)
  assert.equal(times[0], 0)
  assert.equal(times.at(-1), 4)
  for (let i = 1; i < times.length; i += 1) assert.ok(times[i] - times[i - 1] <= REFRAME_DEFAULTS.keyframeInterval + 1e-9)
  const scaledWidth = 1080 * (result.transform.scaleX / 100)
  const limit = (scaledWidth - 1080) / 2 + 0.01
  for (const frame of result.keyframes.positionX) {
    assert.ok(Math.abs(frame.value) <= limit, `${frame.value} within ±${limit}`)
    assert.ok(['linear', 'easeInOut', 'hold'].includes(frame.easing))
  }
  // Subject moves right → picture moves left over time.
  assert.ok(result.keyframes.positionX.at(-1).value < result.keyframes.positionX[0].value)
  assert.equal(result.transform.scaleX, result.transform.scaleY)
})

test('keyframes honour clip speed and trim via sourceTimeAt', () => {
  const samples = Array.from({ length: 21 }, (_, i) => ({ time: 10 + i * 0.5, x: i < 10 ? 0.25 : 0.75, y: 0.5 }))
  const smoothed = smoothSubjectTrack(samples, { smoothingSeconds: 0, deadZone: 0, maxPanSpeed: 100 })
  const result = buildReframeKeyframes({ track: smoothed, clipDuration: 2.5, sourceTimeAt: (t) => 10 + t * 4, ...WIDE, ...VERTICAL })
  const first = result.keyframes.positionX[0].value
  const last = result.keyframes.positionX.at(-1).value
  assert.ok(first > 0 && last < 0, `${first} → ${last}`)
})

test('scene cut inside a clip becomes a hold then a jump', () => {
  const samples = [
    ...Array.from({ length: 12 }, (_, i) => ({ time: i * 0.25, x: 0.2, y: 0.5 })),
    ...Array.from({ length: 12 }, (_, i) => ({ time: 3 + i * 0.25, x: 0.8, y: 0.5 })),
  ]
  const smoothed = smoothSubjectTrack(samples, { cuts: [3.1] })
  const result = buildReframeKeyframes({ track: smoothed, clipDuration: 6, ...WIDE, ...VERTICAL, fps: 25 })
  const frames = result.keyframes.positionX
  const holdIndex = frames.findIndex((frame) => frame.easing === 'hold')
  assert.ok(holdIndex >= 0, JSON.stringify(frames))
  const hold = frames[holdIndex]
  const jump = frames[holdIndex + 1]
  assert.ok(Math.abs(jump.time - 3.1) < 0.01, `jump at ${jump.time}`)
  assert.ok(Math.abs(hold.time - (3.1 - 1 / 25)) < 0.01)
  assert.ok(hold.value > 0 && jump.value < 0)
})

test('clips shorter than one second get one static framing', () => {
  const smoothed = smoothSubjectTrack([{ time: 0, x: 0.7, y: 0.5 }, { time: 0.4, x: 0.72, y: 0.5 }, { time: 0.8, x: 0.71, y: 0.5 }])
  const result = buildReframeKeyframes({ track: smoothed, clipDuration: 0.8, ...WIDE, ...VERTICAL })
  assert.equal(result.isStatic, true)
  assert.deepEqual(result.keyframes, {})
  assert.ok(result.transform.positionX < 0)
})

test('still subject collapses to a static transform', () => {
  const smoothed = smoothSubjectTrack(Array.from({ length: 20 }, (_, i) => ({ time: i * 0.25, x: 0.5, y: 0.5 })))
  const result = buildReframeKeyframes({ track: smoothed, clipDuration: 5, ...WIDE, ...VERTICAL })
  assert.equal(result.isStatic, true)
  assert.equal(result.keyframeCount, 0)
})

test('mask → center adapter follows the largest, most central subject', () => {
  // 10x6 grid with a big blob on the right and a small one on the left.
  const width = 10
  const height = 6
  const data = new Uint8Array(width * height)
  const fill = (x0, x1, y0, y1) => { for (let y = y0; y <= y1; y += 1) for (let x = x0; x <= x1; x += 1) data[y * width + x] = 255 }
  fill(6, 8, 1, 4)
  fill(0, 0, 0, 0)
  const blobs = findMaskBlobs({ width, height, data })
  assert.equal(blobs.length, 2)
  const subject = pickSubjectBlob(blobs, { minArea: 0 })
  assert.ok(Math.abs(subject.cx - 0.75) < 1e-9)
  assert.ok(Math.abs(subject.cy - 0.5) < 1e-9)
})

test('mocked SAM3 job result (bounding boxes) → samples with continuity', () => {
  const fixture = [
    { time: 0, boxes: [{ x: 0.1, y: 0.2, width: 0.2, height: 0.6 }, { x: 0.7, y: 0.3, width: 0.1, height: 0.3 }] },
    { time: 0.5, boxes: [] },
    { time: 1, boxes: [{ x: 0.15, y: 0.2, width: 0.2, height: 0.6 }, { x: 0.6, y: 0.2, width: 0.21, height: 0.6 }] },
  ]
  const samples = maskFramesToSamples(fixture)
  assert.equal(samples.length, 3)
  assert.ok(Math.abs(samples[0].x - 0.2) < 1e-9)
  assert.equal(samples[1].x, null)
  // Two similar subjects: stays with the one it was following.
  assert.ok(Math.abs(samples[2].x - 0.25) < 1e-9, `followed ${samples[2].x}`)
  assert.equal(boxesToBlobs([{ x: 0, y: 0, width: 0, height: 1 }]).length, 0)
})

test('motion fallback finds a moving bright square and flags a scene cut', () => {
  const width = 32
  const height = 18
  const frames = []
  const frame = (fn) => { const f = new Uint8Array(width * height); for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) f[y * width + x] = fn(x, y); return f }
  for (let i = 0; i < 6; i += 1) {
    const left = 4 + i * 2
    frames.push(frame((x, y) => (x >= left && x < left + 4 && y >= 7 && y < 11 ? 230 : 30)))
  }
  // Hard cut to a bright frame with a dark square on the right.
  for (let i = 0; i < 3; i += 1) frames.push(frame((x, y) => (x >= 24 && x < 28 && y >= 6 && y < 10 ? 20 : 200)))
  const data = new Uint8Array(frames.length * width * height)
  frames.forEach((f, i) => data.set(f, i * width * height))
  const { samples, cuts } = analyzeLumaFrames({ data, width, height, fps: 4, startTime: 2 })
  assert.equal(samples.length, 9)
  assert.deepEqual(cuts, [3.5])
  assert.ok(samples[3].x > 0.3 && samples[3].x < 0.55, `moving square at ${samples[3].x}`)
  assert.ok(samples[8].x > 0.7, `after the cut: ${samples[8].x}`)
})

test('stored record round-trips and drives the follow-subject export rect', () => {
  const smoothed = smoothSubjectTrack(Array.from({ length: 9 }, (_, i) => ({ time: i * 0.5, x: 0.8, y: 0.5 })))
  const record = createReframeRecord({ track: smoothed, method: 'motion', ...WIDE, range: [0, 4] })
  const restored = readReframeRecord(JSON.parse(JSON.stringify(record)))
  assert.ok(restored)
  const rect = getBaseDrawRect(1920, 1080, 1080, 1920, 'fill')
  const followed = getFollowSubjectRect(rect, { track: restored, sourceTime: 1, canvasWidth: 1080, canvasHeight: 1920 })
  assert.ok(followed.x < rect.x, 'moved left to show the right-hand subject')
  assert.ok(followed.x >= 1080 - followed.width - 1e-9 && followed.x <= 0)
  assert.equal(followed.y, rect.y)
  const edge = getFollowSubjectRect(rect, { track: { points: [{ time: 0, x: 1, y: 0.5, segment: 0 }], cuts: [] }, sourceTime: 0, canvasWidth: 1080, canvasHeight: 1920 })
  assert.ok(Math.abs(edge.x - (1080 - rect.width)) < 1e-9)
  assert.equal(readReframeRecord({ version: 99, points: [] }), null)
})

test('eligibility and rotated sources', () => {
  const clip = { id: 'c', type: 'video', assetId: 'a', transform: {} }
  assert.deepEqual(checkAutoReframeEligibility({ clip, ...WIDE, ...VERTICAL }), { ok: true, reason: '', aspectDiffers: true })
  assert.equal(checkAutoReframeEligibility({ clip, ...WIDE, frameWidth: 1920, frameHeight: 1080 }).aspectDiffers, false)
  assert.equal(checkAutoReframeEligibility({ clip: { ...clip, type: 'image' }, ...WIDE, ...VERTICAL }).ok, false)
  assert.equal(checkAutoReframeEligibility({ clip: { ...clip, transform: { rotation: 90 } }, ...WIDE, ...VERTICAL }).ok, false)
  assert.equal(checkAutoReframeEligibility({ clip: { ...clip, transform: { rotation: 360 } }, ...WIDE, ...VERTICAL }).ok, true)
  assert.equal(checkAutoReframeEligibility({ clip: { ...clip, keyframes: { scaleX: [{ time: 0, value: 100 }] } }, ...WIDE, ...VERTICAL }).ok, false)
  assert.equal(aspectDiffers({ sourceWidth: 1920, sourceHeight: 1080, frameWidth: 1280, frameHeight: 720 }), false)
  // Phone video stored as 1920x1080 with 90° rotation; frames decode upright.
  assert.deepEqual(orientSourceSize({ width: 1920, height: 1080 }, { width: 72, height: 128 }), { width: 1080, height: 1920 })
  assert.deepEqual(orientSourceSize({ width: 1920, height: 1080 }, { width: 128, height: 72 }), { width: 1920, height: 1080 })
})
