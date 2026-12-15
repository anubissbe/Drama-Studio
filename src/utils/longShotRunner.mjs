// Long Shot runner: generates the planned segments one after another.
//
// The route-specific work (queue a local ComfyUI job, or run on Comfy Cloud)
// is injected as runSegment, so the chaining and cancel rules are testable
// with a fake. Segment N+1 always starts from the last frame of segment N.
// Cancel is honoured between segments: the one already running finishes and
// every finished segment is kept.

import { getChainFrameTime } from './longShotPlan.mjs'
import { keyframeNeededForSegment } from './nsfwKeyframes.mjs'

/**
 * @param {object} options
 * @param {object} options.plan            buildLongShotPlan() result
 * @param {object} options.startSource     where segment 1 starts: { kind: 'timeline-frame' } or { kind: 'asset', assetId, frameTime }
 * @param {(request: object) => Promise<{ assetId: string, durationSeconds?: number }>} options.runSegment
 * @param {{ mode: string, workflowId: string, prompt?: string }|null} [options.keyframes]  stills to make before a segment starts
 * @param {() => boolean} [options.isCancelled]
 * @param {(event: object) => void} [options.onEvent]
 * @returns {Promise<{ status: 'done'|'cancelled'|'failed', finished: object[], error: string }>}
 */
export async function runLongShot({ plan, startSource, runSegment, keyframes = null, isCancelled = () => false, onEvent = () => {}, continueOnError = false } = {}) {
  const finished = []
  const failures = []
  const segments = Array.isArray(plan?.segments) ? plan.segments : []
  const emit = (event) => { try { onEvent(event) } catch { /* a UI listener must not stop the run */ } }
  if (!segments.length || typeof runSegment !== 'function') {
    return { status: 'failed', finished, failures, error: 'There is nothing to generate.' }
  }

  for (const segment of segments) {
    if (segment.index > 0 && isCancelled()) {
      emit({ type: 'cancelled', finishedCount: finished.length })
      return { status: 'cancelled', finished, error: '' }
    }
    // A cut plan (storyboard, own still per shot) never continues the previous
    // video, even where one finished: every shot starts on its own picture.
    const previous = plan.chained === false ? null : (finished[finished.length - 1] || null)
    const startFrom = previous
      ? {
        kind: 'asset',
        assetId: previous.assetId,
        frameTime: getChainFrameTime(previous.durationSeconds || plan.segments[previous.index].generateSeconds, plan.fps),
        fromSegment: previous.index,
      }
      : startSource
    // A generated opening still replaces the start picture for the segments
    // that ask for one; the route decides how it is made.
    const keyframe = keyframes?.workflowId && keyframeNeededForSegment(keyframes.mode, segment.index)
      ? { mode: keyframes.mode, model: keyframes.model, cloudModel: keyframes.cloudModel, workflowId: keyframes.workflowId, ...(keyframes.tame ? { tame: true } : {}), ...(segment.keyframePrompt ? { prompt: segment.keyframePrompt } : {}) }
      : null
    emit({ type: 'segment-start', index: segment.index, count: segments.length, startFrom, keyframe })
    let result
    try {
      result = await runSegment({ segment, index: segment.index, count: segments.length, prompt: segment.prompt, durationSeconds: segment.generateSeconds, startFrom, keyframe })
    } catch (error) {
      const message = error?.message || String(error)
      emit({ type: 'failed', index: segment.index, error: message })
      // A storyboard is made of independent shots: one refused shot should not
      // throw away the others. A chained take has to stop, the next segment
      // needs this one's last frame.
      if (!continueOnError) return { status: 'failed', finished, failures, error: message }
      failures.push({ index: segment.index, error: message })
      emit({ type: 'segment-failed', index: segment.index, count: segments.length, error: message })
      continue
    }
    if (!result?.assetId) {
      const message = `Segment ${segment.index + 1} finished without a video.`
      emit({ type: 'failed', index: segment.index, error: message })
      if (!continueOnError) return { status: 'failed', finished, failures, error: message }
      failures.push({ index: segment.index, error: message })
      emit({ type: 'segment-failed', index: segment.index, count: segments.length, error: message })
      continue
    }
    const durationSeconds = Number(result.durationSeconds) > 0 ? Number(result.durationSeconds) : segment.generateSeconds
    finished.push({ index: segment.index, assetId: result.assetId, durationSeconds })
    emit({ type: 'segment-done', index: segment.index, count: segments.length, assetId: result.assetId })
  }
  if (failures.length) {
    emit({ type: 'done', finishedCount: finished.length, failedCount: failures.length })
    return { status: finished.length ? 'partial' : 'failed', finished, failures, error: failures[0]?.error || '' }
  }
  emit({ type: 'done', finishedCount: finished.length })
  return { status: 'done', finished, failures, error: '' }
}
