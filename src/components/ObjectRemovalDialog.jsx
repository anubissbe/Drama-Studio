import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Eraser, Eye, Loader2, X } from 'lucide-react'
import useTimelineStore from '../stores/timelineStore'
import useAssetsStore from '../stores/assetsStore'
import { mentionsWorkflowSetup, openWorkflowSetup } from '../utils/workflowSetupLink.mjs'
import { getShapeMaskCanvases } from '../utils/shapeMask'
import {
  getDefaultMaskSource, getRemovalShapeMask, planObjectRemoval, resolveMaskSource,
} from '../utils/objectRemovalWorkflow.mjs'
import { prepareObjectRemovalSource, previewObjectRemovalMask, runObjectRemoval } from '../services/objectRemoval'

const formatSeconds = (value) => `${Number(Number(value || 0).toFixed(2))} s`
// Brand accent (sf-accent, #D5FA00) for the mask overlay pixels.
const ACCENT_RGB = [213, 250, 0]

/**
 * Tint a white-on-black mask image into a translucent accent overlay (data URL).
 * Pass the frame's size to stretch the mask onto it: the drawn shape mask
 * rasterizes at a fixed 16:9 size, so without that it would sit wrong over a
 * vertical or 4:3 frame.
 */
function tintMask(image, targetWidth = 0, targetHeight = 0) {
  const width = targetWidth || image.naturalWidth || image.width
  const height = targetHeight || image.naturalHeight || image.height
  if (!width || !height) return ''
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  ctx.drawImage(image, 0, 0, width, height)
  const data = ctx.getImageData(0, 0, width, height)
  for (let i = 0; i < data.data.length; i += 4) {
    const coverage = data.data[i] / 255
    data.data[i] = ACCENT_RGB[0]
    data.data[i + 1] = ACCENT_RGB[1]
    data.data[i + 2] = ACCENT_RGB[2]
    data.data[i + 3] = Math.round(coverage * 150)
  }
  ctx.putImageData(data, 0, 0)
  return canvas.toDataURL('image/png')
}

function loadImage(url) {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('Could not load the mask preview.'))
    image.src = url
  })
}

/**
 * Timeline › clip menu › "Remove an object (AI)…".
 * 1. Describe the object (SAM3 finds and follows it) or use the shape mask
 *    drawn on the clip; preview the mask on the first frame.
 * 2. "Remove object" runs Wan VACE locally (services/objectRemoval.js) and
 *    imports the cleaned take as a new asset.
 * 3. "Swap into clip" replaces the clip source through Smart Replace, as one
 *    undo step. The original stays in the project either way.
 */
export default function ObjectRemovalDialog({ clipId, onClose }) {
  const clips = useTimelineStore((state) => state.clips)
  const tracks = useTimelineStore((state) => state.tracks)
  const transitions = useTimelineStore((state) => state.transitions)
  const getAssetById = useAssetsStore((state) => state.getAssetById)
  const clip = clips.find((item) => item.id === clipId)
  const asset = clip?.assetId ? getAssetById(clip.assetId) : null
  const hasShape = Boolean(getRemovalShapeMask(clip))

  const [maskSource, setMaskSource] = useState(() => getDefaultMaskSource(clip))
  const [textPrompt, setTextPrompt] = useState('')
  const [phase, setPhase] = useState('review') // review | busy | ready | applied
  const [status, setStatus] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const [frozenPlan, setFrozenPlan] = useState(null)
  const [overlay, setOverlay] = useState('')
  const [previewKey, setPreviewKey] = useState('')
  const [shapeRemoved, setShapeRemoved] = useState(false)
  const sourceRef = useRef(null) // { key, videoName }
  const videoRef = useRef(null)
  const dialogRef = useRef(null)

  const livePlan = useMemo(() => planObjectRemoval({ clips, tracks, transitions, getAsset: getAssetById, clipId }),
    [clips, tracks, transitions, getAssetById, clipId])
  const plan = frozenPlan || livePlan
  const mask = useMemo(() => resolveMaskSource({ source: maskSource, clip, textPrompt }), [maskSource, clip, textPrompt])
  const planKey = livePlan.ok ? `${livePlan.assetId}:${livePlan.video.startSeconds}:${livePlan.video.durationSeconds}` : ''

  useEffect(() => {
    dialogRef.current?.focus()
    const onKey = (event) => { if (event.key === 'Escape' && phase !== 'busy') { event.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose, phase])

  // Show the first frame of the range that will be processed.
  useEffect(() => {
    const video = videoRef.current
    if (!video || !plan.ok) return
    const seek = () => { try { video.currentTime = plan.video.startSeconds + 0.001 } catch (_) { /* not ready */ } }
    if (video.readyState >= 1) seek()
    else video.addEventListener('loadedmetadata', seek, { once: true })
  }, [plan.ok, plan.video?.startSeconds])

  // The drawn shape previews instantly; a text mask needs "Preview mask".
  useEffect(() => {
    if (maskSource !== 'shape' || !mask.ok) {
      if (maskSource === 'shape') setOverlay('')
      return
    }
    const canvases = getShapeMaskCanvases(mask.shapeMask)
    setOverlay(canvases?.luma ? tintMask(canvases.luma, plan.ok ? plan.width : 0, plan.ok ? plan.height : 0) : '')
    setPreviewKey('shape')
  }, [maskSource, mask, plan.ok, plan.width, plan.height])

  const textPreviewCurrent = maskSource === 'text' && mask.ok && previewKey === `text:${mask.textPrompt}`
  const visibleOverlay = maskSource === 'shape' || textPreviewCurrent ? overlay : ''

  const ensureSource = async () => {
    if (sourceRef.current?.key === planKey) return sourceRef.current
    const prepared = await prepareObjectRemovalSource({ plan: livePlan, onStatus: (next) => setStatus(next?.message || '') })
    sourceRef.current = { key: planKey, ...prepared }
    return sourceRef.current
  }

  const previewMask = async () => {
    if (!livePlan.ok || !mask.ok || maskSource !== 'text' || phase !== 'review') return
    setPhase('busy')
    setError('')
    try {
      const source = await ensureSource()
      const url = await previewObjectRemovalMask({ plan: livePlan, source, textPrompt: mask.textPrompt,
        onStatus: (next) => setStatus(next?.message || '') })
      try {
        setOverlay(tintMask(await loadImage(url)))
      } finally {
        URL.revokeObjectURL(url)
      }
      setPreviewKey(`text:${mask.textPrompt}`)
      setStatus('The highlighted area is what will be removed (shown on the first frame). If it is empty or wrong, change the description.')
    } catch (err) {
      setError(err?.message || 'The mask preview failed.')
      setStatus('')
    } finally {
      setPhase('review')
    }
  }

  const start = async () => {
    if (!livePlan.ok || !mask.ok || phase !== 'review') return
    setFrozenPlan(livePlan)
    setPhase('busy')
    setError('')
    try {
      const source = await ensureSource()
      const outcome = await runObjectRemoval({ plan: livePlan, source, mask, onStatus: (next) => setStatus(next?.message || '') })
      setResult(outcome)
      setPhase('ready')
      setStatus('The cleaned take is in the project. Swap it into the clip, or keep it for later.')
    } catch (err) {
      setPhase('review')
      setFrozenPlan(null)
      setError(err?.message || 'Object removal failed.')
      setStatus('')
    }
  }

  const swap = () => {
    if (phase !== 'ready' || !result?.asset) return
    const nextAsset = useAssetsStore.getState().getAssetById(result.asset.id) || result.asset
    const request = { clipId, asset: nextAsset, sourceInSeconds: plan.sourceInSeconds }
    const store = useTimelineStore.getState()
    const preview = store.previewSmartReplace(request)
    if (!preview?.ok) { setError(preview?.reason || 'The take could not replace this clip. It is still in the project.'); return }
    const applied = store.applySmartReplace(request, preview.token)
    if (!applied?.ok) { setError(applied?.reason || 'The take could not replace this clip. It is still in the project.'); return }
    setPhase('applied')
    setError('')
    setStatus('Swapped into the clip. Undo with Ctrl+Z.')
  }

  const removeMarkingShape = () => {
    useTimelineStore.getState().updateClipShapeMask(clipId, null, true)
    setShapeRemoved(true)
    setStatus('Shape mask removed from the clip. Undo with Ctrl+Z.')
  }

  const busy = phase === 'busy'
  const editable = phase === 'review'
  const showShapeCleanup = phase === 'applied' && maskSource === 'shape' && !shapeRemoved && Boolean(useTimelineStore.getState().clips.find((item) => item.id === clipId)?.shapeMask)

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/60 p-3 sm:p-4"
      onMouseDown={(event) => { event.stopPropagation(); if (event.target === event.currentTarget && !busy) onClose() }}
      onClick={(event) => event.stopPropagation()}
      onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}>
      <section ref={dialogRef} role="dialog" aria-modal="true" aria-labelledby="object-removal-title" data-testid="object-removal-dialog" tabIndex={-1}
        className="flex max-h-[90vh] w-full min-w-0 max-w-xl flex-col overflow-hidden rounded-lg border border-sf-dark-600 bg-sf-dark-800 text-sf-text-primary shadow-2xl">
        <header className="flex shrink-0 items-start gap-3 border-b border-sf-dark-700 px-4 py-3">
          <div className="min-w-0 flex-1">
            <h2 id="object-removal-title" className="flex items-center gap-1.5 text-sm font-medium"><Eraser className="h-4 w-4 text-sf-accent" />Remove an object</h2>
            <p className="mt-1 text-xs leading-relaxed text-sf-text-muted">Paint an object out of “{clip?.name || 'this clip'}” with Wan VACE on your ComfyUI. The original stays in the project.</p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close object removal" className="rounded p-1 text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary disabled:opacity-40"><X className="h-4 w-4" /></button>
        </header>
        <div className="min-h-0 space-y-4 overflow-y-auto px-4 py-4 text-xs">
          <div className="relative overflow-hidden rounded-sm border border-sf-dark-600 bg-black" data-testid="object-removal-frame">
            {asset?.url
              ? <video ref={videoRef} src={asset.url} muted playsInline preload="auto" className="block max-h-64 w-full object-contain" />
              : <div className="flex h-40 items-center justify-center text-sf-text-muted">No preview available</div>}
            {visibleOverlay && asset?.url && (
              <img src={visibleOverlay} alt="" data-testid="object-removal-mask-overlay" className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
            )}
          </div>

          <fieldset className="space-y-2" disabled={!editable}>
            <legend className="mb-1.5 font-medium">What should go?</legend>
            <label className="flex items-start gap-2">
              <input type="radio" name="object-removal-source" value="text" checked={maskSource === 'text'} onChange={() => { setMaskSource('text'); setError('') }} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block">Describe it</span>
                <span className="mt-1 flex gap-2">
                  <input type="text" data-testid="object-removal-prompt" value={textPrompt} maxLength={200}
                    onChange={(event) => { setTextPrompt(event.target.value); setMaskSource('text'); setError('') }}
                    onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); void previewMask() } }}
                    placeholder="e.g. red car, boom microphone, person on the left"
                    className="min-w-0 flex-1 rounded-sm border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 disabled:opacity-50" />
                  <button type="button" data-testid="object-removal-preview" onClick={previewMask}
                    disabled={!editable || maskSource !== 'text' || !mask.ok || !livePlan.ok}
                    className="flex items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-1.5 hover:bg-sf-dark-700 disabled:opacity-40">
                    <Eye className="h-3 w-3" />Preview mask
                  </button>
                </span>
                <span className="mt-1 block leading-relaxed text-sf-text-muted">SAM 3 finds it on the first frame and follows it through the clip, so it should be visible at the start.</span>
              </span>
            </label>
            <label className={`flex items-start gap-2 ${hasShape ? '' : 'opacity-60'}`}>
              <input type="radio" name="object-removal-source" value="shape" checked={maskSource === 'shape'} disabled={!hasShape}
                onChange={() => { setMaskSource('shape'); setError('') }} className="mt-0.5" />
              <span className="min-w-0 flex-1">
                <span className="block">Use the shape mask drawn on this clip</span>
                <span className="mt-0.5 block leading-relaxed text-sf-text-muted">
                  {hasShape
                    ? 'Everything inside the shape is replaced, on every frame. Best for objects that stay in place.'
                    : 'Draw a shape mask over the object first (Inspector › Mask, or draw it in the viewer).'}
                </span>
              </span>
            </label>
          </fieldset>

          <div data-testid="object-removal-summary" className="space-y-1.5 rounded-sm border border-sf-dark-600 bg-sf-dark-900/50 px-3 py-2.5 leading-relaxed">
            {plan.ok ? <>
              <p>Processes {formatSeconds(plan.segmentSeconds)} of source video ({plan.frameCount} frames, the clip plus transition handles) at {plan.width}×{plan.height}. Only the masked area changes; the rest keeps its full quality.</p>
              <p className="text-sf-text-muted">Runs locally on your GPU and takes a few minutes. Free, no credits.</p>
            </> : <p className="text-amber-200">{plan.reason}</p>}
            {plan.ok && !mask.ok && editable && <p className="text-sf-text-muted">{mask.reason}</p>}
          </div>

          {(status || error) && (
            <p role={error ? 'alert' : 'status'} aria-live="polite" data-testid="object-removal-status"
              className={`rounded-sm border px-3 py-2 leading-relaxed ${error ? 'border-amber-500/30 bg-amber-500/10 text-amber-200' : 'border-sf-dark-600 text-sf-text-muted'}`}>
              {busy && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />}{error || status}
            </p>
          )}
          {error && mentionsWorkflowSetup(error) && (
            <button type="button" data-testid="object-removal-open-setup" onClick={() => { openWorkflowSetup(); onClose() }} disabled={busy}
              className="rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] text-sf-text-secondary hover:bg-sf-dark-700 hover:text-sf-text-primary disabled:opacity-40">
              Open Workflow Setup
            </button>
          )}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-sf-dark-700 px-4 py-3">
          {showShapeCleanup && (
            <button type="button" data-testid="object-removal-clear-shape" onClick={removeMarkingShape}
              className="mr-auto rounded-sm border border-sf-dark-600 px-3 py-1.5 text-xs hover:bg-sf-dark-700">Remove the shape mask from the clip</button>
          )}
          <button type="button" onClick={onClose} disabled={busy} className="rounded border border-sf-dark-600 px-3 py-1.5 text-xs hover:bg-sf-dark-700 disabled:opacity-40">
            {phase === 'ready' ? 'Keep take only' : phase === 'applied' ? 'Done' : 'Cancel'}
          </button>
          {(phase === 'review' || phase === 'busy') && (
            <button type="button" data-testid="object-removal-run" onClick={start} disabled={!livePlan.ok || !mask.ok || busy}
              className="rounded bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-dark-950 hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40">
              {busy ? 'Working…' : 'Remove object'}
            </button>
          )}
          {phase === 'ready' && (
            <button type="button" data-testid="object-removal-swap" onClick={swap}
              className="rounded bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-dark-950 hover:brightness-110">Swap into clip</button>
          )}
        </footer>
      </section>
    </div>, document.body,
  )
}
