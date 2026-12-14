import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Loader2, Volume2, X } from 'lucide-react'
import useTimelineStore from '../stores/timelineStore'
import useAssetsStore from '../stores/assetsStore'
import { mentionsWorkflowSetup, openWorkflowSetup } from '../utils/workflowSetupLink.mjs'
import { DEFAULT_FOLEY_NEGATIVE, getFoleyModel, planFoley } from '../utils/foleyWorkflow.mjs'
import { runFoley } from '../services/foley'

const formatSeconds = (value) => `${Number(Number(value || 0).toFixed(1))} s`

/**
 * Timeline › clip menu › "Make sound effects (AI)…".
 * An optional hint, an optional "avoid" line, then one run: the clip range is
 * cut, sent to MMAudio in ComfyUI, and the result lands in Assets › Generated
 * › Audio and on a new audio track under the clip (one undo step).
 */
export default function FoleyDialog({ clipId, onClose }) {
  const clips = useTimelineStore((state) => state.clips)
  const tracks = useTimelineStore((state) => state.tracks)
  const getAssetById = useAssetsStore((state) => state.getAssetById)
  const clip = clips.find((item) => item.id === clipId)
  const model = getFoleyModel()

  const [prompt, setPrompt] = useState('')
  const [negativePrompt, setNegativePrompt] = useState(DEFAULT_FOLEY_NEGATIVE)
  const [phase, setPhase] = useState('review') // review | running | done
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [frozenPlan, setFrozenPlan] = useState(null)
  const dialogRef = useRef(null)

  const livePlan = useMemo(() => planFoley({ clips, tracks, getAsset: getAssetById, clipId }),
    [clips, tracks, getAssetById, clipId])
  const plan = frozenPlan || livePlan

  useEffect(() => {
    dialogRef.current?.focus()
    const onKey = (event) => { if (event.key === 'Escape' && phase !== 'running') { event.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, phase])

  const start = async () => {
    if (!livePlan.ok || phase !== 'review') return
    setFrozenPlan(livePlan)
    setPhase('running')
    setError('')
    try {
      const outcome = await runFoley({ plan: livePlan, prompt, negativePrompt,
        onStatus: (next) => setStatus(next?.message || '') })
      setPhase('done')
      setStatus(`Placed on a new track “${outcome.placed.trackName}” under the clip. Undo with Ctrl+Z. The audio is also in Assets › Generated › Audio.`)
    } catch (err) {
      setPhase('review')
      setFrozenPlan(null)
      setStatus('')
      setError(err?.message || 'Could not make the sound effects.')
    }
  }

  const running = phase === 'running'
  const inputClass = 'w-full rounded-sm border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 text-sf-text-primary focus:border-sf-accent focus:outline-hidden disabled:opacity-50'
  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget && !running) onClose() }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="foley-title" data-testid="foley-dialog" tabIndex={-1}
        className="flex max-h-[90vh] w-full min-w-0 max-w-lg flex-col overflow-hidden rounded-lg border border-sf-dark-600 bg-sf-dark-800 text-sf-text-primary shadow-2xl">
        <header className="flex shrink-0 items-start gap-3 border-b border-sf-dark-700 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="foley-title" className="flex items-center gap-1.5 text-sm font-medium"><Volume2 className="h-4 w-4 text-sf-accent" />Make sound effects (AI)</h2>
            <p className="mt-1 text-xs leading-relaxed text-sf-text-muted">Generate footsteps, doors, ambience and other sounds that match what happens in “{clip?.name || 'this clip'}”. Runs locally with {model.label} in ComfyUI.</p>
          </div>
          <button type="button" onClick={onClose} disabled={running} aria-label="Close sound effects" className="rounded-sm p-1 text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary disabled:opacity-40"><X className="h-4 w-4" /></button>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 text-xs">
          <div>
            <label htmlFor="foley-prompt" className="mb-1.5 block font-medium">What should it sound like? <span className="font-normal text-sf-text-muted">(optional)</span></label>
            <input id="foley-prompt" data-testid="foley-prompt" value={prompt} disabled={phase !== 'review'} maxLength={500}
              onChange={(event) => setPrompt(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); start() } }}
              placeholder="e.g. footsteps on gravel, light wind" className={inputClass} />
            <p className="mt-1.5 leading-relaxed text-sf-text-muted">Leave it empty to let the picture decide.</p>
          </div>
          <div>
            <label htmlFor="foley-negative" className="mb-1.5 block font-medium">Avoid</label>
            <input id="foley-negative" data-testid="foley-negative" value={negativePrompt} disabled={phase !== 'review'} maxLength={500}
              onChange={(event) => setNegativePrompt(event.target.value)} className={inputClass} />
          </div>
          <div data-testid="foley-summary" className="space-y-1.5 rounded-sm border border-sf-dark-600 bg-sf-dark-900/50 px-3 py-2.5 leading-relaxed">
            {plan.ok ? <>
              <p>Makes {formatSeconds(plan.durationSeconds)} of audio for the clip and puts it on a new audio track where the clip starts.</p>
              {plan.truncated && <p className="text-amber-200">{model.label} makes up to {model.maxSeconds} s at a time, so only the first {formatSeconds(plan.durationSeconds)} of this {formatSeconds(plan.clipDurationSeconds)} clip get sound. Split the clip for the rest.</p>}
              {!plan.truncated && plan.durationSeconds > model.bestSeconds && <p className="text-sf-text-muted">Works best on shots up to {model.bestSeconds} s.</p>}
            </> : <p className="text-amber-200">{plan.reason}</p>}
          </div>
          {(status || error) && (
            <p role={error ? 'alert' : 'status'} aria-live="polite" data-testid="foley-status"
              className={`rounded-sm border px-3 py-2 leading-relaxed ${error ? 'border-amber-500/30 bg-amber-500/10 text-amber-200' : 'border-sf-dark-600 text-sf-text-muted'}`}>
              {running && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />}{error || status}
            </p>
          )}
          {error && mentionsWorkflowSetup(error) && (
            <button type="button" data-testid="foley-open-setup" onClick={() => { openWorkflowSetup(); onClose() }} disabled={running}
              className="rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] text-sf-text-secondary hover:bg-sf-dark-700 hover:text-sf-text-primary disabled:opacity-40">
              Open Workflow Setup
            </button>
          )}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-sf-dark-700 px-4 py-3">
          <button type="button" onClick={onClose} disabled={running} className="rounded-sm border border-sf-dark-600 px-3 py-1.5 text-xs hover:bg-sf-dark-700 disabled:opacity-40">
            {phase === 'done' ? 'Done' : 'Cancel'}
          </button>
          {phase !== 'done' && (
            <button type="button" data-testid="foley-run" onClick={start} disabled={!livePlan.ok || running}
              className="rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-accent-on hover:bg-sf-accent-hover disabled:cursor-not-allowed disabled:opacity-40">
              {running ? 'Making sound effects…' : 'Make sound effects'}
            </button>
          )}
        </footer>
      </section>
    </div>, document.body,
  )
}
