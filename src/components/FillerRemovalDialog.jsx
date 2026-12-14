import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Scissors, X } from 'lucide-react'
import useTimelineStore from '../stores/timelineStore'
import { findFillerRanges, getTimelineCaptionWords } from '../services/fillerRemoval'
import {
  DEFAULT_HANDLE_SECONDS, DEFAULT_MIN_SILENCE_SECONDS, DEFAULT_SILENCE_THRESHOLD_DB,
  FILLER_LANGUAGES, defaultFillerList, summarizeRanges, wordsInSpan,
} from '../utils/fillerDetection.mjs'

const formatTime = (seconds) => {
  const total = Math.max(0, Number(seconds) || 0)
  const minutes = Math.floor(total / 60)
  return `${minutes}:${(total % 60).toFixed(2).padStart(5, '0')}`
}

const KIND_LABEL = { filler: 'Filler', silence: 'Silence', 'filler+silence': 'Filler + silence' }

/**
 * Timeline › AI tools › "Remove fillers and silences…".
 * 1. Choose what to look for: filler words (from the captions' word timing)
 *    and/or silences (audio level via FFmpeg, or gaps between words).
 * 2. Review the list; untick anything to keep.
 * 3. Apply: the ticked ranges are cut out of the clip and its linked sound,
 *    later clips close up and captions follow (one undo step).
 */
export default function FillerRemovalDialog({ clipId, onClose }) {
  const clip = useTimelineStore((state) => state.clips.find((item) => item.id === clipId))
  const hasTranscript = useMemo(() => {
    if (!clip) return false
    return wordsInSpan(getTimelineCaptionWords(), clip.startTime, clip.startTime + clip.duration).length > 0
  }, [clip])
  const [language, setLanguage] = useState('en')
  const [fillerText, setFillerText] = useState(() => defaultFillerList('en').join(', '))
  const [removeFillers, setRemoveFillers] = useState(true)
  const [removeSilences, setRemoveSilences] = useState(true)
  const [silenceSource, setSilenceSource] = useState('audio')
  const [thresholdDb, setThresholdDb] = useState(DEFAULT_SILENCE_THRESHOLD_DB)
  const [minSilenceSeconds, setMinSilenceSeconds] = useState(DEFAULT_MIN_SILENCE_SECONDS)
  const [handleSeconds, setHandleSeconds] = useState(DEFAULT_HANDLE_SECONDS)
  const [phase, setPhase] = useState('choose') // choose | running | review
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(() => new Set())
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const dialogRef = useRef(null)
  const runRef = useRef(0)
  const running = phase === 'running'

  useEffect(() => {
    dialogRef.current?.focus()
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])
  useEffect(() => () => { runRef.current += 1 }, [])

  const changeLanguage = (code) => {
    setLanguage(code)
    setFillerText(defaultFillerList(code).join(code === 'ja' ? '、' : ', '))
  }

  const find = async () => {
    const token = runRef.current + 1
    runRef.current = token
    setPhase('running')
    setError('')
    setStatus('')
    try {
      const outcome = await findFillerRanges(clipId, {
        language, fillers: fillerText, removeFillers, removeSilences, silenceSource, thresholdDb, minSilenceSeconds, handleSeconds,
      })
      if (runRef.current !== token) return
      if (!outcome.ok) throw new Error(outcome.reason)
      setResult(outcome)
      setSelected(new Set(outcome.ranges.map((range) => range.id)))
      setPhase('review')
      const notes = (outcome.notes || []).join(' ')
      setStatus(outcome.ranges.length
        ? `Found ${outcome.ranges.length} part${outcome.ranges.length === 1 ? '' : 's'} to cut. Untick any you want to keep, then apply.${notes ? ` ${notes}` : ''}`
        : `Nothing to cut with these settings.${notes ? ` ${notes}` : ''}`)
    } catch (err) {
      if (runRef.current !== token) return
      setPhase('choose')
      setError(err?.message || 'Could not check this clip.')
    }
  }

  const apply = () => {
    if (!result) return
    const ranges = result.ranges.filter((range) => selected.has(range.id))
    if (!ranges.length) { setError('Tick at least one part to cut.'); return }
    const outcome = useTimelineStore.getState().cutClipRanges({ clipId, ranges })
    if (!outcome?.ok) { setError(outcome?.reason || 'Could not cut this clip.'); return }
    setResult(null)
    setPhase('choose')
    setError('')
    setStatus(outcome.changed
      ? `Cut ${outcome.removedRanges.length} part${outcome.removedRanges.length === 1 ? '' : 's'} (${outcome.removedSeconds.toFixed(2)}s). Linked sound and captions moved with it. Undo with Ctrl+Z.`
      : outcome.reason || 'Nothing changed.')
  }

  const toggle = (id) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  if (!clip) return null
  const savedSeconds = result ? summarizeRanges(result.ranges, [...selected]) : 0
  const nothingChosen = !removeFillers && !removeSilences
  const fillersNeedTranscript = removeFillers && !hasTranscript
  const label = 'mb-1 block font-medium'
  const slider = 'w-full accent-sf-accent disabled:opacity-40'

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget && !running) onClose() }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="filler-removal-title" data-testid="filler-removal-dialog" tabIndex={-1}
        className="flex max-h-[90vh] w-full min-w-0 max-w-xl flex-col overflow-hidden rounded-xl border border-sf-dark-600 bg-sf-dark-800 text-sf-text-primary shadow-2xl focus:outline-hidden">
        <header className="flex shrink-0 items-start gap-3 border-b border-sf-dark-700 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="filler-removal-title" className="flex items-center gap-1.5 text-sm font-semibold"><Scissors className="h-4 w-4 text-sf-accent" />Remove fillers and silences</h2>
            <p className="mt-1 text-xs leading-relaxed text-sf-text-muted">
              Find the “um”s, “uh”s and long pauses in <span className="text-sf-text-secondary">{clip.name || 'this clip'}</span>, check the list, then cut them out. Linked sound and captions stay in sync.
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close remove fillers and silences" className="rounded-sm p-1 text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary"><X className="h-4 w-4" /></button>
        </header>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 text-xs">
          {phase !== 'review' && (
            <div className="space-y-3">
              <div className="space-y-2 rounded-lg border border-sf-dark-600 bg-sf-dark-900/40 p-3">
                <label className="flex items-center gap-2 font-medium">
                  <input type="checkbox" checked={removeFillers} disabled={running} onChange={(event) => setRemoveFillers(event.target.checked)} className="accent-sf-accent" />
                  Filler words
                </label>
                <div className="grid gap-2 sm:grid-cols-[120px_1fr]">
                  <select aria-label="Filler language" value={language} disabled={running || !removeFillers} onChange={(event) => changeLanguage(event.target.value)}
                    className="rounded-sm border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 disabled:opacity-50">
                    {FILLER_LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.label}</option>)}
                  </select>
                  <input type="text" aria-label="Filler words to remove" value={fillerText} disabled={running || !removeFillers}
                    onChange={(event) => setFillerText(event.target.value)}
                    className="min-w-0 rounded-sm border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 disabled:opacity-50" />
                </div>
                <p className="leading-relaxed text-sf-text-muted">
                  Separate words with commas. Add phrases like “you know” if you want those gone too.
                  {fillersNeedTranscript && <span className="text-sf-warning"> Filler words come from the captions’ word timing: add captions to the timeline first.</span>}
                </p>
              </div>

              <div className="space-y-2 rounded-lg border border-sf-dark-600 bg-sf-dark-900/40 p-3">
                <label className="flex items-center gap-2 font-medium">
                  <input type="checkbox" checked={removeSilences} disabled={running} onChange={(event) => setRemoveSilences(event.target.checked)} className="accent-sf-accent" />
                  Silences
                </label>
                <div className="flex flex-wrap gap-3" role="radiogroup" aria-label="How to find silences">
                  <label className="flex items-center gap-1.5">
                    <input type="radio" name="silence-source" checked={silenceSource === 'audio'} disabled={running || !removeSilences} onChange={() => setSilenceSource('audio')} className="accent-sf-accent" />
                    From the audio level
                  </label>
                  <label className={`flex items-center gap-1.5 ${hasTranscript ? '' : 'opacity-50'}`}>
                    <input type="radio" name="silence-source" checked={silenceSource === 'words'} disabled={running || !removeSilences || !hasTranscript} onChange={() => setSilenceSource('words')} className="accent-sf-accent" />
                    From gaps between words
                  </label>
                </div>
                <div className="grid gap-3 sm:grid-cols-2">
                  {silenceSource === 'audio' && (
                    <div>
                      <label htmlFor="filler-threshold" className={label}>Quieter than {thresholdDb} dB</label>
                      <input id="filler-threshold" type="range" min={-70} max={-20} step={1} value={thresholdDb} disabled={running || !removeSilences}
                        onChange={(event) => setThresholdDb(Number(event.target.value))} className={slider} />
                    </div>
                  )}
                  <div>
                    <label htmlFor="filler-min-silence" className={label}>Longer than {minSilenceSeconds.toFixed(2)}s</label>
                    <input id="filler-min-silence" type="range" min={0.2} max={3} step={0.05} value={minSilenceSeconds} disabled={running || !removeSilences}
                      onChange={(event) => setMinSilenceSeconds(Number(event.target.value))} className={slider} />
                  </div>
                </div>
              </div>

              <div>
                <label htmlFor="filler-handle" className={label}>Keep {Math.round(handleSeconds * 1000)} ms of air around speech</label>
                <input id="filler-handle" type="range" min={0} max={0.3} step={0.01} value={handleSeconds} disabled={running}
                  onChange={(event) => setHandleSeconds(Number(event.target.value))} className={slider} />
              </div>

              {running && (
                <div role="status" aria-live="polite" className="flex items-center gap-1.5 text-sf-text-secondary">
                  <Loader2 className="h-3 w-3 animate-spin" />Listening to the clip…
                </div>
              )}
            </div>
          )}

          {phase === 'review' && result && result.ranges.length > 0 && (
            <div>
              <div className="mb-1.5 flex items-baseline justify-between gap-2">
                <span className="font-medium">{selected.size} of {result.ranges.length} parts ticked</span>
                <span className="text-sf-text-secondary" data-testid="filler-saved">Saves {savedSeconds.toFixed(2)}s</span>
              </div>
              <ul className="max-h-[42vh] overflow-y-auto rounded-lg border border-sf-dark-600" data-testid="filler-ranges">
                {result.ranges.map((range) => (
                  <li key={range.id} className="border-b border-sf-dark-700/70 last:border-b-0">
                    <label className="flex cursor-pointer items-center gap-2 px-2.5 py-1.5 hover:bg-sf-dark-700/50">
                      <input type="checkbox" checked={selected.has(range.id)} onChange={() => toggle(range.id)} className="accent-sf-accent" />
                      <span className="w-[92px] font-mono text-[10px] text-sf-text-muted">{formatTime(range.start)}</span>
                      <span className="w-[96px] text-sf-text-secondary">{KIND_LABEL[range.kind] || range.kind}</span>
                      <span className="min-w-0 flex-1 truncate">{range.text ? `“${range.text}”` : ''}</span>
                      <span className="font-mono text-[10px] text-sf-text-muted">{range.duration.toFixed(2)}s</span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {(status || error) && (
            <p role={error ? 'alert' : 'status'} aria-live="polite" data-testid="filler-status"
              className={`rounded-sm border px-3 py-2 leading-relaxed ${error ? 'border-sf-warning/40 bg-sf-warning/10 text-sf-warning' : 'border-sf-dark-600 text-sf-text-muted'}`}>
              {error || status}
            </p>
          )}
        </div>

        <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-sf-dark-700 px-4 py-3">
          <button type="button" onClick={phase === 'review' ? () => { setPhase('choose'); setResult(null); setStatus('') } : onClose}
            className="rounded-sm border border-sf-dark-600 px-3 py-1.5 text-xs hover:bg-sf-dark-700">{phase === 'review' ? 'Back' : 'Close'}</button>
          {phase === 'review'
            ? <button type="button" data-testid="filler-apply" onClick={apply} disabled={!selected.size}
                className="rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-semibold text-sf-accent-on hover:bg-sf-accent-hover disabled:cursor-not-allowed disabled:opacity-40">
                Cut {selected.size} part{selected.size === 1 ? '' : 's'}
              </button>
            : <button type="button" data-testid="filler-find" onClick={() => void find()} disabled={running || nothingChosen}
                className="rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-semibold text-sf-accent-on hover:bg-sf-accent-hover disabled:cursor-not-allowed disabled:opacity-40">
                {running ? 'Checking…' : 'Find parts to cut'}
              </button>}
        </footer>
      </section>
    </div>, document.body,
  )
}
