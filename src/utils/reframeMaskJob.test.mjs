import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  REFRAME_MASK_MAX_FRAMES,
  applyMaskSampling,
  getMaskJobError,
  getMaskJobImages,
  planMaskSampling,
  rgbaToLumaGrid,
  timeMaskFrames,
} from './reframeMaskJob.mjs'
import { maskFramesToSamples, smoothSubjectTrack, sampleTrackAt } from './reframePath.mjs'

const bundled = JSON.parse(readFileSync(new URL('../../public/workflows/mask_generation_text_prompt.json', import.meta.url), 'utf8'))

test('sampling: 2 frames/s for short clips, capped frame count for long ones', () => {
  assert.deepEqual(planMaskSampling(10), { rate: 2, frameLoadCap: 21 })
  const long = planMaskSampling(600)
  assert.ok(long.rate < 2)
  assert.ok(long.frameLoadCap <= REFRAME_MASK_MAX_FRAMES)
  assert.ok(planMaskSampling(0).frameLoadCap >= 1)
})

test('sampling is applied to the bundled SAM3 workflow video loader only', () => {
  const workflow = applyMaskSampling(bundled, { rate: 2, frameLoadCap: 21 })
  assert.equal(workflow['8'].class_type, 'VHS_LoadVideo')
  assert.equal(workflow['8'].inputs.force_rate, 2)
  assert.equal(workflow['8'].inputs.frame_load_cap, 21)
  assert.equal(workflow['8'].inputs.skip_first_frames, 0)
  assert.equal(bundled['8'].inputs.force_rate, 0, 'input workflow untouched')
  const still = applyMaskSampling({ 8: { class_type: 'LoadImage', inputs: { image: 'a.png' } } }, { rate: 2, frameLoadCap: 3 })
  assert.deepEqual(still['8'].inputs, { image: 'a.png' })
})

// Mocked ComfyUI /history entry for a finished SAM3 job.
const finishedEntry = {
  status: { status_str: 'success', completed: true, messages: [] },
  outputs: {
    5: { images: [
      { filename: 'DramaStudioReframe_1_00001_.png', subfolder: '', type: 'output' },
      { filename: 'DramaStudioReframe_1_00002_.png', subfolder: '', type: 'output' },
      { filename: 'OtherJob_00001_.png', subfolder: '', type: 'output' },
    ] },
  },
}

test('mocked SAM3 job: images in order, timed from the clip range start', () => {
  const images = getMaskJobImages(finishedEntry, 'DramaStudioReframe_1')
  assert.deepEqual(images.map((image) => image.filename), ['DramaStudioReframe_1_00001_.png', 'DramaStudioReframe_1_00002_.png'])
  const timed = timeMaskFrames(images, { startSeconds: 12, rate: 2 })
  assert.deepEqual(timed.map((image) => image.time), [12, 12.5])
  assert.equal(getMaskJobImages({ outputs: { 9: { images: [{ filename: 'x.png' }] } } }).length, 1)
  assert.deepEqual(getMaskJobImages({}), [])
})

test('mocked SAM3 job error surfaces the ComfyUI message', () => {
  assert.equal(getMaskJobError(finishedEntry), null)
  const failed = { status: { status_str: 'error', messages: [['execution_error', { exception_message: 'SAM3 model not found' }]] } }
  assert.equal(getMaskJobError(failed), 'SAM3 model not found')
  assert.match(getMaskJobError({ status: { status_str: 'error' } }), /ComfyUI/)
})

test('decoded mask frames (RGBA) → subject centers → smooth path', () => {
  const width = 16
  const height = 9
  const maskFrame = (left) => {
    const rgba = new Uint8ClampedArray(width * height * 4)
    for (let y = 2; y < 7; y += 1) {
      for (let x = left; x < left + 3; x += 1) {
        const i = (y * width + x) * 4
        rgba[i] = rgba[i + 1] = rgba[i + 2] = 255
        rgba[i + 3] = 255
      }
    }
    return rgbaToLumaGrid({ width, height, data: rgba })
  }
  const frames = [0, 2, 4, 6, 8, 10].map((left, index) => ({ time: index * 0.5, grid: maskFrame(left) }))
  const samples = maskFramesToSamples(frames)
  assert.equal(samples.length, 6)
  assert.ok(Math.abs(samples[0].x - 1.5 / 16) < 1e-9)
  assert.ok(Math.abs(samples[5].x - 11.5 / 16) < 1e-9)
  assert.ok(Math.abs(samples[0].y - 0.5) < 1e-9)
  const path = smoothSubjectTrack(samples, { deadZone: 0, maxPanSpeed: 1, smoothingSeconds: 0 })
  assert.ok(sampleTrackAt(path, 2.5).x > sampleTrackAt(path, 0).x)
})
