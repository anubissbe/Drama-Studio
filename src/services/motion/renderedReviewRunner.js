// Motion Studio: "Check the finished cut". Mixes the Motion timeline's sound
// (the same program mix captions and Export's loudness check use), samples a
// frame every half second, and hands plain arrays to the pure rules in
// utils/motion/renderedReview.mjs. Runs locally; ComfyUI is not involved.
// Cancellable through an AbortSignal between every step.
import useProjectStore from '../../stores/projectStore'
import useTimelineStore from '../../stores/timelineStore'
import { mixTimelineAudioToWav } from '../timelineAudioMix'
import { captureTimelineFrameAt } from '../../utils/captureTimelineFrame'
import { hasAudioSolo, isAudioTrackAudible } from '../../utils/audioTrackAudibility'
import { measureIntegratedLoudness } from '../../utils/audioAnalysisDsp.mjs'
import {
  RENDERED_REVIEW_DEFAULTS,
  dipSpansFromTimeline,
  meanLumaFromRgba,
  musicSpansFromTimeline,
  programDurationOf,
  readWavMono,
  reviewRenderedCut,
  rmsWindowsFromSamples,
} from '../../utils/motion/renderedReview.mjs'

const LUMA_SIZE = 32

function abortError() {
  const error = new Error('Check cancelled.')
  error.name = 'AbortError'
  return error
}

async function lumaOfImage(file) {
  const { createImageBitmap, OffscreenCanvas, document } = globalThis
  if (typeof createImageBitmap !== 'function') return null
  const bitmap = await createImageBitmap(file)
  try {
    const height = Math.max(1, Math.round(LUMA_SIZE * (bitmap.height / Math.max(1, bitmap.width))))
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(LUMA_SIZE, height) : Object.assign(document.createElement('canvas'), { width: LUMA_SIZE, height })
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    if (!ctx) return null
    ctx.drawImage(bitmap, 0, 0, LUMA_SIZE, height)
    return meanLumaFromRgba(ctx.getImageData(0, 0, LUMA_SIZE, height).data)
  } finally {
    bitmap.close?.()
  }
}

function timelineHasAudibleAudio({ clips = [], tracks = [] }) {
  const anySolo = hasAudioSolo(tracks)
  const audible = new Set(tracks.filter((track) => track?.type === 'audio' && isAudioTrackAudible(track, anySolo)).map((track) => track.id))
  return clips.some((clip) => clip && clip.enabled !== false && clip.type === 'audio' && audible.has(clip.trackId))
}

async function measureAudio(check) {
  const mix = await mixTimelineAudioToWav({})
  check()
  const { samples, sampleRate } = readWavMono(await mix.blob.arrayBuffer())
  check()
  const windowSeconds = RENDERED_REVIEW_DEFAULTS.rmsWindowSeconds
  return {
    rms: rmsWindowsFromSamples(samples, sampleRate, windowSeconds),
    windowSeconds,
    integratedLufs: measureIntegratedLoudness([samples], sampleRate),
  }
}

/**
 * Check the built Motion timeline. Switches to it first when another
 * timeline is open. Resolves { findings, duration, checkedAt }; rejects with
 * an AbortError when the signal fires.
 */
export async function runRenderedReview({ timelineId, musicAssetIds = [], signal, onProgress } = {}) {
  const check = () => { if (signal?.aborted) throw abortError() }
  const report = (phase, done = 0, total = 0) => { if (typeof onProgress === 'function') onProgress({ phase, done, total }) }

  const project = useProjectStore.getState()
  if (timelineId && project.currentTimelineId !== timelineId) {
    if (!project.currentProject?.timelines?.some((timeline) => timeline.id === timelineId)) {
      throw new Error('The Motion timeline is no longer in this project. Press Create timeline again.')
    }
    const switched = await project.switchTimeline(timelineId)
    if (!switched) throw new Error('Could not open the Motion timeline.')
  }
  check()

  const timeline = useTimelineStore.getState()
  const clips = Array.isArray(timeline.clips) ? timeline.clips : []
  const tracks = Array.isArray(timeline.tracks) ? timeline.tracks : []
  const transitions = Array.isArray(timeline.transitions) ? timeline.transitions : []
  const duration = programDurationOf(clips)
  const musicSpans = musicSpansFromTimeline({ clips, tracks, musicAssetIds })
  const dips = dipSpansFromTimeline({ clips, transitions })

  // Sound
  report('audio')
  let audio = null
  let audioError = ''
  if (duration > 0 && timelineHasAudibleAudio({ clips, tracks })) {
    try {
      audio = await measureAudio(check)
    } catch (error) {
      if (error?.name === 'AbortError' || signal?.aborted) throw abortError()
      audioError = error?.message || String(error)
    }
  }
  check()

  // Picture
  const steps = Math.min(RENDERED_REVIEW_DEFAULTS.maxFrames, Math.ceil(duration / RENDERED_REVIEW_DEFAULTS.frameStepSeconds))
  const stepSeconds = steps > 0 ? Math.max(RENDERED_REVIEW_DEFAULTS.frameStepSeconds, duration / steps) : RENDERED_REVIEW_DEFAULTS.frameStepSeconds
  const luma = []
  const previousPlayhead = useTimelineStore.getState().playheadPosition
  try {
    for (let i = 0; i < steps; i += 1) {
      check()
      report('frames', i, steps)
      const time = Math.min(duration - 0.001, i * stepSeconds + 0.001)
      const visible = (useTimelineStore.getState().getActiveClipsAtTime?.(time) || []).some(({ track }) => track?.type === 'video')
      if (!visible) {
        // Nothing on any video track here: the export shows plain black.
        luma.push(0)
        continue
      }
      let value = null
      try {
        const frame = await captureTimelineFrameAt(time, { maxWidth: 160, maxHeight: 160, mimeType: 'image/jpeg', quality: 0.6, createBlobUrl: false, restorePlayhead: false })
        if (frame?.file) value = await lumaOfImage(frame.file)
      } catch {
        value = null
      }
      luma.push(value)
    }
  } finally {
    useTimelineStore.getState().setPlayheadPosition?.(previousPlayhead, { snap: false })
  }
  check()
  report('done', steps, steps)

  const findings = reviewRenderedCut({ duration, audio, audioError, frames: { luma, stepSeconds }, musicSpans, dips })
  return { findings, duration, checkedAt: new Date().toISOString() }
}
