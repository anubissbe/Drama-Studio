import { useEffect, useMemo, useState } from 'react'
import { Pipette } from 'lucide-react'
import useTimelineStore from '../stores/timelineStore'
import { getColorMatchCandidates, getColorMatchTargets } from '../utils/colorMatch.mjs'
import { computeColorMatches } from '../services/colorMatchFrames'

// "Match to…" in the Inspector's Color tab: pick a reference shot, set a
// strength, and the selected clips get ordinary grade values that make them
// look like it (one undo). Everything runs locally; no ComfyUI.
export default function ColorMatchPanel() {
  const clips = useTimelineStore((state) => state.clips)
  const tracks = useTimelineStore((state) => state.tracks)
  const selectedClipIds = useTimelineStore((state) => state.selectedClipIds)
  const playhead = useTimelineStore((state) => state.playheadPosition)
  const colorMatchRequest = useTimelineStore((state) => state.colorMatchRequest)
  const clearColorMatchRequest = useTimelineStore((state) => state.clearColorMatchRequest)
  const applyColorMatch = useTimelineStore((state) => state.applyColorMatch)

  const [open, setOpen] = useState(false)
  const [referenceId, setReferenceId] = useState(null)
  const [strength, setStrength] = useState(100)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState(null) // { tone: 'ok' | 'error', text }

  const candidates = useMemo(
    () => getColorMatchCandidates({ clips, tracks, selectedClipIds, playhead }),
    [clips, tracks, selectedClipIds, playhead],
  )
  const trackName = (trackId) => tracks.find((track) => track.id === trackId)?.name || 'Track'
  const reference = candidates.references.find((entry) => entry.clip.id === referenceId)?.clip || null
  const targets = getColorMatchTargets(candidates, referenceId)

  useEffect(() => {
    if (!colorMatchRequest) return
    setOpen(true)
    clearColorMatchRequest?.()
  }, [colorMatchRequest, clearColorMatchRequest])

  // Default to the first candidate; drop a reference that is no longer valid.
  useEffect(() => {
    if (!open) return
    if (!candidates.references.some((entry) => entry.clip.id === referenceId)) {
      setReferenceId(candidates.references[0]?.clip.id || null)
    }
  }, [open, candidates, referenceId])

  if (!candidates.targets.length) return null

  const handleMatch = async () => {
    if (!reference || !targets.length || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await computeColorMatches({ referenceClip: reference, targetClips: targets, playhead, strength: strength / 100 })
      if (!result.ok) { setMessage({ tone: 'error', text: result.error }); return }
      const usable = result.matches.filter((match) => match.ok)
      const failed = result.matches.filter((match) => !match.ok)
      if (!usable.length) { setMessage({ tone: 'error', text: failed[0]?.error || 'Nothing could be matched.' }); return }
      const applied = applyColorMatch({ matches: usable.map(({ clipId, updates, baseAdjustments }) => ({ clipId, updates, baseAdjustments })) })
      if (!applied.ok) { setMessage({ tone: 'error', text: applied.error }); return }
      const count = applied.changedCount
      const skipped = failed.length ? ` ${failed.length} skipped: ${failed[0].error}` : ''
      setMessage({
        tone: 'ok',
        text: count
          ? `Matched ${count} clip${count === 1 ? '' : 's'} to “${reference.name || 'reference'}”. Undo to revert.${skipped}`
          : `No closer match found — nothing changed.${skipped}`,
      })
    } catch (error) {
      setMessage({ tone: 'error', text: error?.message || 'Color match failed.' })
    } finally {
      setBusy(false)
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => { setOpen(true); setMessage(null) }}
        className="w-full flex items-center justify-center gap-1.5 rounded-md border border-sf-dark-600 bg-sf-dark-800 px-2 py-1.5 text-[11px] text-sf-text-secondary hover:bg-sf-dark-700 hover:text-sf-text-primary transition-colors"
        title="Make the selected clips look like another shot"
      >
        <Pipette className="w-3.5 h-3.5" />
        Match to…
      </button>
    )
  }

  return (
    <div className="rounded-md border border-sf-dark-600 bg-sf-dark-800/60 p-2.5 space-y-2" aria-label="Color match">
      <div className="flex items-center justify-between">
        <span className="text-[11px] font-medium text-sf-text-primary flex items-center gap-1.5">
          <Pipette className="w-3.5 h-3.5 text-sf-accent" /> Match to a shot
        </span>
        <button type="button" onClick={() => setOpen(false)} className="text-[10px] text-sf-text-muted hover:text-sf-text-primary">Close</button>
      </div>
      {candidates.references.length === 0 ? (
        <p className="text-[10px] text-sf-text-muted">
          Move the playhead over the shot to match (on another track), or select two or more clips and pick one of them.
        </p>
      ) : (
        <div className="space-y-1" role="radiogroup" aria-label="Reference shot">
          {candidates.references.map(({ clip, source }) => (
            <label key={`${source}-${clip.id}`} className={`flex items-center gap-2 rounded-sm px-1.5 py-1 text-[11px] cursor-pointer ${referenceId === clip.id ? 'bg-sf-dark-700 text-sf-text-primary' : 'text-sf-text-secondary hover:bg-sf-dark-700/60'}`}>
              <input type="radio" name="color-match-reference" className="accent-sf-accent" checked={referenceId === clip.id} onChange={() => setReferenceId(clip.id)} />
              <span className="truncate flex-1">{clip.name || 'Untitled clip'}</span>
              <span className="text-[9px] text-sf-text-muted shrink-0">{trackName(clip.trackId)} · {source === 'playhead' ? 'at playhead' : 'selected'}</span>
            </label>
          ))}
        </div>
      )}
      <div>
        <div className="flex justify-between items-center mb-1">
          <label htmlFor="color-match-strength" className="text-[10px] text-sf-text-muted">Strength</label>
          <span className="text-[10px] text-sf-text-secondary">{strength}%</span>
        </div>
        <input
          id="color-match-strength"
          type="range"
          min={0}
          max={100}
          step={5}
          value={strength}
          onChange={(event) => setStrength(Number(event.target.value))}
          onDoubleClick={() => setStrength(100)}
          title="Double-click to reset to 100%"
          className="w-full h-1 bg-sf-dark-600 rounded-lg appearance-none cursor-pointer accent-sf-accent"
        />
      </div>
      <button
        type="button"
        disabled={!reference || !targets.length || busy}
        onClick={handleMatch}
        className="w-full rounded-md bg-sf-accent px-2 py-1.5 text-[11px] font-semibold text-sf-accent-on hover:bg-sf-accent-hover disabled:opacity-40 disabled:cursor-not-allowed"
      >
        {busy ? 'Matching…' : `Match ${targets.length} clip${targets.length === 1 ? '' : 's'}`}
      </button>
      <p className="text-[10px] text-sf-text-muted">
        Sets white balance (temperature and tint), level, contrast, saturation, hue, lift and highlight gain. LUTs and other settings stay as they are.
      </p>
      {message && (
        <p className={`text-[10px] ${message.tone === 'error' ? 'text-sf-error' : 'text-sf-text-secondary'}`} role="status">{message.text}</p>
      )}
    </div>
  )
}
