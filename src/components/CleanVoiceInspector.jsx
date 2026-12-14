import { useEffect, useState } from 'react'
import { Loader2, Sparkles, X } from 'lucide-react'
import useTimelineStore from '../stores/timelineStore'
import { ensureComfyFor } from '../stores/comfySetupStore'
import {
  canCleanVoice, cancelCleanVoice, clearCleanVoiceError, cleanVoiceForClip, getCleanVoiceState, turnOffCleanVoice,
  useCleanVoiceJobs,
} from '../services/cleanVoice'
import { mentionsWorkflowSetup, openWorkflowSetup } from '../utils/workflowSetupLink.mjs'
import { CLEAN_VOICE_DEFAULT_PRESET, CLEAN_VOICE_PRESET_IDS, CLEAN_VOICE_PRESET_LABELS } from '../utils/cleanVoice.mjs'

const STRENGTHS = [...CLEAN_VOICE_PRESET_IDS.map(id => ({ id, label: CLEAN_VOICE_PRESET_LABELS[id] })), { id: 'studio', label: 'Studio' }]
const HINTS = {
  light: 'Removes hiss and hum, keeps the room.',
  medium: 'Removes background noise and softens echo.',
  strong: 'For noisy places. May sound a little processed.',
  studio: 'Isolates the voice with AI (Mel-Band RoFormer in ComfyUI). Best for music or crowds behind the voice.',
}

/**
 * "Clean voice" for an audio clip, or the audio linked to a video clip: one
 * switch plus a strength. Turning it off restores the original audio.
 */
export default function CleanVoiceInspector({ clip }) {
  const clips = useTimelineStore(state => state.clips)
  const tracks = useTimelineStore(state => state.tracks)
  const job = useCleanVoiceJobs(state => state.jobs[clip.id] || null)
  const current = getCleanVoiceState(clip, clips, tracks)
  const [strength, setStrength] = useState(current.preset || CLEAN_VOICE_DEFAULT_PRESET)
  const [message, setMessage] = useState('')
  useEffect(() => { if (current.preset) setStrength(current.preset) }, [current.preset])

  if (!current.available) return null
  const desktop = canCleanVoice()
  const busy = job?.status === 'rendering'

  const run = async (nextStrength) => {
    setMessage('')
    clearCleanVoiceError(clip.id)
    const studio = nextStrength === 'studio'
    if (studio && !ensureComfyFor('Studio voice clean-up')) return
    try {
      const result = await cleanVoiceForClip(clip.id, studio ? { mode: 'studio' } : { mode: 'local', preset: nextStrength })
      if (result && result.ok === false && !result.cancelled) setMessage(result.reason || 'Clean voice could not be applied.')
    } catch (error) {
      setMessage(error?.message || String(error))
    }
  }

  const toggle = () => {
    if (busy) return
    if (current.enabled) {
      const result = turnOffCleanVoice(clip.id)
      setMessage(result.ok ? '' : result.reason)
      return
    }
    run(strength)
  }

  const chooseStrength = (id) => {
    if (busy || id === strength && current.enabled) return
    setStrength(id)
    if (current.enabled) run(id)
  }

  const error = message || (job?.status === 'failed' ? job.error : '')

  return (
    <section data-testid="clean-voice-inspector" className="space-y-2 border-b border-sf-dark-700 p-3"
      onMouseDown={event => event.stopPropagation()}>
      <div className="flex items-center justify-between gap-2">
        <h4 className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-sf-text-muted">
          <Sparkles className="h-3 w-3 text-sf-accent" aria-hidden="true" />Clean voice
        </h4>
        <button type="button" role="switch" aria-checked={current.enabled} data-testid="clean-voice-toggle"
          aria-label="Clean voice" disabled={!desktop || busy} onClick={toggle}
          title={desktop ? (current.enabled ? 'Turn off to hear the original audio' : 'Remove background noise and echo') : 'Available in the desktop app'}
          className={`relative h-4 w-7 rounded-full transition-colors disabled:opacity-40 ${current.enabled ? 'bg-sf-accent' : 'bg-sf-dark-600'}`}>
          <span className={`absolute top-0.5 h-3 w-3 rounded-full transition-all ${current.enabled ? 'left-3.5 bg-sf-accent-on' : 'left-0.5 bg-sf-text-secondary'}`} />
        </button>
      </div>

      <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Clean voice strength">
        {STRENGTHS.map(option => (
          <button key={option.id} type="button" role="radio" aria-checked={strength === option.id}
            data-testid={`clean-voice-${option.id}`} disabled={!desktop || busy} onClick={() => chooseStrength(option.id)}
            className={`rounded-sm px-1 py-1 text-[10px] disabled:opacity-40 ${strength === option.id
              ? 'bg-sf-accent text-sf-accent-on' : 'bg-sf-dark-800 text-sf-text-secondary hover:text-sf-text-primary'}`}>
            {option.label}
          </button>
        ))}
      </div>
      <p className="text-[10px] text-sf-text-muted">{HINTS[strength] || HINTS.medium}</p>

      {busy && (
        <div className="space-y-1" data-testid="clean-voice-progress">
          <div className="flex items-center justify-between gap-2 text-[10px] text-sf-text-secondary">
            <span className="flex min-w-0 items-center gap-1 truncate">
              <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />{job.message || 'Cleaning the voice…'}
            </span>
            <button type="button" data-testid="clean-voice-cancel" onClick={() => cancelCleanVoice(clip.id)}
              className="inline-flex items-center gap-0.5 text-sf-text-muted hover:text-sf-text-primary">
              <X className="h-3 w-3" aria-hidden="true" />Cancel
            </button>
          </div>
          <div className="h-1 overflow-hidden rounded-sm bg-sf-dark-600">
            <div className="h-full bg-sf-accent transition-all" style={{ width: `${Math.max(2, Number(job.progress) || 0)}%` }} />
          </div>
        </div>
      )}
      {error && <p className="text-[10px] text-sf-error" role="alert">{error}</p>}
      {error && mentionsWorkflowSetup(error) && (
        <button type="button" data-testid="clean-voice-open-setup" onClick={() => openWorkflowSetup()}
          className="rounded-sm border border-sf-dark-600 px-2 py-1 text-[10px] text-sf-text-secondary hover:bg-sf-dark-700 hover:text-sf-text-primary">
          Open Workflow Setup
        </button>
      )}
      {current.targets.length > 0 && clip.type === 'video' && !busy && (
        <p className="text-[10px] text-sf-text-muted">Applies to this clip&apos;s linked audio.</p>
      )}
    </section>
  )
}
