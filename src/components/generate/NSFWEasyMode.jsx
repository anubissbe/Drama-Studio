import { useEffect, useMemo, useState } from 'react'
import { Check, Clapperboard, ImagePlus, Lock, Sparkles, Trash2, User } from 'lucide-react'
import LongShotBuilder from './LongShotBuilder'
import useCastLockerStore from '../../stores/castLockerStore'
import { NSFW_VIDEO_TEMPLATES, NSFW_VIDEO_TEMPLATE_IDS, NSFW_KEYFRAME_MODELS, NSFW_KEYFRAME_MODES, NSFW_KEYFRAME_WORKFLOW_ID } from '../../config/nsfwVideoTemplates'
import { normalizeNsfwKeyframeMode } from '../../utils/nsfwKeyframes.mjs'
import { buildNsfwStoryboard, clampStoryboardCount, updateStoryboardShot, NSFW_STORYBOARD_LIMITS } from '../../utils/nsfwStoryboard.mjs'
import { getWorkflowDisplayLabel } from '../../config/generateWorkspaceConfig'

const ENGINE_LABELS = {
  kling: 'Kling 3.0 Omni',
  vidu: 'Vidu Q2 Pro Fast',
  grok: 'Grok Imagine Video',
}

/**
 * Director › Adult Scene (18+). A guided flow over the Studio X NSFW scene
 * templates: pick a scene, a start picture (project asset) or a cast member
 * (cast lock — the face anchor becomes the start frame), add direction, and
 * Long Shot chains the segments into one video of up to 5 minutes on a new
 * timeline. The opening still is generated from the cast face (Qwen Image
 * Edit) so the chain starts on the cast member instead of a stock picture.
 * The heavy lifting (plan, cost, run, place) is LongShotBuilder;
 * this component only collects the scene, the start, the stills and the
 * direction.
 */
export default function NSFWEasyMode({
  initialTemplateId = '',
  assets = [],
  castMembers = [],
  castProjectKey = null,
  selectedAssetId = null,
  onSelectStartAsset,
  onImportStartImage,
  fps = 24,
  durationPresets = [2, 3, 5, 8],
  startImageLabel = '',
  castLockLabel = '',
  routes = {},
  pricing = {},
  onBeforeStart,
  onRunSegment,
  onPlace,
  onSelectTemplate,
  localQuality = 'draft',
  onLocalQualityChange,
}) {
  const [templateId, setTemplateId] = useState(
    () => (NSFW_VIDEO_TEMPLATE_IDS.includes(initialTemplateId) ? initialTemplateId : NSFW_VIDEO_TEMPLATES[0]?.id || '')
  )
  // A Director card for one scene preselects that scene in the flow.
  useEffect(() => {
    if (NSFW_VIDEO_TEMPLATE_IDS.includes(initialTemplateId)) setTemplateId(initialTemplateId)
  }, [initialTemplateId])
  // Keep the workspace's workflowId on this scene: Long Shot routes, pricing
  // and the cloud-graph check all read it, and entering through a Director
  // card never sets it.
  useEffect(() => {
    if (templateId) onSelectTemplate?.(templateId)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onSelectTemplate is an inline prop; syncing templateId is the point
  }, [templateId])
  const [direction, setDirection] = useState('')
  const [keyframeMode, setKeyframeMode] = useState(NSFW_KEYFRAME_MODES.FIRST)
  const [keyframeModel, setKeyframeModel] = useState(NSFW_KEYFRAME_MODELS.EDIT_2509)
  const [cloudModel, setCloudModel] = useState('')
  const [cloudModels, setCloudModels] = useState([])
  const [loadingModels, setLoadingModels] = useState(false)
  const [importing, setImporting] = useState(false)
  const [boardShots, setBoardShots] = useState([])
  const [boardCount, setBoardCount] = useState(6)
  // Off, stills repeat the whole explicit scene and providers start refusing
  // them. On, the still is built from the setting only.
  const [tameStills, setTameStills] = useState(true)

  const activeLock = useCastLockerStore((state) => state.activeLock)
  const lockProjectKey = useCastLockerStore((state) => state.lockProjectKey)
  const setActiveLock = useCastLockerStore((state) => state.setActiveLock)

  const template = useMemo(
    () => NSFW_VIDEO_TEMPLATES.find((entry) => entry.id === templateId) || NSFW_VIDEO_TEMPLATES[0],
    [templateId],
  )
  const imageAssets = useMemo(() => assets.filter((asset) => asset?.type === 'image'), [assets])
  const lockActive = Boolean(activeLock?.castId && castProjectKey && lockProjectKey === castProjectKey)

  const assetUrl = (assetId) => {
    const asset = assets.find((candidate) => candidate?.id === assetId)
    return asset?.url || asset?.path || ''
  }

  // A still can only be built from a face; without a lock or a picked picture
  // the chain has to start from whatever picture is there.
  const hasReference = Boolean(lockActive || selectedAssetId)
  const keyframeModeLabel = normalizeNsfwKeyframeMode(keyframeMode)
  const boardActive = boardShots.length > 0
  // A storyboard is shots, and a shot starts on its own picture: the board
  // therefore always turns per-shot stills on.
  const effectiveKeyframeMode = boardActive ? NSFW_KEYFRAME_MODES.EACH_SEGMENT : keyframeModeLabel
  const keyframesForRun = hasReference && effectiveKeyframeMode !== NSFW_KEYFRAME_MODES.OFF
    ? {
      mode: effectiveKeyframeMode,
      model: keyframeModel,
      cloudModel: keyframeModel === NSFW_KEYFRAME_MODELS.CLOUD ? cloudModel : '',
      tame: tameStills,
      workflowId: NSFW_KEYFRAME_WORKFLOW_ID,
      label: getWorkflowDisplayLabel(NSFW_KEYFRAME_WORKFLOW_ID) || 'Qwen Image Edit',
    }
    : null

  const pickTemplate = (id) => {
    setTemplateId(id)
    if (typeof onSelectTemplate === 'function') onSelectTemplate(id)
  }

  const toggleCastLock = (castId) => {
    if (lockActive && activeLock?.castId === castId) {
      setActiveLock(null, null)
      return
    }
    setActiveLock({ castId, wardrobeId: null }, castProjectKey)
  }

  // One face photo in, everything else automatic: import a picture from disk,
  // register it in the project and make it the start image right away.
  const importStartImage = async () => {
    if (importing || typeof onImportStartImage !== 'function') return
    setImporting(true)
    try {
      const asset = await onImportStartImage()
      if (asset) onSelectStartAsset?.(asset)
    } finally {
      setImporting(false)
    }
  }

  const buildBoard = () => {
    if (!template) return
    setBoardShots(buildNsfwStoryboard({
      scene: template.scene,
      direction,
      count: clampStoryboardCount(boardCount),
    }).shots)
    setKeyframeMode(NSFW_KEYFRAME_MODES.EACH_SEGMENT)
  }

  const basePrompt = template
    ? [template.scaffold, direction.trim()].filter(Boolean).join('\n\nCreator direction: ')
    : ''

  return (
    <div className="flex flex-col gap-4" data-testid="nsfw-easy-mode">
      {/* Step 1 — scene */}
      <section className="rounded-xl border border-sf-dark-700 bg-sf-dark-900/40 p-3">
        <div className="flex items-center gap-2">
          <Sparkles className="h-3.5 w-3.5 text-sf-accent" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-sf-text-primary">1 · Scene</h3>
          <span className="rounded-sm bg-sf-dark-700 px-1.5 py-0.5 text-[9px] font-semibold text-sf-text-muted">18+</span>
        </div>
        <div className="mt-2 grid grid-cols-2 gap-2 lg:grid-cols-3">
          {NSFW_VIDEO_TEMPLATES.map((entry) => {
            const selected = entry.id === template?.id
            return (
              <button
                key={entry.id}
                type="button"
                data-testid={`nsfw-scene-${entry.id}`}
                onClick={() => pickTemplate(entry.id)}
                className={`rounded-lg border p-2.5 text-left transition-colors ${selected
                  ? 'border-sf-accent bg-sf-accent/10'
                  : 'border-sf-dark-600 bg-sf-dark-800 hover:border-sf-dark-500'}`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-sf-text-primary">{entry.title}</span>
                  {selected && <Check className="h-3.5 w-3.5 text-sf-accent" />}
                </div>
                <div className="mt-0.5 text-[10px] text-sf-text-muted">{ENGINE_LABELS[entry.engine] || entry.provider}</div>
                <div className="mt-1 line-clamp-2 text-[10.5px] leading-snug text-sf-text-secondary">
                  {String(entry.scaffold).split('SCENE — ')[1]?.split('.')[0] || entry.description}
                </div>
              </button>
            )
          })}
        </div>
      </section>

      {/* Step 2 — start picture or cast member */}
      <section className="rounded-xl border border-sf-dark-700 bg-sf-dark-900/40 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-sf-text-primary">2 · Start</h3>
        <p className="mt-1 text-[10.5px] text-sf-text-muted">
          Pick a reference image, or lock a cast member — their face anchor becomes the start frame and stays consistent through every segment.
        </p>
        <div className="mt-2 grid gap-3 lg:grid-cols-2">
          <div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] uppercase tracking-wider text-sf-text-muted">Reference image</span>
              <button
                type="button"
                data-testid="nsfw-import-start-image"
                onClick={importStartImage}
                disabled={importing}
                className="inline-flex items-center gap-1 rounded-md border border-sf-dark-600 bg-sf-dark-800 px-2 py-1 text-[10px] text-sf-text-secondary transition-colors hover:border-sf-accent/60 hover:text-sf-text-primary disabled:opacity-50"
              >
                <ImagePlus className="h-3 w-3" />
                {importing ? 'Importing…' : 'Import photo'}
              </button>
            </div>
            {imageAssets.length === 0 ? (
              <div className="mt-1.5 rounded-lg border border-dashed border-sf-dark-600 p-3 text-[10.5px] text-sf-text-muted">
                No images in this project yet. Use <strong>Import photo</strong> to pick one face picture — it becomes the start frame.
              </div>
            ) : (
              <div className="mt-1.5 grid max-h-44 grid-cols-4 gap-1.5 overflow-y-auto pr-1">
                {imageAssets.map((asset) => {
                  const selected = asset.id === selectedAssetId && !lockActive
                  const url = asset.url || asset.path
                  return (
                    <button
                      key={asset.id}
                      type="button"
                      title={asset.name || asset.id}
                      onClick={() => onSelectStartAsset?.(asset)}
                      className={`relative overflow-hidden rounded-md border transition-colors ${selected ? 'border-sf-accent' : 'border-sf-dark-600 hover:border-sf-dark-500'}`}
                    >
                      {url
                        ? <img src={url} alt={asset.name || ''} className="aspect-square w-full object-cover" />
                        : <span className="flex aspect-square w-full items-center justify-center bg-sf-dark-800 text-[9px] text-sf-text-muted">?</span>}
                      {selected && <Check className="absolute right-1 top-1 h-3.5 w-3.5 rounded-full bg-sf-accent p-0.5 text-white" />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
          <div>
            <div className="text-[10px] uppercase tracking-wider text-sf-text-muted">Cast member (Cast Locker)</div>
            {castMembers.length === 0 ? (
              <div className="mt-1.5 rounded-lg border border-dashed border-sf-dark-600 p-3 text-[10.5px] text-sf-text-muted">
                No cast members yet. Add them in the Cast &amp; Wardrobe Locker (top bar) with head-and-shoulders anchors.
              </div>
            ) : (
              <div className="mt-1.5 flex max-h-44 flex-col gap-1.5 overflow-y-auto pr-1">
                {castMembers.map((member) => {
                  const locked = lockActive && activeLock?.castId === member.id
                  const anchorUrl = assetUrl(member?.anchors?.front || member?.anchors?.threeQuarter || member?.anchors?.profile)
                  return (
                    <button
                      key={member.id}
                      type="button"
                      data-testid={`nsfw-cast-${member.id}`}
                      onClick={() => toggleCastLock(member.id)}
                      className={`flex items-center gap-2 rounded-lg border p-1.5 text-left transition-colors ${locked
                        ? 'border-sf-accent bg-sf-accent/10'
                        : 'border-sf-dark-600 bg-sf-dark-800 hover:border-sf-dark-500'}`}
                    >
                      {anchorUrl
                        ? <img src={anchorUrl} alt="" className="h-9 w-9 rounded-md object-cover" />
                        : <span className="flex h-9 w-9 items-center justify-center rounded-md bg-sf-dark-700"><User className="h-4 w-4 text-sf-text-muted" /></span>}
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-xs font-medium text-sf-text-primary">{member.name}</span>
                        <span className="block text-[9.5px] text-sf-text-muted">
                          {locked ? 'Locked — face anchor is the start frame' : 'Tap to lock onto this member'}
                        </span>
                      </span>
                      {locked && <Lock className="h-3.5 w-3.5 shrink-0 text-sf-accent" />}
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Step 3 — opening still */}
      <section className="rounded-xl border border-sf-dark-700 bg-sf-dark-900/40 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-sf-text-primary">3 · Opening still</h3>
        <p className="mt-1 text-[10.5px] text-sf-text-muted">
          The opening frame is built from the locked face with Qwen Image Edit, so the scene already looks like your cast member before the video starts. Local runs use the model on that workflow's model slots — pick an uncensored Qwen checkpoint or LoRA in Workflow Setup; Comfy Cloud runs the official Qwen 2509 graph.
        </p>
        <div className="mt-2 grid gap-1.5 sm:grid-cols-3">
          {[
            { id: NSFW_KEYFRAME_MODES.FIRST, label: 'One opening still', helper: 'Only the first frame is built; the chain continues from there.' },
            { id: NSFW_KEYFRAME_MODES.EACH_SEGMENT, label: 'A still per segment', helper: 'Every segment is rebuilt from the face — no drift down a long chain.' },
            { id: NSFW_KEYFRAME_MODES.OFF, label: 'No new still', helper: 'Start straight from the picked picture.' },
          ].map((option) => {
            const selected = keyframeModeLabel === option.id
            return (
              <button
                key={option.id}
                type="button"
                data-testid={`nsfw-keyframe-${option.id}`}
                onClick={() => setKeyframeMode(option.id)}
                className={`rounded-lg border p-2 text-left transition-colors ${selected
                  ? 'border-sf-accent bg-sf-accent/10'
                  : 'border-sf-dark-600 bg-sf-dark-800 hover:border-sf-dark-500'}`}
              >
                <div className="flex items-center justify-between gap-1">
                  <span className="text-[11px] font-semibold text-sf-text-primary">{option.label}</span>
                  {selected && <Check className="h-3 w-3 text-sf-accent" />}
                </div>
                <div className="mt-0.5 text-[9.5px] leading-snug text-sf-text-muted">{option.helper}</div>
              </button>
            )
          })}
        </div>
        {keyframeModeLabel !== NSFW_KEYFRAME_MODES.OFF && (
          <div className="mt-2 rounded-lg border border-sf-dark-700 bg-sf-dark-900/50 p-2">
            <p className="text-[10px] font-semibold uppercase tracking-wide text-sf-text-muted">Qwen model for the still</p>
            <div className="mt-1.5 grid gap-1.5 sm:grid-cols-2">
              {[
                { id: NSFW_KEYFRAME_MODELS.EDIT_2509, label: 'Qwen Image Edit 2509', helper: 'Open weights on a plain graph. Takes an uncensored checkpoint or LoRA on a local ComfyUI.' },
                { id: NSFW_KEYFRAME_MODELS.QWEN_3, label: 'Qwen Image 3.0', helper: 'Comfy’s own API node: newest model, nothing to install, but hosted and sometimes pickier.' },
              ].map((option) => {
                const selected = keyframeModel === option.id
                return (
                  <button
                    key={option.id}
                    type="button"
                    data-testid={`nsfw-keyframe-model-${option.id}`}
                    onClick={() => setKeyframeModel(option.id)}
                    className={`rounded-lg border p-2 text-left transition-colors ${selected
                      ? 'border-sf-accent bg-sf-accent/10'
                      : 'border-sf-dark-600 bg-sf-dark-800 hover:border-sf-dark-500'}`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-[11px] font-semibold text-sf-text-primary">{option.label}</span>
                      {selected && <Check className="h-3 w-3 text-sf-accent" />}
                    </div>
                    <div className="mt-0.5 text-[9.5px] leading-snug text-sf-text-muted">{option.helper}</div>
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              data-testid="nsfw-keyframe-model-cloud"
              onClick={() => setKeyframeModel(NSFW_KEYFRAME_MODELS.CLOUD)}
              className={`mt-1.5 w-full rounded-lg border p-2 text-left transition-colors ${keyframeModel === NSFW_KEYFRAME_MODELS.CLOUD
                ? 'border-sf-accent bg-sf-accent/10'
                : 'border-sf-dark-600 bg-sf-dark-800 hover:border-sf-dark-500'}`}
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-semibold text-sf-text-primary">Own model from your Cloud library</span>
                {keyframeModel === NSFW_KEYFRAME_MODELS.CLOUD && <Check className="h-3 w-3 text-sf-accent" />}
              </div>
              <div className="mt-0.5 text-[9.5px] leading-snug text-sf-text-muted">
                A CivitAI checkpoint you imported in Comfy Cloud, or a newer Qwen edit. Runs unfiltered on the open-weights graph.
              </div>
            </button>
            {keyframeModel === NSFW_KEYFRAME_MODELS.CLOUD && (
              <div className="mt-1.5 space-y-1.5">
                <div className="flex gap-1.5">
                  <select
                    data-testid="nsfw-keyframe-cloud-model"
                    value={cloudModel}
                    onChange={(event) => setCloudModel(event.target.value)}
                    className="min-w-0 flex-1 rounded-lg border border-sf-dark-600 bg-sf-dark-800 px-2 py-1.5 text-[11px] text-sf-text-primary"
                  >
                    <option value="">Pick a model…</option>
                    {cloudModels.map((name) => <option key={name} value={name}>{name}</option>)}
                  </select>
                  <button
                    type="button"
                    data-testid="nsfw-keyframe-load-models"
                    disabled={loadingModels}
                    onClick={async () => {
                      setLoadingModels(true)
                      try {
                        const result = await window.electronAPI?.comfyCloud?.objectInfo({ nodeClass: 'UNETLoader', inputName: 'unet_name' })
                        setCloudModels(Array.isArray(result?.options) ? result.options : [])
                      } finally {
                        setLoadingModels(false)
                      }
                    }}
                    className="rounded-lg border border-sf-dark-600 px-2 py-1.5 text-[11px] text-sf-text-secondary hover:text-sf-text-primary disabled:opacity-50"
                  >
                    {loadingModels ? 'Loading…' : 'Load list'}
                  </button>
                </div>
                <p className="text-[9.5px] leading-snug text-sf-text-muted">
                  Import models in Comfy Cloud (left sidebar → Model Library → Import, Creator plan or higher, safetensors only). They stay private to your account.
                </p>
              </div>
            )}
            <p className="mt-1.5 text-[9.5px] leading-snug text-sf-text-muted">
              Cloud only. A local run always edits with 2509 so your own model slots apply. 3.0 is a paid API node and costs credits per still.
            </p>
          </div>
        )}
        {!hasReference && (
          <p className="mt-2 rounded-lg border border-sf-warning/30 bg-sf-warning/10 p-2 text-[10.5px] text-sf-warning">
            Lock a cast member or pick a reference image in step 2 first; a still needs a face to build from.
          </p>
        )}
      </section>

      {/* Step 4 — direction */}
      <section className="rounded-xl border border-sf-dark-700 bg-sf-dark-900/40 p-3">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-sf-text-primary">4 · Direction (optional)</h3>
        <textarea
          value={direction}
          onChange={(event) => setDirection(event.target.value)}
          rows={2}
          placeholder="Extra direction on top of the scene, e.g. 'slower pace, evening light, she teases before building up'."
          className="mt-2 w-full rounded-lg border border-sf-dark-600 bg-sf-dark-800 px-2.5 py-1.5 text-xs text-sf-text-primary placeholder:text-sf-text-muted focus:border-sf-accent focus:outline-hidden"
        />
      </section>

      {/* Step 5 — storyboard */}
      <section className="rounded-xl border border-sf-dark-700 bg-sf-dark-900/40 p-3" data-testid="nsfw-storyboard">
        <div className="flex items-center justify-between gap-2">
          <h3 className="flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-sf-text-primary">
            <Clapperboard size={13} /> 5 · Storyboard (optional)
          </h3>
          <label className="flex items-center gap-1.5 text-[10.5px] text-sf-text-muted">
            Shots
            <select
              value={boardCount}
              onChange={(event) => setBoardCount(clampStoryboardCount(event.target.value))}
              className="rounded-md border border-sf-dark-600 bg-sf-dark-800 px-1.5 py-1 text-[11px] text-sf-text-primary"
              data-testid="nsfw-storyboard-count"
            >
              {Array.from({ length: NSFW_STORYBOARD_LIMITS.max - NSFW_STORYBOARD_LIMITS.min + 1 }, (_, index) => NSFW_STORYBOARD_LIMITS.min + index).map((value) => (
                <option key={value} value={value}>{value}</option>
              ))}
            </select>
          </label>
        </div>
        <p className="mt-1.5 text-[9.5px] leading-snug text-sf-text-muted">
          Without a board the chain is one continuous take. With one, every shot gets its own framing and its own opening still, and the shots are cut together. Edit any line; the shot list is built from the scene and your direction.
        </p>
        <label className="mt-2 flex items-start gap-1.5 text-[10.5px] leading-snug text-sf-text-muted">
          <input
            type="checkbox"
            checked={tameStills}
            onChange={(event) => setTameStills(event.target.checked)}
            className="mt-0.5"
            data-testid="nsfw-tame-stills"
          />
          <span>
            Keep stills tame: frame the body whole with soft light instead of repeating the explicit action. The video still gets the full scene; this only makes the picture providers audit easier to accept.
          </span>
        </label>
        <div className="mt-2 flex gap-1.5">
          <button
            type="button"
            onClick={buildBoard}
            disabled={!template}
            className="rounded-lg border border-sf-dark-600 px-2.5 py-1.5 text-[11px] text-sf-text-secondary transition-colors hover:text-sf-text-primary disabled:opacity-50"
            data-testid="nsfw-storyboard-build"
          >
            {boardActive ? 'Rebuild board' : 'Build storyboard'}
          </button>
          {boardActive && (
            <button
              type="button"
              onClick={() => setBoardShots([])}
              className="rounded-lg border border-sf-dark-600 px-2.5 py-1.5 text-[11px] text-sf-text-secondary transition-colors hover:text-sf-text-primary"
              data-testid="nsfw-storyboard-clear"
            >
              Clear (one take)
            </button>
          )}
        </div>
        {boardActive && (
          <ol className="mt-2 space-y-1.5">
            {boardShots.map((shot, index) => (
              <li key={index} className="rounded-lg border border-sf-dark-600 bg-sf-dark-800/60 p-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-semibold uppercase tracking-wide text-sf-text-muted">{shot.label}</span>
                  <button
                    type="button"
                    onClick={() => setBoardShots((current) => current.filter((_, position) => position !== index))}
                    className="text-sf-text-muted transition-colors hover:text-sf-error"
                    title="Remove this shot"
                    data-testid={`nsfw-storyboard-remove-${index}`}
                  >
                    <Trash2 size={11} />
                  </button>
                </div>
                <textarea
                  value={shot.prompt}
                  onChange={(event) => setBoardShots((current) => updateStoryboardShot(current, index, event.target.value))}
                  rows={2}
                  className="mt-1 w-full rounded-md border border-sf-dark-600 bg-sf-dark-900 px-2 py-1 text-[11px] text-sf-text-primary focus:border-sf-accent focus:outline-hidden"
                  data-testid={`nsfw-storyboard-shot-${index}`}
                />
              </li>
            ))}
          </ol>
        )}
        {boardActive && !hasReference && (
          <p className="mt-2 rounded-lg border border-sf-warning/30 bg-sf-warning/10 p-2 text-[10.5px] text-sf-warning">
            A shot needs a face for its still: lock a cast member or pick a reference picture in step 2.
          </p>
        )}
      </section>

      {/* The chain itself */}
      {template && (
        <LongShotBuilder
          key={template.id}
          workflowId={template.id}
          workflowLabel={`NSFW: ${template.title}`}
          durationPresets={durationPresets}
          defaultSegmentSeconds={durationPresets.includes(5) ? 5 : durationPresets[durationPresets.length - 1]}
          defaultTotalSeconds={180}
          defaultRoute="cloud"
          startImageHint="Pick a reference image (or import one) in step 2, or lock a cast member — then the whole chain runs on Comfy Cloud."
          fps={Number(fps) || 24}
          defaultPrompt={basePrompt}
          startImageLabel={startImageLabel || castLockLabel}
          castLockLabel={castLockLabel}
          storyboard={boardShots}
          keyframes={keyframesForRun}
          routes={routes.local?.available
            ? { ...routes, local: { ...routes.local, reason: 'Runs Wan 2.2 on this computer: nothing is moderated.' } }
            : routes}
          pricing={pricing}
          onBeforeStart={onBeforeStart}
          onRunSegment={onRunSegment}
          onPlace={onPlace}
          localQuality={localQuality}
          onLocalQualityChange={onLocalQualityChange}
        />
      )}
    </div>
  )
}