import { useEffect, useRef, useState } from 'react'
import useTimelineStore from '../stores/timelineStore'
import useComfySetupStore, { ensureComfyFor } from '../stores/comfySetupStore'
import { getAutoReframeEligibility, runAutoReframe } from '../services/autoReframe'
import { DEFAULT_REFRAME_SUBJECT } from '../utils/reframeMaskJob.mjs'
import ModalShell, { buttonClass, primaryButtonClass, fieldClass } from './audio/ModalShell'

function MethodOption({ value, selected, onSelect, title, detail, disabled, children }) {
  return (
    <label className={`block cursor-pointer rounded-lg border p-3 ${selected ? 'border-sf-accent bg-sf-dark-800' : 'border-sf-dark-600 hover:bg-sf-dark-800/60'} ${disabled ? 'opacity-50' : ''}`}>
      <div className="flex items-start gap-2">
        <input type="radio" name="auto-reframe-method" value={value} checked={selected} disabled={disabled}
          onChange={() => onSelect(value)} className="mt-0.5 accent-sf-accent" />
        <div className="min-w-0 flex-1">
          <div className="text-xs font-medium text-sf-text-primary">{title}</div>
          <div className="mt-0.5 text-[11px] leading-relaxed text-sf-text-muted">{detail}</div>
          {selected && children}
        </div>
      </div>
    </label>
  )
}

/**
 * Auto-reframe one video clip: pick how to find the subject, analyze, and
 * apply as one undo step. The AI option goes through ensureComfyFor.
 */
export default function AutoReframeDialog({ clipId, onClose, onDone }) {
  const clip = useTimelineStore((state) => state.clips.find((item) => item.id === clipId))
  const cloudOnly = useComfySetupStore((state) => state.cloudOnly)
  const [method, setMethod] = useState(cloudOnly ? 'motion' : 'subject-mask')
  const [prompt, setPrompt] = useState(DEFAULT_REFRAME_SUBJECT)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const controllerRef = useRef(null)
  const mountedRef = useRef(true)

  // Also set it back on mount: StrictMode runs the effect, the cleanup and the
  // effect again in dev, and only clearing it would leave the ref false.
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false; controllerRef.current?.abort() }
  }, [])

  const eligibility = clip ? getAutoReframeEligibility(clip) : { ok: false, reason: 'The clip is no longer on the timeline.' }

  const cancel = () => {
    controllerRef.current?.abort()
    onClose()
  }

  const start = async () => {
    if (busy || !eligibility.ok) return
    if (method === 'subject-mask' && !ensureComfyFor('Auto-reframe')) {
      // The "needs ComfyUI" dialog takes over; Quick track stays available.
      onClose()
      return
    }
    const controller = new AbortController()
    controllerRef.current = controller
    setBusy(true)
    setError('')
    setMessage('Starting…')
    try {
      const result = await runAutoReframe({
        clipId,
        method,
        prompt,
        signal: controller.signal,
        onStatus: (text) => { if (mountedRef.current && !controller.signal.aborted) setMessage(text) },
      })
      if (!mountedRef.current || controller.signal.aborted) return
      const text = !result.aspectDiffers
        ? 'Subject path saved. Vertical and square exports with "Follow subject" will keep it in frame.'
        : result.isStatic
          ? 'Reframed: the clip fills the frame, centred on the subject. Undo with Ctrl+Z.'
          : `Reframed with ${result.keyframeCount} position keyframes${result.cuts ? ` (${result.cuts} scene cut${result.cuts === 1 ? '' : 's'})` : ''}. Edit them in the Inspector, or undo with Ctrl+Z.`
      onDone?.(text)
      onClose()
    } catch (err) {
      if (!mountedRef.current || controller.signal.aborted) return
      setError(err?.message || 'Auto-reframe failed.')
      setMessage('')
    } finally {
      if (mountedRef.current) setBusy(false)
      if (controllerRef.current === controller) controllerRef.current = null
    }
  }

  const intro = !eligibility.ok
    ? eligibility.reason
    : eligibility.aspectDiffers
      ? 'Keeps the subject in frame instead of cropping the middle. The clip is scaled to fill the timeline and gets position keyframes you can edit.'
      : 'This clip already matches the timeline shape. Auto-reframe saves the subject path so vertical and square exports with "Follow subject" keep it in frame.'

  return (
    <ModalShell title="Auto-reframe" titleId="auto-reframe-title" testId="auto-reframe-dialog" onClose={cancel}
      footer={<>
        <button type="button" className={buttonClass} onClick={cancel}>Cancel</button>
        <button type="button" className={primaryButtonClass} disabled={busy || !eligibility.ok || (method === 'subject-mask' && !prompt.trim())}
          onClick={start} data-testid="auto-reframe-run">
          {busy ? 'Working…' : 'Auto-reframe'}
        </button>
      </>}>
      <p className="text-xs leading-relaxed text-sf-text-secondary">{intro}</p>
      {eligibility.ok && <div className="space-y-2" role="radiogroup" aria-label="How to find the subject">
        <MethodOption value="subject-mask" selected={method === 'subject-mask'} onSelect={setMethod} disabled={busy}
          title="Follow a person or object (AI, ComfyUI)"
          detail={cloudOnly ? 'Needs ComfyUI with Mask Generation (SAM3). You are using Drama Studio without ComfyUI.' : 'Most accurate. Runs Mask Generation (SAM3) on this clip in ComfyUI.'}>
          <label className="mt-2 block text-[11px] text-sf-text-muted">
            What to follow
            <input type="text" value={prompt} maxLength={120} disabled={busy} onChange={(event) => setPrompt(event.target.value)}
              placeholder="person, dog, red car…" className={`${fieldClass} mt-1`} data-testid="auto-reframe-prompt" />
          </label>
        </MethodOption>
        <MethodOption value="motion" selected={method === 'motion'} onSelect={setMethod} disabled={busy}
          title="Quick track (no ComfyUI)"
          detail="Follows movement and contrast. Fast and works offline; best when one subject moves against a calm background." />
      </div>}
      {message && <p className="text-xs text-sf-text-secondary" role="status">{message}</p>}
      {error && <p className="rounded-sm border border-amber-500/30 bg-amber-500/10 p-2 text-xs text-amber-200" role="alert">{error}</p>}
    </ModalShell>
  )
}
