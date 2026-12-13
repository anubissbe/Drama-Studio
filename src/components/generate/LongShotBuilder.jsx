import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, Clapperboard, Loader2, Square } from 'lucide-react'
import { buildLongShotPlan, buildLongShotTimeline, LONG_SHOT_LIMITS, LONG_SHOT_ROUTES } from '../../utils/longShotPlan.mjs'
import { runLongShot } from '../../utils/longShotRunner.mjs'
import { formatCreditCount, formatUsdValue } from '../../utils/comfyCredits.js'

const formatSeconds = (value) => {
  const seconds = Number(value) || 0
  if (seconds < 60) return `${Math.round(seconds * 10) / 10} s`
  const minutes = Math.floor(seconds / 60)
  const rest = Math.round(seconds - minutes * 60)
  return rest ? `${minutes} min ${rest} s` : `${minutes} min`
}

function formatCost(cost) {
  if (!cost?.total) return 'Not known up front'
  const { min, max } = cost.total
  if (max === 0) return 'No credits'
  const credits = Math.abs(max - min) < 1e-9 ? formatCreditCount(min) : `${formatCreditCount(min)}–${formatCreditCount(max)}`
  const usd = cost.usd ? (Math.abs(cost.usd.max - cost.usd.min) < 1e-9 ? formatUsdValue(cost.usd.min) : `${formatUsdValue(cost.usd.min)}–${formatUsdValue(cost.usd.max)}`) : ''
  return `${credits} credits${usd ? ` (~${usd})` : ''}`
}

const CROSSFADE_OPTIONS = [
  { value: 0, label: 'Hard cuts' },
  { value: 0.25, label: '¼ s crossfade' },
  { value: 0.5, label: '½ s crossfade' },
]

const inputClass = 'w-full rounded-lg border border-sf-dark-600 bg-sf-dark-800 px-2.5 py-1.5 text-xs text-sf-text-primary focus:border-sf-accent focus:outline-none'
const labelClass = 'text-[10px] uppercase tracking-wider text-sf-text-muted'

/**
 * Generate › Video › Long Shot. One longer video made of chained segments:
 * each segment starts on the last frame of the one before. The creator sets
 * the length, the prompts and the route, sees the cost, confirms, and gets
 * the segments on a new timeline. Route work is injected by GenerateWorkspace.
 */
export default function LongShotBuilder({
  workflowId,
  workflowLabel = '',
  durationPresets = [],
  defaultSegmentSeconds = 5,
  fps = 24,
  defaultPrompt = '',
  startImageLabel = '',
  castLockLabel = '',
  routes = {},
  pricing = {},
  onBeforeStart,
  onRunSegment,
  onPlace,
}) {
  const [open, setOpen] = useState(false)
  const [totalSeconds, setTotalSeconds] = useState(30)
  const [segmentSeconds, setSegmentSeconds] = useState(defaultSegmentSeconds)
  const [promptMode, setPromptMode] = useState('evolve')
  const [basePrompt, setBasePrompt] = useState(defaultPrompt)
  const [evolveNote, setEvolveNote] = useState('')
  const [segmentPrompts, setSegmentPrompts] = useState([])
  const [route, setRoute] = useState('local')
  const [crossfadeSeconds, setCrossfadeSeconds] = useState(0)
  const [stage, setStage] = useState('setup') // setup | confirm | running | finished
  const [progress, setProgress] = useState({ index: -1, count: 0, done: 0 })
  const [stopping, setStopping] = useState(false)
  const [outcome, setOutcome] = useState({ tone: '', text: '' })
  const cancelRef = useRef(false)
  const mountedRef = useRef(true)
  useEffect(() => () => { mountedRef.current = false }, [])

  useEffect(() => {
    if (stage !== 'running') setSegmentSeconds((current) => (durationPresets.includes(current) ? current : defaultSegmentSeconds))
  }, [defaultSegmentSeconds, durationPresets, stage])

  const plan = useMemo(() => buildLongShotPlan({
    workflowId,
    totalSeconds,
    segmentSeconds,
    allowedDurations: durationPresets,
    fps,
    promptMode,
    basePrompt,
    evolveNote,
    segmentPrompts,
    route,
    creditsPerRun: pricing.creditsPerRun || null,
    hasPriceMetadata: Boolean(pricing.hasPriceMetadata),
    referenceSeconds: pricing.referenceSeconds || 0,
    crossfadeSeconds,
  }), [workflowId, totalSeconds, segmentSeconds, durationPresets, fps, promptMode, basePrompt, evolveNote, segmentPrompts, route, pricing, crossfadeSeconds])

  const routeState = routes[route] || { available: false, reason: '' }
  const blockReason = !startImageLabel
    ? 'Choose the start picture in the input panel (or send a timeline frame to Generate) first.'
    : (!routeState.available ? (routeState.reason || 'That route is not available.') : (plan.ok ? '' : plan.reason))
  const segmentCount = plan.ok ? plan.segments.length : 0

  const reviewPlan = () => {
    if (blockReason) return
    const refusal = typeof onBeforeStart === 'function' ? onBeforeStart(route) : ''
    if (refusal) { setOutcome({ tone: 'error', text: refusal }); return }
    setOutcome({ tone: '', text: '' })
    setStage('confirm')
  }

  const start = async () => {
    if (!plan.ok || stage !== 'confirm') return
    const refusal = typeof onBeforeStart === 'function' ? onBeforeStart(route) : ''
    if (refusal) { setOutcome({ tone: 'error', text: refusal }); setStage('setup'); return }
    const runPlan = plan
    cancelRef.current = false
    setStopping(false)
    setStage('running')
    setProgress({ index: 0, count: runPlan.segments.length, done: 0 })
    const result = await runLongShot({
      plan: runPlan,
      startSource: { kind: 'start-picture' },
      isCancelled: () => cancelRef.current,
      runSegment: (request) => onRunSegment(route, request, runPlan),
      onEvent: (event) => {
        if (!mountedRef.current) return
        if (event.type === 'segment-start') setProgress((current) => ({ ...current, index: event.index }))
        if (event.type === 'segment-done') setProgress((current) => ({ ...current, done: current.done + 1 }))
      },
    })
    let placed = null
    if (result.finished.length > 0) {
      const layout = buildLongShotTimeline({ plan: runPlan, finished: result.finished })
      try {
        placed = await onPlace(runPlan, layout, result)
      } catch (error) {
        placed = { ok: false, message: error?.message || 'Could not place the segments on a timeline.' }
      }
    }
    if (!mountedRef.current) return
    const kept = `${result.finished.length} of ${runPlan.segments.length} segment${runPlan.segments.length === 1 ? '' : 's'}`
    const placedText = placed?.message ? ` ${placed.message}` : ''
    if (result.status === 'done') setOutcome({ tone: placed?.ok === false ? 'error' : 'ok', text: `Long Shot finished: ${kept}.${placedText}` })
    else if (result.status === 'cancelled') setOutcome({ tone: 'ok', text: `Stopped. Kept ${kept}.${placedText}` })
    else setOutcome({ tone: 'error', text: `${result.error || 'A segment failed.'} Kept ${kept}.${placedText}` })
    setStage('finished')
    setStopping(false)
  }

  const cancel = () => {
    cancelRef.current = true
    setStopping(true)
  }

  const routeButtons = LONG_SHOT_ROUTES.map((entry) => {
    const state = routes[entry.id] || { available: false, reason: entry.helper }
    const selected = route === entry.id
    return (
      <button
        key={entry.id}
        type="button"
        disabled={!state.available || stage === 'running'}
        onClick={() => setRoute(entry.id)}
        title={state.available ? entry.helper : (state.reason || entry.helper)}
        className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${selected
          ? 'border-sf-accent bg-sf-accent/10 text-sf-text-primary'
          : 'border-sf-dark-600 text-sf-text-secondary hover:border-sf-dark-500 hover:text-sf-text-primary'} disabled:cursor-not-allowed disabled:opacity-50`}
      >
        {entry.label}
      </button>
    )
  })

  return (
    <section className="rounded-2xl border border-sf-dark-700 bg-sf-dark-900/60" data-testid="long-shot-builder">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center gap-3 px-4 py-3 text-left"
      >
        <Clapperboard className="h-4 w-4 flex-shrink-0 text-sf-accent" />
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-medium text-sf-text-primary">Long Shot</span>
          <span className="block text-[11px] text-sf-text-muted">
            One longer video from chained {workflowLabel || 'video'} segments. Each segment starts on the last frame of the one before.
          </span>
        </span>
        <ChevronDown className={`h-4 w-4 text-sf-text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="space-y-3 border-t border-sf-dark-700 px-4 py-3">
          {stage === 'setup' && (
            <>
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className={labelClass}>Total length (seconds)</span>
                  <input
                    type="number"
                    min={LONG_SHOT_LIMITS.minTotalSeconds}
                    max={LONG_SHOT_LIMITS.maxTotalSeconds}
                    step={1}
                    value={totalSeconds}
                    onChange={(event) => setTotalSeconds(Number(event.target.value))}
                    className={`mt-1 ${inputClass}`}
                  />
                </label>
                <label className="block">
                  <span className={labelClass}>Segment length</span>
                  <select value={segmentSeconds} onChange={(event) => setSegmentSeconds(Number(event.target.value))} className={`mt-1 ${inputClass}`}>
                    {durationPresets.map((value) => <option key={value} value={value}>{value} s</option>)}
                  </select>
                </label>
              </div>

              <div>
                <span className={labelClass}>Prompts</span>
                <div className="mt-1 flex gap-1.5">
                  {[{ id: 'evolve', label: 'One prompt + how it evolves' }, { id: 'per-segment', label: 'A prompt per segment' }].map((option) => (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setPromptMode(option.id)}
                      className={`rounded-lg border px-2.5 py-1.5 text-xs transition-colors ${promptMode === option.id
                        ? 'border-sf-accent bg-sf-accent/10 text-sf-text-primary'
                        : 'border-sf-dark-600 text-sf-text-secondary hover:text-sf-text-primary'}`}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
                <textarea
                  rows={2}
                  value={basePrompt}
                  onChange={(event) => setBasePrompt(event.target.value)}
                  placeholder="The shot: who, where, camera, light"
                  className={`mt-2 ${inputClass}`}
                />
                {promptMode === 'evolve' ? (
                  <input
                    type="text"
                    value={evolveNote}
                    onChange={(event) => setEvolveNote(event.target.value)}
                    placeholder="Evolve (optional): what changes as the shot goes on"
                    className={`mt-2 ${inputClass}`}
                  />
                ) : (
                  <div className="mt-2 space-y-1.5">
                    {Array.from({ length: segmentCount }, (_, index) => (
                      <input
                        key={index}
                        type="text"
                        value={segmentPrompts[index] || ''}
                        onChange={(event) => setSegmentPrompts((current) => {
                          const next = [...current]
                          next[index] = event.target.value
                          return next
                        })}
                        placeholder={index === 0 ? 'Segment 1 (empty uses the shot prompt)' : `Segment ${index + 1} (empty repeats the one before)`}
                        className={inputClass}
                      />
                    ))}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <span className={labelClass}>Route</span>
                  <div className="mt-1 flex flex-wrap gap-1.5">{routeButtons}</div>
                </div>
                <label className="block">
                  <span className={labelClass}>Joins</span>
                  <select value={crossfadeSeconds} onChange={(event) => setCrossfadeSeconds(Number(event.target.value))} className={`mt-1 ${inputClass}`}>
                    {CROSSFADE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                  </select>
                </label>
              </div>

              <ul className="space-y-0.5 text-[11px] text-sf-text-muted">
                <li>Start picture: <span className="text-sf-text-secondary">{startImageLabel || 'none yet'}</span></li>
                <li>Cast lock: <span className="text-sf-text-secondary">{castLockLabel || 'off (set one in Cast & Wardrobe to keep a face across segments)'}</span></li>
                {plan.ok && <li>{segmentCount} segment{segmentCount === 1 ? '' : 's'} · {formatSeconds(plan.totalSeconds)} on the timeline{plan.roundedDown ? ' (rounded to whole segments)' : ''}</li>}
              </ul>

              {blockReason && <p className="rounded-lg border border-sf-warning/30 bg-sf-warning/10 p-2 text-[11px] text-sf-warning" role="status">{blockReason}</p>}
              {outcome.text && <p className={`rounded-lg border p-2 text-[11px] ${outcome.tone === 'error' ? 'border-sf-error/30 bg-sf-error/10 text-sf-error' : 'border-sf-success/30 bg-sf-success/10 text-sf-success'}`} role="status">{outcome.text}</p>}

              <button
                type="button"
                onClick={reviewPlan}
                disabled={Boolean(blockReason)}
                className="flex w-full items-center justify-center gap-2 rounded-lg bg-sf-accent px-4 py-2.5 text-sm font-semibold text-sf-accent-on transition-colors hover:bg-sf-accent-hover disabled:cursor-not-allowed disabled:bg-sf-dark-700 disabled:text-sf-text-muted"
              >
                Review cost and start
              </button>
            </>
          )}

          {stage === 'confirm' && plan.ok && (
            <div className="space-y-3" data-testid="long-shot-confirm">
              <div className="rounded-lg border border-sf-dark-600 bg-sf-dark-800 p-3 text-xs text-sf-text-secondary">
                <div className="flex items-baseline justify-between gap-3">
                  <span>Total before anything runs</span>
                  <span className="text-base font-semibold text-sf-text-primary">{formatCost(plan.cost)}</span>
                </div>
                <p className="mt-1 text-[11px] text-sf-text-muted">
                  {segmentCount} × {workflowLabel || 'video'} run{segmentCount === 1 ? '' : 's'} on {LONG_SHOT_ROUTES.find((entry) => entry.id === route)?.label}, {formatSeconds(plan.generatedSeconds)} generated for {formatSeconds(plan.totalSeconds)} on the timeline.
                </p>
                {plan.cost.notes.map((note) => <p key={note} className="mt-1 text-[11px] text-sf-text-muted">{note}</p>)}
              </div>
              <ol className="max-h-40 space-y-1 overflow-y-auto text-[11px] text-sf-text-muted">
                {plan.segments.map((segment) => (
                  <li key={segment.index} className="break-words">
                    <span className="text-sf-text-secondary">{segment.index + 1}. {segment.generateSeconds} s</span> — {segment.prompt}
                  </li>
                ))}
              </ol>
              <div className="flex gap-2">
                <button type="button" onClick={() => setStage('setup')} className="flex-1 rounded-lg border border-sf-dark-600 px-3 py-2 text-xs text-sf-text-secondary hover:text-sf-text-primary">Back</button>
                <button type="button" onClick={() => { void start() }} className="flex-1 rounded-lg bg-sf-accent px-3 py-2 text-xs font-semibold text-sf-accent-on hover:bg-sf-accent-hover">
                  Start {segmentCount} segment{segmentCount === 1 ? '' : 's'}
                </button>
              </div>
            </div>
          )}

          {stage === 'running' && (
            <div className="space-y-2" role="status" data-testid="long-shot-progress">
              <div className="flex items-center gap-2 text-xs text-sf-text-primary">
                <Loader2 className="h-4 w-4 animate-spin text-sf-accent" />
                {stopping
                  ? `Stopping after segment ${progress.index + 1}…`
                  : `Generating segment ${progress.index + 1} of ${progress.count}…`}
              </div>
              <div className="h-1.5 overflow-hidden rounded-full bg-sf-dark-700">
                <div className="h-full bg-sf-accent transition-all" style={{ width: `${progress.count ? (progress.done / progress.count) * 100 : 0}%` }} />
              </div>
              <button
                type="button"
                onClick={cancel}
                disabled={stopping}
                className="flex items-center gap-1.5 rounded-lg border border-sf-dark-600 px-3 py-1.5 text-xs text-sf-text-secondary hover:text-sf-text-primary disabled:opacity-50"
              >
                <Square className="h-3 w-3" />
                Stop after this segment
              </button>
            </div>
          )}

          {stage === 'finished' && (
            <div className="space-y-2">
              <p className={`rounded-lg border p-2 text-[11px] ${outcome.tone === 'error' ? 'border-sf-error/30 bg-sf-error/10 text-sf-error' : 'border-sf-success/30 bg-sf-success/10 text-sf-success'}`} role="status">{outcome.text}</p>
              <p className="text-[11px] text-sf-text-muted">Redo any segment from the timeline with Smart Replace.</p>
              <button type="button" onClick={() => { setStage('setup'); setOutcome({ tone: '', text: '' }) }} className="rounded-lg border border-sf-dark-600 px-3 py-1.5 text-xs text-sf-text-secondary hover:text-sf-text-primary">New Long Shot</button>
            </div>
          )}
        </div>
      )}
    </section>
  )
}
