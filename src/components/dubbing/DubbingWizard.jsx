import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertTriangle, Cloud, Loader2, Mic2, X } from 'lucide-react'
import useTimelineStore from '../../stores/timelineStore'
import { translateCaptionsClip } from '../../services/subtitleService'
import { applyDubbingToTimeline, DubbingCanceledError, runDubbing } from '../../services/dubbing'
import { ORIGINAL_VERSION_KEY, SUBTITLE_LANGUAGES, getCaptionVersions } from '../../utils/subtitles.mjs'
import { QWEN3_TTS_PRESET_VOICES } from '../../utils/qwen3TtsVoiceWorkflow.mjs'
import { SYNC_SO_USD_PER_SECOND, SEGMENT_MARGIN_SECONDS, canLipSyncClip } from '../../utils/lipSyncPlan.mjs'
import {
  buildDubCues, findOriginalDialogueClips, groupCuesBySpeaker, listDubLipSyncTargets,
  listDubSourceVersions, pickSpeakerReference, qwenLanguageFor,
} from '../../utils/dubbingPlan.mjs'
import { dubbingSpendsCredits } from '../../services/dubbingRun.mjs'
import { recallDubTranslation, rememberDubTranslation, translateButtonLabel } from '../../utils/dubbingWizardState.mjs'
import { mentionsWorkflowSetup, openWorkflowSetup } from '../../utils/workflowSetupLink.mjs'

const ELEVENLABS_VOICES = [
  'Jessica (female, american)', 'Laura (female, american)', 'Sarah (female, american)', 'River (non-binary, american)',
  'Roger (male, american)', 'Callum (male, american)', 'Eric (male, american)', 'Liam (male, american)',
  'George (male, british)', 'Charlie (male, australian)',
]
const PRESET_ROTATION = ['Ryan', 'Vivian', 'Aiden', 'Serena', 'Uncle_Fu', 'Ono_Anna', 'Dylan', 'Sohee', 'Eric']
const CLONE = '__clone__'
const formatUsd = (value) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(value || 0)
const formatTime = (seconds) => {
  const total = Math.max(0, Number(seconds) || 0)
  return `${Math.floor(total / 60)}:${(total % 60).toFixed(1).padStart(4, '0')}`
}
const field = 'w-full rounded-sm border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 disabled:opacity-50'
const sectionTitle = 'mb-1.5 block font-medium text-sf-text-primary'

/**
 * Timeline › captions clip › "Dub this video…".
 * 1. Language: use a translated captions version, or translate here (the
 *    Assistant model; no ComfyUI needed).
 * 2. Voices: one per detected speaker (or one for everyone) — Qwen3 TTS on
 *    this PC (preset, or cloned from the original speaker) or ElevenLabs.
 * 3. Background and optional lip-sync (sync.so, paid, confirmed here).
 * 4. Dub: every line is spoken and fitted to its caption (ComfyUI; the
 *    "needs ComfyUI" guard runs first). Nothing touches the timeline yet.
 * 5. Review, then Apply: a new "Dub (<language>)" track, the original
 *    dialogue ducked or switched off — one undo step. Cancel changes nothing.
 */
export default function DubbingWizard({ clipId, onClose }) {
  const clips = useTimelineStore((state) => state.clips)
  const tracks = useTimelineStore((state) => state.tracks)
  const captionsClip = clips.find((item) => item.id === clipId && item.type === 'captions')
  const { versions } = useMemo(() => getCaptionVersions(captionsClip?.captions), [captionsClip?.captions])
  const sourceVersions = useMemo(() => listDubSourceVersions(captionsClip), [captionsClip])
  const translatedVersions = sourceVersions.filter((version) => version.isTranslation)
  const originalCues = versions.find((version) => version.key === ORIGINAL_VERSION_KEY)?.cues || []

  // A translation made earlier in this session (e.g. before a setup error
  // closed the wizard) is reused while the original captions are unchanged.
  const [recalledTranslation] = useState(() => recallDubTranslation(clipId, originalCues))
  const [languageChoice, setLanguageChoice] = useState(() => (recalledTranslation ? 'translate' : translatedVersions[0]?.key || 'translate'))
  const [translateCode, setTranslateCode] = useState(() => recalledTranslation?.code
    || SUBTITLE_LANGUAGES.find((item) => item.code !== 'en' && !versions.some((v) => v.key === item.code))?.code || 'es')
  const [translation, setTranslation] = useState(recalledTranslation) // { code, label, cues, sourceKey }
  const [engine, setEngine] = useState('qwen3')
  const [voiceChoice, setVoiceChoice] = useState({})
  const [background, setBackground] = useState('duck')
  const [lipSyncIds, setLipSyncIds] = useState([])
  const [spendConfirmed, setSpendConfirmed] = useState(false)
  const [phase, setPhase] = useState('setup') // setup | translating | running | review | applied
  const [progress, setProgress] = useState({ done: 0, total: 0 })
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [frozen, setFrozen] = useState(null)
  const abortRef = useRef(null)
  const dialogRef = useRef(null)
  const busy = phase === 'translating' || phase === 'running'

  // Language and the lines to speak.
  const language = useMemo(() => {
    if (languageChoice !== 'translate') {
      const version = versions.find((item) => item.key === languageChoice)
      return version ? { code: version.key, label: version.label, cues: version.cues } : null
    }
    if (translation?.code === translateCode) return { code: translation.code, label: translation.label, cues: translation.cues, isNew: true }
    return null
  }, [languageChoice, versions, translation, translateCode])
  const lines = useMemo(() => (language ? buildDubCues({ captionsClip, targetCues: language.cues, sourceCues: originalCues }) : []),
    [language, captionsClip, originalCues])
  const previewLines = useMemo(() => buildDubCues({ captionsClip, targetCues: language?.cues || originalCues, sourceCues: originalCues }),
    [language, captionsClip, originalCues])
  const speakers = useMemo(() => groupCuesBySpeaker(previewLines), [previewLines])
  const originalClips = useMemo(() => findOriginalDialogueClips({ clips, tracks, cues: previewLines }), [clips, tracks, previewLines])
  const references = useMemo(() => Object.fromEntries(speakers.map((speaker) => [speaker.id,
    pickSpeakerReference({ cues: previewLines, cueIndexes: speaker.cueIndexes, dialogueClips: originalClips })])), [speakers, previewLines, originalClips])
  const lipSyncTargets = useMemo(() => listDubLipSyncTargets({
    clips, tracks, canLipSync: canLipSyncClip,
    dubClips: previewLines.map((line) => ({ startTime: line.start, duration: line.slotEnd - line.start })),
  }), [clips, tracks, previewLines])

  const voices = useMemo(() => Object.fromEntries(speakers.map((speaker, index) => {
    const chosen = voiceChoice[`${engine}:${speaker.id}`]
    if (engine === 'elevenlabs') return [speaker.id, { engine, voice: chosen || ELEVENLABS_VOICES[index % ELEVENLABS_VOICES.length] }]
    const canClone = references[speaker.id]?.ok
    const pick = chosen || (canClone ? CLONE : PRESET_ROTATION[index % PRESET_ROTATION.length])
    return [speaker.id, pick === CLONE && canClone
      ? { engine, mode: 'clone', reference: references[speaker.id] }
      : { engine, mode: 'preset', preset: pick === CLONE ? PRESET_ROTATION[index % PRESET_ROTATION.length] : pick }]
  })), [speakers, voiceChoice, engine, references])

  const selectedTargets = lipSyncTargets.filter((target) => lipSyncIds.includes(target.clipId))
  const lipSyncUsd = selectedTargets.reduce((sum, target) => sum + (target.duration + 2 * SEGMENT_MARGIN_SECONDS) * SYNC_SO_USD_PER_SECOND, 0)
  const spends = dubbingSpendsCredits({ voices, lipSyncClipIds: lipSyncIds })
  const qwenLanguage = qwenLanguageFor(language || { code: translateCode, label: SUBTITLE_LANGUAGES.find((item) => item.code === translateCode)?.label })
  const canDub = phase === 'setup' && lines.length > 0 && (!spends || spendConfirmed)

  useEffect(() => {
    dialogRef.current?.focus()
    const onKey = (event) => {
      if (event.key !== 'Escape') return
      event.stopPropagation()
      if (busy) abortRef.current?.abort()
      else onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, busy])
  useEffect(() => () => abortRef.current?.abort(), [])
  // Any change to what is paid for (voice engine, lines, shots) asks again.
  useEffect(() => { setSpendConfirmed(false) }, [spends, lipSyncUsd, engine, lines.length])

  const translate = async () => {
    const target = SUBTITLE_LANGUAGES.find((item) => item.code === translateCode)
    if (!target) return
    const controller = new AbortController()
    abortRef.current = controller
    setPhase('translating'); setError(''); setStatus(''); setProgress({ done: 0, total: originalCues.length })
    try {
      const outcome = await translateCaptionsClip({ clipId, targetLanguage: target, sourceKey: ORIGINAL_VERSION_KEY, signal: controller.signal, onProgress: setProgress })
      const made = { code: target.code, label: target.label, cues: outcome.cues, sourceKey: outcome.sourceKey }
      setTranslation(made)
      rememberDubTranslation(clipId, originalCues, made)
      setStatus(`Translated ${outcome.cues.length} lines into ${target.label}${outcome.model ? ` with ${outcome.model}` : ''}.`)
    } catch (err) {
      setError(controller.signal.aborted ? 'Translation canceled.' : (err?.message || 'Translation failed.'))
    } finally {
      abortRef.current = null
      setPhase('setup')
    }
  }

  const dub = async () => {
    if (!canDub) return
    const job = {
      lines, speakers, voices, background, originalClips,
      language: { code: language.code, label: language.label },
      lipSyncClipIds: lipSyncIds, allowCloudSpend: spends && spendConfirmed,
    }
    const controller = new AbortController()
    abortRef.current = controller
    setFrozen({ job, translation: language.isNew ? { key: language.code, label: language.label, cues: language.cues, translatedFrom: translation?.sourceKey || ORIGINAL_VERSION_KEY } : null })
    setPhase('running'); setError(''); setStatus('Starting…'); setProgress({ done: 0, total: lines.length })
    try {
      const outcome = await runDubbing(job, {
        signal: controller.signal,
        onProgress: (item) => { setStatus(item.message || ''); if (item.total) setProgress({ done: item.done || 0, total: item.total }) },
        onStatus: (message) => message && setStatus(message),
      })
      if (outcome.status === 'needs-comfy') {
        setPhase('setup')
        setStatus('Voicing the lines needs ComfyUI. Translation works without it.')
        return
      }
      setResult(outcome)
      setPhase('review')
      setStatus('The dub is ready. Check the lines below, then add it to the timeline.')
    } catch (err) {
      setPhase('setup')
      setError(err instanceof DubbingCanceledError || controller.signal.aborted
        ? 'Dubbing canceled. The timeline was not changed. Lines already spoken stay in the project’s Dub folder.'
        : (err?.message || 'Dubbing failed. The timeline was not changed.'))
    } finally {
      abortRef.current = null
    }
  }

  const apply = () => {
    if (phase !== 'review' || !result) return
    const applied = applyDubbingToTimeline({
      result, captionsClipId: clipId, translation: frozen?.translation || null,
      originalClipIds: (frozen?.job.originalClips || []).map((clip) => clip.id),
    })
    if (!applied.ok) { setError(applied.reason); return }
    setPhase('applied')
    setError('')
    setStatus([`Added ${applied.clipCount} dub lines on a new track. Undo with Ctrl+Z.`, ...applied.warnings].join(' '))
  }

  if (!captionsClip) return null
  const percent = progress.total ? Math.round((progress.done / progress.total) * 100) : 0
  const fitWarnings = result?.trackPlan?.warnings || []

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget && !busy) onClose() }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="dubbing-title" data-testid="dubbing-wizard" tabIndex={-1}
        className="flex max-h-[90vh] w-full min-w-0 max-w-xl flex-col overflow-hidden rounded-lg border border-sf-dark-600 bg-sf-dark-800 text-sf-text-primary shadow-2xl">
        <header className="flex shrink-0 items-start gap-3 border-b border-sf-dark-700 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="dubbing-title" className="flex items-center gap-1.5 text-sm font-medium"><Mic2 className="h-4 w-4 text-sf-accent" />Dub this video</h2>
            <p className="mt-1 text-xs leading-relaxed text-sf-text-muted">Speaks every caption line in another language on a new track, timed to the captions. Nothing changes on the timeline until you apply it.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close dubbing" className="rounded-sm p-1 text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary disabled:opacity-40"><X className="h-4 w-4" /></button>
        </header>

        <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 text-xs">
          {(phase === 'setup' || phase === 'translating') && <>
            <div>
              <span className={sectionTitle}>1. Language</span>
              <div className="space-y-1.5">
                {translatedVersions.map((version) => (
                  <label key={version.key} className="flex items-center gap-2 text-sf-text-secondary">
                    <input type="radio" name="dub-language" checked={languageChoice === version.key} disabled={busy} onChange={() => setLanguageChoice(version.key)} />
                    Use the {version.label} captions ({version.cueCount} lines)
                  </label>
                ))}
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-sf-text-secondary">
                    <input type="radio" name="dub-language" checked={languageChoice === 'translate'} disabled={busy} onChange={() => setLanguageChoice('translate')} />
                    Translate into
                  </label>
                  <select data-testid="dubbing-language" value={translateCode} disabled={busy || languageChoice !== 'translate'}
                    onChange={(event) => setTranslateCode(event.target.value)} className={`${field} w-auto`}>
                    {SUBTITLE_LANGUAGES.map((item) => <option key={item.code} value={item.code}>{item.label}{item.native ? ` · ${item.native}` : ''}</option>)}
                  </select>
                  {languageChoice === 'translate' && translation?.code !== translateCode && (
                    <button type="button" data-testid="dubbing-translate" onClick={translate} disabled={busy}
                      className="rounded-sm border border-sf-dark-600 px-2.5 py-1.5 hover:bg-sf-dark-700 disabled:opacity-40">
                      {translateButtonLabel({ translating: phase === 'translating', done: progress.done, total: progress.total })}
                    </button>
                  )}
                </div>
                <p className="leading-relaxed text-sf-text-muted">Translation uses your Assistant model and works without ComfyUI. The translated lines are kept as a captions language when you apply the dub.</p>
              </div>
            </div>

            <div>
              <span className={sectionTitle}>2. Voices</span>
              <select aria-label="Voice engine" data-testid="dubbing-engine" value={engine} disabled={busy} onChange={(event) => setEngine(event.target.value)} className={field}>
                <option value="qwen3">Qwen3 TTS · on this PC, free</option>
                <option value="elevenlabs">ElevenLabs · cloud, uses Comfy.org credits</option>
              </select>
              <div className="mt-2 space-y-1.5">
                {speakers.map((speaker) => {
                  const key = `${engine}:${speaker.id}`
                  const ref = references[speaker.id]
                  const value = engine === 'elevenlabs' ? voices[speaker.id]?.voice : (voices[speaker.id]?.mode === 'clone' ? CLONE : voices[speaker.id]?.preset)
                  return (
                    <div key={speaker.id} className="flex items-center gap-2">
                      <span className="w-28 shrink-0 truncate text-sf-text-secondary" title={speaker.label}>{speakers.length > 1 ? speaker.label : 'Everyone'}</span>
                      <select aria-label={`Voice for ${speaker.label}`} value={value} disabled={busy}
                        onChange={(event) => setVoiceChoice((current) => ({ ...current, [key]: event.target.value }))} className={field}>
                        {engine === 'elevenlabs'
                          ? ELEVENLABS_VOICES.map((voice) => <option key={voice} value={voice}>{voice}</option>)
                          : <>
                            <option value={CLONE} disabled={!ref?.ok}>Clone {speakers.length > 1 ? speaker.label : 'the original'} voice{ref?.ok ? ` (${Math.round(ref.durationSeconds)} s sample)` : ' (not enough clean speech)'}</option>
                            {QWEN3_TTS_PRESET_VOICES.map((voice) => <option key={voice.id} value={voice.id}>{voice.label} · {voice.description}</option>)}
                          </>}
                      </select>
                    </div>
                  )
                })}
              </div>
              {engine === 'qwen3' && qwenLanguage === 'Auto' && (
                <p className="mt-1.5 flex gap-1 leading-relaxed text-amber-200"><AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" />Qwen3 TTS has no {language?.label || 'such'} voice model; it will guess the language. ElevenLabs speaks more languages.</p>
              )}
              {speakers.length === 1 && (
                <p className="mt-1.5 leading-relaxed text-sf-text-muted">Tip: captions written as “ANNA: line” get one voice per speaker.</p>
              )}
            </div>

            <div>
              <span className={sectionTitle}>3. Original sound</span>
              <p className="mb-1.5 text-sf-text-muted">{originalClips.length ? `${originalClips.length} original dialogue clip${originalClips.length === 1 ? '' : 's'} under the captions.` : 'No original dialogue clip found under the captions.'}</p>
              {[
                ['duck', 'Turn it down while the dub speaks (keeps music and effects)'],
                ['mute', 'Mute it (kept on the timeline, switched off)'],
                ['instrumental', 'Mute it and add the background without voices (separated in ComfyUI)'],
              ].map(([id, label]) => (
                <label key={id} className="flex items-center gap-2 text-sf-text-secondary">
                  <input type="radio" name="dub-background" checked={background === id} disabled={busy || (!originalClips.length && id !== 'duck')} onChange={() => setBackground(id)} />{label}
                </label>
              ))}
            </div>

            <div>
              <span className={sectionTitle}>4. Lip-sync (optional)</span>
              {lipSyncTargets.length ? <>
                <p className="mb-1.5 text-sf-text-muted">Re-sync the mouths in these shots to the dub with sync.so.</p>
                <div className="max-h-28 space-y-1 overflow-y-auto">
                  {lipSyncTargets.map((target) => (
                    <label key={target.clipId} className="flex items-center gap-2 text-sf-text-secondary">
                      <input type="checkbox" checked={lipSyncIds.includes(target.clipId)} disabled={busy}
                        onChange={(event) => setLipSyncIds((current) => (event.target.checked ? [...current, target.clipId] : current.filter((id) => id !== target.clipId)))} />
                      <span className="truncate">{target.name} · {formatTime(target.startTime)} · {target.lineCount} line{target.lineCount === 1 ? '' : 's'}</span>
                    </label>
                  ))}
                </div>
              </> : <p className="text-sf-text-muted">No shots under the captions can be lip-synced (needs real-time video clips on a visible track).</p>}
            </div>

            {spends && (
              <label data-testid="dubbing-spend" className="flex gap-2 rounded-sm border border-amber-500/30 bg-amber-500/10 px-3 py-2 leading-relaxed text-amber-200">
                <input type="checkbox" checked={spendConfirmed} disabled={busy} onChange={(event) => setSpendConfirmed(event.target.checked)} />
                <span><Cloud className="mr-1 inline h-3 w-3" />This spends Comfy.org credits
                  {lipSyncIds.length ? `: lip-sync about ${formatUsd(lipSyncUsd)} (sync.so, ${formatUsd(SYNC_SO_USD_PER_SECOND)} per second)` : ''}
                  {engine === 'elevenlabs' ? `${lipSyncIds.length ? ', plus' : ':'} ElevenLabs voices for ${lines.length || previewLines.length} lines` : ''}. I agree.</span>
              </label>
            )}
          </>}

          {phase === 'running' && (
            <div data-testid="dubbing-progress" className="space-y-2">
              <div className="h-1.5 overflow-hidden rounded-sm bg-sf-dark-700"><div className="h-full bg-sf-accent transition-all" style={{ width: `${percent}%` }} /></div>
              <p className="text-sf-text-muted">Each line is its own ComfyUI job; long videos take a while. Cancel keeps the timeline as it is.</p>
            </div>
          )}

          {(phase === 'review' || phase === 'applied') && result && (
            <div data-testid="dubbing-review" className="space-y-2">
              <p>{result.trackPlan.clips.length} of {lines.length} lines are ready for “{result.trackPlan.trackName}”{result.lipSyncs.length ? `, with ${result.lipSyncs.length} lip-synced shot${result.lipSyncs.length === 1 ? '' : 's'}` : ''}.</p>
              {fitWarnings.length > 0 && (
                <ul className="max-h-40 space-y-1 overflow-y-auto rounded-sm border border-sf-dark-600 bg-sf-dark-900/50 px-3 py-2">
                  {fitWarnings.map((warning) => (
                    <li key={warning.lineIndex} className="leading-relaxed text-amber-200">
                      <span className="text-sf-text-secondary">{formatTime(lines[warning.lineIndex]?.start)} “{warning.text}”</span> — {warning.message}
                    </li>
                  ))}
                </ul>
              )}
              {result.lipSyncErrors.map((item) => <p key={item.clipId} className="text-amber-200">Lip-sync skipped: {item.message}</p>)}
            </div>
          )}

          {(status || error) && (
            <p role={error ? 'alert' : 'status'} aria-live="polite" data-testid="dubbing-status"
              className={`rounded-sm border px-3 py-2 leading-relaxed ${error ? 'border-amber-500/30 bg-amber-500/10 text-amber-200' : 'border-sf-dark-600 text-sf-text-muted'}`}>
              {busy && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />}{error || status}
            </p>
          )}
          {error && mentionsWorkflowSetup(error) && (
            <button type="button" data-testid="dubbing-open-setup" onClick={() => { openWorkflowSetup(); onClose() }}
              className="rounded-sm border border-sf-dark-600 px-3 py-1.5 hover:bg-sf-dark-700">
              Open Workflow Setup
            </button>
          )}
        </div>

        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-sf-dark-700 px-4 py-3">
          <button type="button" data-testid="dubbing-cancel" onClick={() => (busy ? abortRef.current?.abort() : onClose())}
            className="rounded-sm border border-sf-dark-600 px-3 py-1.5 text-xs hover:bg-sf-dark-700">
            {phase === 'applied' ? 'Done' : phase === 'review' ? 'Discard' : 'Cancel'}
          </button>
          {(phase === 'setup' || phase === 'translating' || phase === 'running') && (
            <button type="button" data-testid="dubbing-run" onClick={dub} disabled={!canDub}
              className="rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-accent-on hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40">
              {phase === 'running' ? 'Dubbing…' : (lines.length ? `Dub ${lines.length} line${lines.length === 1 ? '' : 's'}` : 'Dub')}
            </button>
          )}
          {phase === 'review' && (
            <button type="button" data-testid="dubbing-apply" onClick={apply}
              className="rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-accent-on hover:brightness-110">Add dub to timeline</button>
          )}
        </footer>
      </section>
    </div>, document.body,
  )
}
