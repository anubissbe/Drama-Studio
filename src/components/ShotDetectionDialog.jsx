import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bookmark, Clapperboard, Loader2, Scissors, X } from 'lucide-react'
import useAssetsStore from '../stores/assetsStore'
import useTimelineStore from '../stores/timelineStore'
import useShotDetectionStore from '../stores/shotDetectionStore'
import { detectShotsInAsset, getCachedShotScores } from '../services/shotDetection'
import { pickShotCuts, sensitivityToThreshold } from '../utils/shotDetection.mjs'
import { applyShotSplitToClips, getClipTimeScale, getShotClipBlocker, mapSourceCutsToClipTimes, planShotMarkers } from '../utils/shotSplit.mjs'

const buttonClass = 'inline-flex items-center gap-1.5 rounded-sm border border-sf-dark-600 bg-sf-dark-800 px-3 py-2 text-xs disabled:opacity-40 hover:bg-sf-dark-700'
const primaryClass = `${buttonClass} border-sf-accent! bg-sf-accent! text-sf-accent-on! hover:bg-sf-accent-hover!`

function ShotStrip({ cuts, start, end }) {
  const span = end - start
  if (!(span > 0)) return null
  return (
    <div className="relative h-6 rounded-sm bg-sf-dark-800 border border-sf-dark-600 overflow-hidden" aria-hidden="true" data-testid="shot-strip">
      {cuts.map((time) => (
        <span key={time} className="absolute top-0 bottom-0 w-px bg-sf-accent" style={{ left: `${((time - start) / span) * 100}%` }} />
      ))}
    </div>
  )
}

function ShotDetectionDialogBody({ request, onClose }) {
  const asset = useAssetsStore((state) => (state.assets || []).find((candidate) => candidate.id === request.assetId) || null)
  const clips = useTimelineStore((state) => state.clips)
  const tracks = useTimelineStore((state) => state.tracks)
  const timelineFps = useTimelineStore((state) => state.timelineFps)
  const { sensitivity, minShotSeconds, setSensitivity, setMinShotSeconds } = useShotDetectionStore()
  const [result, setResult] = useState(() => getCachedShotScores(asset))
  const [progress, setProgress] = useState(null)
  const [message, setMessage] = useState('')
  const abortRef = useRef(null)
  const dialogRef = useRef(null)

  const clip = request.clipId ? (clips || []).find((candidate) => candidate.id === request.clipId) || null : null
  const targetClips = useMemo(() => (request.clipId
    ? (clip ? [clip] : [])
    : (clips || []).filter((candidate) => candidate.assetId === request.assetId && candidate.type === 'video')), [request, clip, clips])
  const tracksById = useMemo(() => new Map((tracks || []).map((track) => [track.id, track])), [tracks])

  const run = () => {
    if (!asset) return
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setMessage('')
    setProgress(0)
    detectShotsInAsset(asset, { signal: controller.signal, onProgress: (value) => setProgress(value) })
      .then((next) => { if (abortRef.current === controller) setResult(next) })
      .catch((error) => {
        if (abortRef.current !== controller) return
        setMessage(error?.code === 'SHOT_DETECTION_CANCELLED' ? 'Stopped. No changes were made.' : (error?.message || 'Could not look for shots in this video.'))
      })
      .finally(() => { if (abortRef.current === controller) { abortRef.current = null; setProgress(null) } })
  }

  // Opening the dialog is the request: start right away unless cached.
  // Deferred a tick so a development double-mount does not start and cancel a job.
  useEffect(() => {
    const timer = result ? null : globalThis.setTimeout(run, 0)
    return () => { if (timer) globalThis.clearTimeout(timer); abortRef.current?.abort() }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => { dialogRef.current?.focus() }, [])

  const busy = progress !== null
  const cuts = useMemo(() => (result
    ? pickShotCuts(result.scores, { threshold: sensitivityToThreshold(sensitivity), minShotSeconds, duration: result.duration })
    : []), [result, sensitivity, minShotSeconds])
  const cutTimes = useMemo(() => cuts.map((cut) => cut.time), [cuts])

  const view = useMemo(() => {
    if (clip) {
      const start = Number(clip.trimStart) || 0
      const end = Number.isFinite(Number(clip.trimEnd)) ? Number(clip.trimEnd) : start + (Number(clip.duration) || 0) * getClipTimeScale(clip)
      return { start, end, inRange: cutTimes.filter((time) => time > start && time < end) }
    }
    const end = Number(result?.duration) || Number(asset?.duration) || 0
    return { start: 0, end, inRange: cutTimes }
  }, [clip, cutTimes, result, asset])

  const splittable = targetClips.filter((candidate) => !getShotClipBlocker(candidate, tracksById.get(candidate.trackId)))
  const timelineCutCount = splittable.reduce((total, candidate) => total + mapSourceCutsToClipTimes(candidate, cutTimes, timelineFps).length, 0)
  const clipBlocker = clip ? getShotClipBlocker(clip, tracksById.get(clip.trackId)) : null
  // Markers leave the clips alone, so a locked or sync-locked clip can still be marked.
  const plannedMarkers = useMemo(() => planShotMarkers({ clips, timelineFps }, targetClips.map((candidate) => candidate.id), cutTimes),
    [clips, timelineFps, targetClips, cutTimes])

  const addMarkers = () => {
    const state = useTimelineStore.getState()
    const markers = planShotMarkers(state, targetClips.map((candidate) => candidate.id), cutTimes)
    if (!markers.length) { setMessage('No shot changes fall inside the clips on the timeline.'); return }
    state.addMarkersBatch(markers)
    onClose()
  }
  const split = () => {
    const getAsset = (id) => useAssetsStore.getState().getAssetById?.(id) || null
    const outcome = applyShotSplitToClips(useTimelineStore, splittable.map((candidate) => candidate.id), cutTimes, getAsset)
    if (!outcome.ok) { setMessage(outcome.reason); return }
    onClose()
  }

  if (!asset) {
    return <p className="text-xs text-sf-text-secondary">This media is no longer in the project.</p>
  }
  const shotCount = view.inRange.length + 1
  const noTimelineUse = !clip && targetClips.length === 0

  return (
    <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="shot-detection-title" data-testid="shot-detection-dialog"
      className="w-full max-w-lg rounded-xl border border-sf-dark-600 bg-sf-dark-900 p-5 text-sf-text-primary shadow-2xl space-y-4 outline-hidden"
      onKeyDown={(event) => { event.stopPropagation(); if (event.key === 'Escape') onClose() }} onKeyUp={(event) => event.stopPropagation()}>
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id="shot-detection-title" className="text-base font-semibold flex items-center gap-2"><Clapperboard className="w-4 h-4 text-sf-accent" />Detect shots</h2>
          <p className="text-xs text-sf-text-muted mt-1">Finds the cuts inside “{clip?.name || asset.name}”. Nothing changes until you pick what to do with them.</p>
        </div>
        <button type="button" aria-label="Close" onClick={onClose} className="rounded-sm p-1 text-sf-text-muted hover:bg-sf-dark-700"><X className="w-4 h-4" /></button>
      </div>

      {busy ? (
        <div className="space-y-2" role="status">
          <div className="flex items-center gap-2 text-xs text-sf-text-secondary"><Loader2 className="w-3 h-3 animate-spin" />Looking for shots… {Math.round((progress || 0) * 100)}%</div>
          <div className="h-1.5 rounded-sm bg-sf-dark-700 overflow-hidden"><div className="h-full bg-sf-accent transition-[width]" style={{ width: `${Math.round((progress || 0) * 100)}%` }} /></div>
          <button type="button" className={buttonClass} onClick={() => abortRef.current?.abort()}>Cancel</button>
        </div>
      ) : result ? (
        <>
          <div className="space-y-2">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-medium">{shotCount} shot{shotCount === 1 ? '' : 's'} found</span>
              <span className="text-sf-text-muted">{view.inRange.length} cut{view.inRange.length === 1 ? '' : 's'}{clip ? ' inside this clip' : ''}</span>
            </div>
            <ShotStrip cuts={view.inRange} start={view.start} end={view.end} />
          </div>
          <label className="block text-xs space-y-1">
            <span className="flex justify-between"><span>Sensitivity</span><span className="text-sf-text-muted">{sensitivity < 40 ? 'Hard cuts only' : sensitivity < 75 ? 'Balanced' : 'Also soft changes'}</span></span>
            <input aria-label="Shot detection sensitivity" type="range" min="0" max="100" step="1" value={sensitivity}
              onChange={(event) => setSensitivity(event.target.value)} className="block w-full accent-sf-accent" />
          </label>
          <label className="block text-xs space-y-1">
            <span className="flex justify-between"><span>Shortest shot</span><span className="text-sf-text-muted">{minShotSeconds.toFixed(1)} s</span></span>
            <input aria-label="Shortest shot length" type="range" min="0.1" max="3" step="0.1" value={minShotSeconds}
              onChange={(event) => setMinShotSeconds(event.target.value)} className="block w-full accent-sf-accent" />
          </label>
        </>
      ) : (
        <button type="button" className={buttonClass} onClick={run}>Try again</button>
      )}

      {result && !busy && noTimelineUse && (
        <p className="text-xs text-sf-text-muted">Put this video on the timeline to split it or mark its shots. The result is kept, so that will be instant.</p>
      )}
      {result && !busy && clipBlocker && <p className="text-xs text-sf-text-muted">{clipBlocker}</p>}
      <p role="status" className="text-xs text-sf-text-secondary min-h-4">{message}</p>

      <div className="flex flex-wrap justify-end gap-2 border-t border-sf-dark-700 pt-4">
        <button type="button" className={buttonClass} onClick={onClose}>Close</button>
        <button type="button" className={buttonClass} disabled={!result || busy || plannedMarkers.length === 0} onClick={addMarkers}
          title="One marker on the timeline at every cut. One Undo removes them.">
          <Bookmark className="w-3 h-3" />Add markers
        </button>
        <button type="button" className={primaryClass} disabled={!result || busy || timelineCutCount === 0} onClick={split}
          title="Razor the clip at every cut. Linked sound is cut too. One Undo puts it back.">
          <Scissors className="w-3 h-3" />{clip || splittable.length <= 1 ? 'Split clip at shots' : `Split ${splittable.length} clips at shots`}
        </button>
      </div>
    </div>
  )
}

/** Mounted once in App; opened with useShotDetectionStore.openShotDetection. */
export default function ShotDetectionDialog() {
  const request = useShotDetectionStore((state) => state.request)
  const close = useShotDetectionStore((state) => state.closeShotDetection)
  if (!request || typeof document === 'undefined') return null
  return createPortal(
    <div className="fixed inset-0 z-[1500] flex items-center justify-center bg-black/70 p-5" onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget) close() }}>
      <ShotDetectionDialogBody key={`${request.assetId}:${request.clipId || ''}`} request={request} onClose={close} />
    </div>,
    document.body,
  )
}
