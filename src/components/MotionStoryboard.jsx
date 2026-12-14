import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Film, Image as ImageIcon, RefreshCw, Sparkles, X } from 'lucide-react'
import { moveShot, removeShot, setSceneOverlay, setSceneSeconds, shotChoices, shotThumbnail, swapShot } from '../utils/motion/storyboard.mjs'

const iconButton = 'inline-flex h-6 w-6 items-center justify-center rounded-sm text-sf-text-muted transition-colors hover:bg-sf-dark-600 hover:text-sf-text-primary disabled:cursor-not-allowed disabled:opacity-30'
const field = 'rounded-md border border-sf-dark-600 bg-sf-dark-900 px-2 py-1 text-xs text-sf-text-primary placeholder:text-sf-text-muted focus:border-sf-accent focus:outline-hidden'

/** Text or number field that saves on blur or Enter, so typing is never cut short. */
function DraftField({ value, onCommit, ...props }) {
  const [draft, setDraft] = useState(String(value ?? ''))
  useEffect(() => { setDraft(String(value ?? '')) }, [value])
  const commit = () => { if (draft !== String(value ?? '')) onCommit(draft) }
  return (
    <input {...props} value={draft} onChange={(event) => setDraft(event.target.value)} onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur()
        if (event.key === 'Escape') { setDraft(String(value ?? '')); event.currentTarget.blur() }
      }} />
  )
}

function Thumb({ item, asset }) {
  const thumb = shotThumbnail(asset)
  const Icon = item?.type === 'image' ? ImageIcon : Film
  return (
    <div className="flex aspect-video w-full items-center justify-center overflow-hidden rounded-sm bg-sf-dark-800">
      {thumb.url
        ? <img src={thumb.url} alt="" className="h-full w-full object-cover" loading="lazy" decoding="async" draggable={false} />
        : <Icon className="h-5 w-5 text-sf-text-muted" />}
    </div>
  )
}

/**
 * The Plan stage as a storyboard: one row per scene with a tile per shot.
 * Every change goes through `onEdit(fn)`, where fn turns the current plan
 * (ref form) into the next one with the pure helpers in storyboard.mjs.
 */
export default function MotionStoryboard({ plan, inventory, assetsById, tr, onEdit, onMakeInGenerate, disabled = false }) {
  const [picker, setPicker] = useState(null) // { scene, shot }
  const dragging = useRef(null) // { scene, shot }
  const [dropTarget, setDropTarget] = useState(null)
  const byRef = new Map(inventory.map((item) => [item.ref, item]))
  const choices = shotChoices(inventory)
  const s = (key, vars, fallback) => tr(`storyboard.${key}`, vars, fallback)

  const edit = (fn) => { setPicker(null); onEdit(fn) }
  const dropOn = (sceneIndex, shotIndex) => {
    const from = dragging.current
    dragging.current = null
    setDropTarget(null)
    if (!from || from.scene !== sceneIndex || from.shot === shotIndex) return
    edit((p) => moveShot(p, inventory, sceneIndex, from.shot, shotIndex))
  }

  if (!plan.scenes.length) {
    return <p className="rounded-lg border border-sf-dark-700 bg-sf-dark-900 p-4 text-xs text-sf-text-secondary">{s('noScenes', undefined, 'Every scene was removed. Write the plan again or use Quick assemble.')}</p>
  }

  return (
    <ol className="space-y-3" data-testid="motion-storyboard">
      {plan.scenes.map((scene, sceneIndex) => (
        <li key={scene.id} className="rounded-lg border border-sf-dark-700 bg-sf-dark-900 p-3 text-xs" data-testid="motion-scene">
          <div className="flex flex-wrap items-start gap-3">
            <div className="min-w-0 flex-1">
              <div className="font-semibold">{sceneIndex + 1}. {scene.title}</div>
              {scene.purpose && <p className="mt-0.5 text-sf-text-secondary">{scene.purpose}</p>}
            </div>
            <label className="flex items-center gap-1.5 text-[11px] text-sf-text-muted">{s('seconds', undefined, 'Seconds')}
              <DraftField className={`${field} w-16 font-mono`} type="number" min={1} max={600} step="0.5" value={scene.seconds} disabled={disabled}
                data-testid="motion-scene-seconds" onCommit={(value) => edit((p) => setSceneSeconds(p, inventory, sceneIndex, value))} />
            </label>
            <label className="flex min-w-[12rem] flex-1 items-center gap-1.5 text-[11px] text-sf-text-muted">{s('overlay', undefined, 'Text on screen')}
              <DraftField className={`${field} min-w-0 flex-1`} type="text" maxLength={90} placeholder={s('overlayPlaceholder', undefined, 'No text')} value={scene.overlay} disabled={disabled}
                data-testid="motion-scene-overlay" onCommit={(value) => edit((p) => setSceneOverlay(p, inventory, sceneIndex, value))} />
            </label>
          </div>

          <div className="mt-3 flex flex-wrap gap-2">
            {scene.shots.map((shot, shotIndex) => {
              const item = shot.ref ? byRef.get(shot.ref) : null
              const isDrop = dropTarget && dropTarget.scene === sceneIndex && dropTarget.shot === shotIndex
              return (
                <div key={`${shotIndex}-${shot.ref || 'need'}`} data-testid="motion-shot"
                  draggable={!disabled}
                  onDragStart={(event) => { dragging.current = { scene: sceneIndex, shot: shotIndex }; event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(shotIndex)) }}
                  onDragEnd={() => { dragging.current = null; setDropTarget(null) }}
                  onDragOver={(event) => { if (dragging.current?.scene === sceneIndex) { event.preventDefault(); setDropTarget({ scene: sceneIndex, shot: shotIndex }) } }}
                  onDrop={(event) => { event.preventDefault(); dropOn(sceneIndex, shotIndex) }}
                  className={`flex w-36 flex-col gap-1 rounded-md border p-1.5 ${isDrop ? 'border-sf-accent' : item ? 'border-sf-dark-600 bg-sf-dark-800/60' : 'border-dashed border-amber-500/50'} ${disabled ? '' : 'cursor-grab'}`}>
                  {item ? (
                    <>
                      <Thumb item={item} asset={assetsById.get(item.assetId)} />
                      <span className="truncate text-[10px]" title={shot.note ? `${item.name} · ${shot.note}` : item.name}>{item.name}</span>
                    </>
                  ) : (
                    <div className="flex aspect-video w-full flex-col items-center justify-center gap-1 rounded-sm bg-amber-500/5 px-1.5 text-center">
                      <span className="line-clamp-2 text-[10px] text-amber-200" title={shot.need}>{tr('needs', undefined, 'Needs')}: {shot.need}</span>
                      <button type="button" className="inline-flex items-center gap-1 text-[10px] text-sf-accent hover:underline disabled:opacity-40" disabled={disabled}
                        onClick={() => onMakeInGenerate(shot.need)} data-testid="motion-shot-generate"><Sparkles className="h-3 w-3" />{s('makeInGenerate', undefined, 'Make it in Generate')}</button>
                    </div>
                  )}
                  <div className="flex items-center justify-between">
                    <span className="flex">
                      <button type="button" className={iconButton} disabled={disabled || shotIndex === 0} aria-label={s('moveEarlier', undefined, 'Move earlier')} title={s('moveEarlier', undefined, 'Move earlier')}
                        onClick={() => edit((p) => moveShot(p, inventory, sceneIndex, shotIndex, shotIndex - 1))}><ArrowLeft className="h-3 w-3" /></button>
                      <button type="button" className={iconButton} disabled={disabled || shotIndex === scene.shots.length - 1} aria-label={s('moveLater', undefined, 'Move later')} title={s('moveLater', undefined, 'Move later')}
                        onClick={() => edit((p) => moveShot(p, inventory, sceneIndex, shotIndex, shotIndex + 1))}><ArrowRight className="h-3 w-3" /></button>
                    </span>
                    <span className="flex">
                      <button type="button" className={iconButton} disabled={disabled || !choices.length} data-testid="motion-shot-swap"
                        aria-label={item ? s('swap', undefined, 'Swap shot') : s('useElement', undefined, 'Use an element')} title={item ? s('swap', undefined, 'Swap shot') : s('useElement', undefined, 'Use an element')}
                        onClick={() => setPicker(picker?.scene === sceneIndex && picker?.shot === shotIndex ? null : { scene: sceneIndex, shot: shotIndex })}><RefreshCw className="h-3 w-3" /></button>
                      <button type="button" className={iconButton} disabled={disabled} aria-label={s('remove', undefined, 'Remove shot')} title={s('remove', undefined, 'Remove shot')} data-testid="motion-shot-remove"
                        onClick={() => edit((p) => removeShot(p, inventory, sceneIndex, shotIndex))}><X className="h-3 w-3" /></button>
                    </span>
                  </div>
                </div>
              )
            })}
            {!scene.shots.length && <span className="self-center text-[11px] text-sf-text-muted">{s('titleOnly', undefined, 'Title card only')}</span>}
          </div>

          {picker?.scene === sceneIndex && (
            <div className="mt-3 rounded-md border border-sf-dark-600 bg-sf-dark-950 p-2" data-testid="motion-shot-picker">
              <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-sf-text-secondary">
                {s('pickTitle', { n: picker.shot + 1 }, 'Pick a video or image for shot {{n}}')}
                <button type="button" className={iconButton} aria-label={s('cancel', undefined, 'Cancel')} onClick={() => setPicker(null)}><X className="h-3 w-3" /></button>
              </div>
              <div className="flex flex-wrap gap-2">
                {choices.map((choice) => (
                  <button key={choice.ref} type="button" className="flex w-28 flex-col gap-1 rounded-md border border-sf-dark-600 p-1 text-left hover:border-sf-accent/60" data-testid="motion-shot-choice"
                    onClick={() => edit((p) => swapShot(p, inventory, picker.scene, picker.shot, choice.ref))}>
                    <Thumb item={choice} asset={assetsById.get(choice.assetId)} />
                    <span className="truncate text-[10px]">{choice.name}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </li>
      ))}
    </ol>
  )
}
