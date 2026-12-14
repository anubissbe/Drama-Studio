import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Check, Loader2 } from 'lucide-react'
import useTimelineStore from '../stores/timelineStore'
import {
  cancelStabilization,
  prepareStabilizedMedia,
  stabilizeClip,
  turnOffStabilization,
  updateStabilizationSettings,
} from '../services/stabilization'
import { FRAME_SAMPLING_MODE, getRequiredOpticalFlowHandleSeconds, normalizeFrameSamplingMode } from '../utils/frameSampling'
import {
  STABILIZATION_CROP_MODE,
  STABILIZATION_ENGINE,
  STABILIZATION_SMOOTHING,
  getStabilizationClipState,
  normalizeStabilizationSettings,
} from '../utils/stabilization.mjs'
import { createSettledCommit } from '../utils/settledCommit.mjs'

const PHASE_LABEL = {
  analyzing: 'Analyzing camera motion',
  stabilizing: 'Stabilizing',
}

/** Inspector › Motion › Stabilize, for one selected video clip. */
export default function StabilizeInspector({ clip }) {
  const [uiError, setUiError] = useState(null)
  const settings = normalizeStabilizationSettings(clip?.stabilization)
  const [smoothingDraft, setSmoothingDraft] = useState(settings.smoothing)
  const handleSeconds = useTimelineStore((state) => getRequiredOpticalFlowHandleSeconds(clip, state.transitions, state.clips))
  const status = getStabilizationClipState(clip, { handleSeconds })
  const reuseAttemptRef = useRef(null)
  // Arrow keys commit once the user stops pressing them: a commit per keyup
  // started a rebuild per step and disabled the slider, losing later presses.
  const smoothingCommitRef = useRef(null)
  if (!smoothingCommitRef.current) smoothingCommitRef.current = createSettledCommit()

  useEffect(() => { setSmoothingDraft(settings.smoothing) }, [clip?.id, settings.smoothing])
  // Switching clips or closing the Inspector keeps a pending keyboard change.
  useEffect(() => () => { smoothingCommitRef.current?.flush() }, [clip?.id])
  useEffect(() => { setUiError(null) }, [clip?.id])

  // After an undo, a trim within the handles or a project reopen the file for
  // these settings may already exist: reconnect it without starting work.
  const reuseKey = status.state === 'needs-build'
    ? `${clip?.id}|${clip?.assetId}|${settings.smoothing}|${settings.cropMode}|${clip?.trimStart}|${clip?.trimEnd}`
    : null
  useEffect(() => {
    if (!reuseKey || reuseAttemptRef.current === reuseKey) return
    reuseAttemptRef.current = reuseKey
    prepareStabilizedMedia(clip.id, { allowBuild: false }).catch(() => {})
  }, [reuseKey, clip?.id])

  if (!clip || clip.type !== 'video') return null

  const run = async (action) => {
    setUiError(null)
    try {
      await action()
    } catch (error) {
      if (!/cancelled/i.test(error?.message || '')) setUiError(error?.message || 'Stabilize could not run.')
    }
  }

  const commitSmoothing = (value) => {
    smoothingCommitRef.current.cancel()
    if (!Number.isFinite(value) || value === settings.smoothing) return
    const clipId = clip.id
    void run(() => updateStabilizationSettings(clipId, { smoothing: value }))
  }
  const scheduleSmoothingCommit = (value) => {
    const clipId = clip.id
    const current = settings.smoothing
    smoothingCommitRef.current.schedule(() => {
      if (!Number.isFinite(value) || value === current) return
      void run(() => updateStabilizationSettings(clipId, { smoothing: value }))
    })
  }

  const progress = Math.round((status.progress || 0) * 100)
  const error = uiError || (status.state === 'failed' ? status.error : null)
  const opticalFlowOn = normalizeFrameSamplingMode(clip.frameSampling) === FRAME_SAMPLING_MODE.OPTICAL_FLOW

  return (
    <div className="space-y-2" data-testid="stabilize-inspector">
      <label className="flex items-center justify-between gap-2 text-[10px] font-medium text-sf-text-secondary">
        <span>Stabilize shaky footage</span>
        <input
          type="checkbox"
          checked={settings.enabled}
          onChange={(event) => void run(() => (event.target.checked ? stabilizeClip(clip.id) : turnOffStabilization(clip.id)))}
          aria-label="Stabilize"
        />
      </label>

      {!settings.enabled && (
        <p className="text-[10px] leading-relaxed text-sf-text-muted">
          Smooths out camera shake. Only the part of the clip you use is analyzed; the result is kept in the project cache.
        </p>
      )}

      {settings.enabled && (
        <>
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label htmlFor={`stabilize-smoothing-${clip.id}`} className="text-[10px] text-sf-text-muted">Smoothing</label>
              <span className="text-[10px] text-sf-text-secondary">{smoothingDraft}</span>
            </div>
            <input
              id={`stabilize-smoothing-${clip.id}`}
              type="range"
              min={STABILIZATION_SMOOTHING.MIN}
              max={STABILIZATION_SMOOTHING.MAX}
              step={1}
              value={smoothingDraft}
              disabled={status.state === 'working'}
              onChange={(event) => setSmoothingDraft(Number(event.target.value))}
              onPointerUp={(event) => commitSmoothing(Number(event.currentTarget.value))}
              onKeyUp={(event) => scheduleSmoothingCommit(Number(event.currentTarget.value))}
              onBlur={(event) => commitSmoothing(Number(event.currentTarget.value))}
              className="w-full accent-sf-accent disabled:opacity-50"
            />
            <div className="flex justify-between text-[9px] text-sf-text-muted">
              <span>Follow the camera</span>
              <span>Locked off</span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2">
            <label htmlFor={`stabilize-crop-${clip.id}`} className="text-[10px] text-sf-text-muted">Edges</label>
            <select
              id={`stabilize-crop-${clip.id}`}
              value={settings.cropMode}
              disabled={status.state === 'working'}
              onChange={(event) => void run(() => updateStabilizationSettings(clip.id, { cropMode: event.target.value }))}
              className="min-w-0 flex-1 max-w-36 bg-sf-dark-700 border border-sf-dark-600 rounded-sm px-2 py-1 text-[10px] text-sf-text-primary focus:outline-hidden focus:border-sf-accent disabled:opacity-50"
            >
              <option value={STABILIZATION_CROP_MODE.FILL}>Crop to fill</option>
              <option value={STABILIZATION_CROP_MODE.BORDERS}>Show borders</option>
            </select>
          </div>

          {status.state === 'working' && (
            <div className="space-y-1.5" role="status">
              <div className="flex items-center justify-between text-[10px] text-sf-text-secondary">
                <span className="flex items-center gap-1">
                  <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
                  {PHASE_LABEL[clip.stabilizedMedia?.phase] || 'Preparing'}
                </span>
                <span>{progress}%</span>
              </div>
              <div className="h-1 overflow-hidden rounded-sm bg-sf-dark-600">
                <div className="h-full bg-sf-accent transition-[width]" style={{ width: `${progress}%` }} />
              </div>
              <button
                type="button"
                onClick={() => void cancelStabilization(clip.id)}
                className="w-full rounded-sm border border-sf-dark-600 px-2 py-1 text-[10px] text-sf-text-secondary hover:border-sf-dark-500 hover:text-sf-text-primary"
              >
                Cancel
              </button>
              <p className="text-[10px] leading-relaxed text-sf-text-muted">The original plays until the stabilized version is ready.</p>
            </div>
          )}

          {status.state === 'checking' && (
            <div className="flex items-center gap-1.5 text-[10px] text-sf-text-secondary" role="status">
              <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" />
              Checking the saved stabilized file…
            </div>
          )}

          {status.state === 'ready' && (
            <div className="space-y-1">
              <div className="flex items-center gap-1 text-[10px] text-sf-accent">
                <Check className="w-3 h-3" aria-hidden="true" />
                Stabilized. Preview and export use the steady version.
              </div>
              {status.engine === STABILIZATION_ENGINE.DESHAKE && (
                <p className="text-[10px] text-sf-text-muted">Basic stabilization was used because the advanced filter is not available in this FFmpeg.</p>
              )}
            </div>
          )}

          {(status.state === 'missing' || status.state === 'needs-build' || status.state === 'failed') && (
            <div className="space-y-1.5">
              {status.state === 'missing' && (
                <div className="flex items-start gap-1.5 text-[10px] text-amber-300">
                  <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>The stabilized file is not on this computer. The original plays for now.</span>
                </div>
              )}
              {status.state === 'needs-build' && !error && (
                <div className="text-[10px] text-amber-300">
                  {clip.stabilizedMedia?.error || 'The clip changed since it was stabilized. The original plays for now.'}
                </div>
              )}
              {error && (
                <div className="flex items-start gap-1.5 text-[10px] text-red-300" role="alert">
                  <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
                  <span>{error}</span>
                </div>
              )}
              <button
                type="button"
                onClick={() => void run(() => prepareStabilizedMedia(clip.id, { allowBuild: true }))}
                className="w-full rounded-sm border border-sf-accent/50 bg-sf-accent/15 px-2 py-1.5 text-[10px] font-medium text-sf-text-primary hover:bg-sf-accent/25"
              >
                Stabilize again
              </button>
            </div>
          )}

          {opticalFlowOn && (
            <p className="text-[10px] leading-relaxed text-sf-text-muted">Optical Flow is on for this clip and uses the original footage.</p>
          )}
        </>
      )}

      {!settings.enabled && uiError && (
        <div className="flex items-start gap-1.5 text-[10px] text-red-300" role="alert">
          <AlertTriangle className="w-3 h-3 mt-0.5 shrink-0" aria-hidden="true" />
          <span>{uiError}</span>
        </div>
      )}
    </div>
  )
}
