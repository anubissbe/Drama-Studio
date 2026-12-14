import { useMemo, useState } from 'react'
import useTimelineStore from '../stores/timelineStore'
import {
  analyzePacing, describeCutToBeatsPlan, getBeatIntervalSeconds, getBeatTimes, pickCutToBeatsSelection, planCutToBeats,
} from '../utils/cutToBeats.mjs'
import ModalShell, { buttonClass, primaryButtonClass, fieldClass } from './audio/ModalShell'

const EVERY_OPTIONS = [1, 2, 4, 8]
const formatTime = (seconds) => {
  const safe = Math.max(0, Number(seconds) || 0)
  const minutes = Math.floor(safe / 60)
  return `${minutes}:${(safe - minutes * 60).toFixed(1).padStart(4, '0')}`
}

/**
 * "Cut to beats": lay the chosen clips end-to-end with every cut on a beat
 * marker, plus a pacing hint (average shot vs the beat). Planning is read-only
 * and re-runs on every timeline change; Apply is one undo step.
 */
export default function CutToBeatsDialog({ initialClipIds = [], onClose }) {
  const clips = useTimelineStore(state => state.clips)
  const tracks = useTimelineStore(state => state.tracks)
  const transitions = useTimelineStore(state => state.transitions)
  const markers = useTimelineStore(state => state.markers)
  const fps = useTimelineStore(state => state.timelineFps) || 24

  const selectionIds = useMemo(() => pickCutToBeatsSelection(useTimelineStore.getState().clips, initialClipIds), [initialClipIds])
  const hasPictureSelection = selectionIds.some(id => clips.find(clip => clip.id === id)?.type !== 'audio')
  const [scope, setScope] = useState(hasPictureSelection ? 'selection' : 'track')
  // The default track is picked once; later edits must not jump the choice.
  const [trackId, setTrackId] = useState(() => {
    const usable = tracks.filter(track => track.role !== 'captions')
    const picture = usable.filter(track => track.type === 'video')
    const withClips = [...picture].reverse().find(track => clips.some(clip => clip.trackId === track.id))
    return (withClips || picture[picture.length - 1] || usable[0])?.id || ''
  })
  const [every, setEvery] = useState(1)
  const [downbeats, setDownbeats] = useState(false)
  const [message, setMessage] = useState('')

  const beatTimes = useMemo(() => getBeatTimes(markers, fps), [markers, fps])
  const beatInterval = getBeatIntervalSeconds(beatTimes)
  const options = useMemo(() => ({
    ...(scope === 'selection' ? { clipIds: selectionIds } : { trackId }),
    everyNBeats: every, downbeatsOnly: downbeats, beatsPerBar: 4,
  }), [scope, selectionIds, trackId, every, downbeats])
  const plan = useMemo(() => planCutToBeats({ ...options, clips, tracks, transitions, markers, fps }),
    [options, clips, tracks, transitions, markers, fps])
  const pacingTrackId = plan.ok ? plan.track.id : (scope === 'track' ? trackId : undefined)
  const pacing = useMemo(() => analyzePacing({ clips, tracks, markers, fps, trackId: pacingTrackId }),
    [clips, tracks, markers, fps, pacingTrackId])
  const pacingAfter = useMemo(() => (plan.ok && plan.changed
    ? analyzePacing({ clips: plan.clips, tracks: plan.tracks, markers, fps, trackId: plan.track.id }) : null), [plan, markers, fps])

  const apply = () => {
    const result = useTimelineStore.getState().cutToBeats(options)
    if (result.ok && result.changed) onClose()
    else setMessage(result.reason || 'Cut to beats could not be applied.')
  }
  const jumpTo = (shot) => {
    const store = useTimelineStore.getState()
    store.selectClip?.(shot.clipId)
    store.setPlayheadPosition?.(shot.startTime, { snap: true })
  }

  return <ModalShell title="Cut to beats" titleId="cut-to-beats-title" testId="cut-to-beats-dialog" onClose={onClose}
    footer={<>
      <button className={buttonClass} onClick={onClose}>Close</button>
      <button className={primaryButtonClass} data-testid="cut-to-beats-apply" disabled={!plan.ok || !plan.changed} onClick={apply}>
        Cut {plan.ok && plan.changed ? plan.shots.length : 0} clip{plan.ok && plan.shots?.length === 1 ? '' : 's'} to the beat
      </button>
    </>}>
    <p className="text-xs text-sf-text-muted">
      Lays the clips end-to-end so every cut lands on a beat marker. Clips keep their order and only their tails are trimmed.
      A clip that would cover another goes to a new layer instead. One undo puts everything back.
    </p>
    <p className="text-xs" data-testid="cut-to-beats-beats">
      {beatTimes.length >= 2
        ? <>{beatTimes.length} beat markers · a beat every {beatInterval.toFixed(2)}s ({Math.round(60 / beatInterval)} BPM)</>
        : <span className="text-sf-warning">No beat markers yet. Right-click the music clip and choose Detect Beats → Markers.</span>}
    </p>

    <fieldset className="space-y-2">
      <legend className="text-[10px] uppercase tracking-wider text-sf-text-muted">Clips</legend>
      <label className="flex items-center gap-2 text-xs">
        <input type="radio" name="cut-to-beats-scope" checked={scope === 'selection'} disabled={!selectionIds.length}
          onChange={() => { setScope('selection'); setMessage('') }} className="accent-sf-accent" />
        Selected clips ({selectionIds.length})
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input type="radio" name="cut-to-beats-scope" checked={scope === 'track'} disabled={!tracks.length}
          onChange={() => { setScope('track'); setMessage('') }} className="accent-sf-accent" />
        Every clip on
        <select aria-label="Track to cut" value={trackId} disabled={scope !== 'track'}
          onChange={event => { setTrackId(event.target.value); setMessage('') }} className={`${fieldClass} w-44!`}>
          {tracks.filter(track => track.role !== 'captions').map(track => <option key={track.id} value={track.id}>{track.name || track.id}</option>)}
        </select>
      </label>
    </fieldset>

    <fieldset className="flex flex-wrap items-center gap-4">
      <legend className="mb-2 text-[10px] uppercase tracking-wider text-sf-text-muted">Cut on</legend>
      <label className="flex items-center gap-2 text-xs">
        Every
        <select aria-label="Cut every" value={every} onChange={event => { setEvery(Number(event.target.value)); setMessage('') }} className={`${fieldClass} w-32!`}>
          {EVERY_OPTIONS.map(n => <option key={n} value={n}>{n === 1 ? (downbeats ? 'bar' : 'beat') : `${n} ${downbeats ? 'bars' : 'beats'}`}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2 text-xs">
        <input type="checkbox" checked={downbeats} onChange={event => { setDownbeats(event.target.checked); setMessage('') }} className="accent-sf-accent" />
        Downbeats only (4/4, counted from the first beat)
      </label>
    </fieldset>

    <div className="rounded-sm border border-sf-dark-700 bg-sf-dark-950 p-3 text-xs space-y-1" data-testid="cut-to-beats-preview">
      <p className={plan.ok ? 'text-sf-text-primary' : 'text-sf-warning'}>{describeCutToBeatsPlan(plan)}</p>
      {message && <p role="alert" className="text-sf-error">{message}</p>}
    </div>

    <section className="space-y-2" data-testid="pacing-hints">
      <h3 className="text-[10px] uppercase tracking-wider text-sf-text-muted">
        Pacing{pacing.track ? ` · ${pacing.track.name || pacing.track.id}` : ''}
      </h3>
      <p className="text-xs">{pacing.hint}</p>
      {pacingAfter && <p className="text-xs text-sf-text-muted">After cutting: {pacingAfter.hint}</p>}
      {pacing.longShots.length > 0 && <ul className="space-y-1">
        {pacing.longShots.slice(0, 6).map(shot => <li key={shot.clipId}>
          <button type="button" onClick={() => jumpTo(shot)}
            className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left text-xs hover:bg-sf-dark-700">
            <span className="truncate">{shot.name}</span>
            <span className="whitespace-nowrap text-sf-text-muted">
              {formatTime(shot.startTime)} · {shot.duration.toFixed(1)}s{shot.beats != null ? ` · ${shot.beats} beats` : ''}
            </span>
          </button>
        </li>)}
        {pacing.longShots.length > 6 && <li className="px-2 text-[11px] text-sf-text-muted">and {pacing.longShots.length - 6} more</li>}
      </ul>}
    </section>
  </ModalShell>
}
