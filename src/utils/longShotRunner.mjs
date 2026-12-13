// Long Shot runner: generates the planned segments one after another.
//
// The route-specific work (queue a local ComfyUI job, or run on Comfy Cloud)
// is injected as runSegment, so the chaining and cancel rules are testable
// with a fake. Segment N+1 always starts from the last frame of segment N.
// Cancel is honoured between segments: the one already running finishes and
// every finished segment is kept.

import { getChainFrameTime } from './longShotPlan.mjs'

/**
 * @param {object} options
 * @param {object} options.plan            buildLongShotPlan() result
 * @param {object} options.startSource     where segment 1 starts: { kind: 'timeline-frame' } or { kind: 'asset', assetId, frameTime }
 * @param {(request: object) => Promise<{ assetId: string, durationSeconds?: number }>} options.runSegment
 * @param {() => boolean} [options.isCancelled]
 * @param {(event: object) => void} [options.onEvent]
 * @returns {Promise<{ status: 'done'|'cancelled'|'failed', finished: object[], error: string }>}
 */
export async function runLongShot({ plan, startSource, runSegment, isCancelled = () => false, onEvent = () => {} } = {}) {
  const finished = []
  const segments = Array.isArray(plan?.segments) ? plan.segments : []
  const emit = (event) => { try { onEvent(event) } catch { /* a UI listener must not stop the run */ } }
  if (!segments.length || typeof runSegment !== 'function') {
    return { status: 'failed', finished, error: 'There is nothing to generate.' }
  }

  for (const segment of segments) {
    if (segment.index > 0 && isCancelled()) {
      emit({ type: 'cancelled', finishedCount: finished.length })
      return { status: 'cancelled', finished, error: '' }
    }
    const previous = finished[finished.length - 1] || null
    const startFrom = previous
      ? {
        kind: 'asset',
        assetId: previous.assetId,
        frameTime: getChainFrameTime(previous.durationSeconds || plan.segments[previous.index].generateSeconds, plan.fps),
        fromSegment: previous.index,
      }
      : startSource
    emit({ type: 'segment-start', index: segment.index, count: segments.length, startFrom })
    let result
    try {
      result = await runSegment({ segment, index: segment.index, count: segments.length, prompt: segment.prompt, durationSeconds: segment.generateSeconds, startFrom })
    } catch (error) {
      const message = error?.message || String(error)
      emit({ type: 'failed', index: segment.index, error: message })
      return { status: 'failed', finished, error: message }
    }
    if (!result?.assetId) {
      const message = `Segment ${segment.index + 1} finished without a video.`
      emit({ type: 'failed', index: segment.index, error: message })
      return { status: 'failed', finished, error: message }
    }
    const durationSeconds = Number(result.durationSeconds) > 0 ? Number(result.durationSeconds) : segment.generateSeconds
    finished.push({ index: segment.index, assetId: result.assetId, durationSeconds })
    emit({ type: 'segment-done', index: segment.index, count: segments.length, assetId: result.assetId })
  }
  emit({ type: 'done', finishedCount: finished.length })
  return { status: 'done', finished, error: '' }
}
