import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Check, CheckCircle2, ChevronRight, Clapperboard, Film, Image as ImageIcon, Info, Loader2, Mic, ScanSearch, X, Music2, Plus, Sparkles, Trash2, Undo2, Volume2, Wand2 } from 'lucide-react'
import useProjectStore from '../stores/projectStore'
import useAssetsStore from '../stores/assetsStore'
import useTimelineStore from '../stores/timelineStore'
import { useI18n } from '../i18n/I18nContext'
import { CHAT_BACKEND_CHANGED_EVENT, getChatBackendConfig, resolveChatTarget } from '../services/chatBackend'
import { writeEditPlan, writePlan } from '../services/motion/motionOrchestrator'
import { useMatureContent } from '../hooks/useMatureContent'
import { applyMotionSteps } from '../services/motion/motionApply'
import useComfySetupStore, { ensureComfyFor } from '../stores/comfySetupStore'
import { openAiSites } from '../stores/browserJobsStore'
import MotionStoryboard from './MotionStoryboard'
import { runRenderedReview } from '../services/motion/renderedReviewRunner'
import { PACK_MOTION_RECIPES_EVENT, loadPackMotionRecipes } from '../services/packImport'
import {
  ROLES,
  STAGES,
  assetDuration,
  assetIdsToRefs,
  buildInventory,
  findRecipe,
  guessRole,
  newProductionId,
  normalizeBrief,
  normalizeEditPlan,
  quickAssemble,
  recipesForContent,
  refsToAssetIds,
} from '../utils/motion/contracts.mjs'
import { describeSteps, editPlanToSteps } from '../utils/motion/editPlanToSteps.mjs'
import { reviewEditPlan } from '../utils/motion/review.mjs'
import { formatTimestamp } from '../utils/motion/renderedReview.mjs'
import { FIELD_BASE_CLASS, ROLE_SELECT_CLASS } from '../utils/motion/motionUi.mjs'
import { cutCheckFor, pickActiveProductionId, removeProduction as removeFromList, restoreProduction, revisionNoteKind, revisionStrategy, watchChatModel } from '../utils/motion/productions.mjs'

const button = 'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-xs font-medium transition-colors disabled:cursor-not-allowed disabled:opacity-40'
const primary = `${button} bg-sf-accent text-sf-dark-900 hover:brightness-110`
const quiet = `${button} border border-sf-dark-600 text-sf-text-secondary hover:border-sf-dark-500 hover:bg-sf-dark-700 hover:text-sf-text-primary`
const field = `w-full ${FIELD_BASE_CLASS}`
const ROLE_ICON = { footage: Film, image: ImageIcon, voice: Mic, music: Music2, sfx: Volume2 }
const fmt = (seconds) => {
  const s = Math.max(0, Math.round(Number(seconds) || 0))
  return s >= 60 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : `${s} s`
}
const nowIso = () => new Date().toISOString()
// The production that was open, per project, so a tab switch (which unmounts
// Motion Studio) comes back to it instead of the first in the list.
const lastActiveByProject = new Map()

/**
 * Motion Studio (docs/PLAN_MOTION_STUDIO.md): pick the elements, answer a few
 * questions, approve the AI's scene plan, then build the edit on a NEW
 * timeline in one step. Plain code applies the plan; the AI never touches
 * the timeline directly.
 */
export default function MotionStudioWorkspace({ onOpenEditor }) {
  const { t } = useI18n()
  const matureContent = useMatureContent()
  // Recipes from imported packs (pack.json in the app data folder), checked
  // again on every load; reloaded when Import pack keeps new ones.
  const [packRecipes, setPackRecipes] = useState([])
  // Until the first load ends, a pack production's recipe is unknown, not
  // missing: show neither the missing-recipe screen nor its steps yet.
  const [packsLoaded, setPacksLoaded] = useState(false)
  useEffect(() => {
    let alive = true
    const reload = () => {
      loadPackMotionRecipes()
        .then(({ recipes: list }) => { if (alive) setPackRecipes(list) })
        .catch(() => {})
        .finally(() => { if (alive) setPacksLoaded(true) })
    }
    reload()
    window.addEventListener(PACK_MOTION_RECIPES_EVENT, reload)
    return () => { alive = false; window.removeEventListener(PACK_MOTION_RECIPES_EVENT, reload) }
  }, [])
  // The 18+ recipe only exists while mature content is on; a production made
  // with it keeps working afterwards (findRecipe still resolves it).
  const recipes = useMemo(() => recipesForContent({ mature: matureContent.enabled === true, extra: packRecipes }), [matureContent.enabled, packRecipes])
  const tr = (key, vars, fallback) => t(`motionStudio.${key}`, vars, fallback)
  // Built-in recipes are translated; a pack recipe shows its own text.
  const recipeText = (item, field) => (item?.pack ? item[field] : tr(`recipes.${item?.id}.${field}`, undefined, item?.[field]))
  const questionLabel = (item, q) => (item?.pack ? q.label : tr(`questions.${item.id}.${q.id}`, undefined, q.label))
  const hasProject = useProjectStore((state) => Boolean(state.currentProject))
  const motion = useProjectStore((state) => state.currentProject?.motion)
  const setMotionData = useProjectStore((state) => state.setMotionData)
  const assets = useAssetsStore((state) => state.assets)
  const productions = motion?.productions || []
  const projectKey = useProjectStore((state) => state.currentProjectHandle || state.currentProject?.created || state.currentProject?.name || '')
  const [activeId, setActiveId] = useState(() => pickActiveProductionId(productions, lastActiveByProject.get(projectKey)))
  const [picking, setPicking] = useState(productions.length === 0)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [progress, setProgress] = useState(null)
  const [model, setModel] = useState({ label: '', model: '' })
  // "Check the finished cut": results live for this session only.
  // Keyed by production AND timeline: a rebuilt version starts unchecked.
  const [cutCheck, setCutCheck] = useState({ status: 'idle', productionId: null, timelineId: null, findings: [], progress: null, error: '' })
  const cutCheckAbort = useRef(null)
  // Session-only undo for a deleted production and for a revision.
  const [removedNotice, setRemovedNotice] = useState(null)
  const [revertEdit, setRevertEdit] = useState(null)

  // Re-read when Settings › Agents changes the model while this tab is open.
  useEffect(() => watchChatModel({
    target: window,
    eventName: CHAT_BACKEND_CHANGED_EVENT,
    load: async () => resolveChatTarget(await getChatBackendConfig()),
    onModel: setModel,
  }), [])

  useEffect(() => {
    if (!activeId && productions.length) setActiveId(productions[0].id)
  }, [activeId, productions])

  useEffect(() => {
    if (activeId) lastActiveByProject.set(projectKey, activeId)
  }, [activeId, projectKey])

  // Leaving the production (or Motion Studio) stops a running check.
  useEffect(() => () => { cutCheckAbort.current?.abort() }, [activeId])

  const production = productions.find((item) => item.id === activeId) || null
  const recipe = production ? findRecipe(production.recipeId, packRecipes) : null
  const mediaAssets = useMemo(() => (assets || []).filter((asset) => ['video', 'audio', 'image'].includes(asset?.type)), [assets])
  const selectedAssets = useMemo(() => {
    if (!production) return []
    const ids = new Set(production.elementIds)
    return mediaAssets.filter((asset) => ids.has(asset.id))
  }, [production, mediaAssets])
  const inventory = useMemo(() => buildInventory(selectedAssets, production?.roles || {}), [selectedAssets, production?.roles])
  const brief = useMemo(() => (recipe ? normalizeBrief({ ...recipe.defaults, ...(production?.answers || {}) }, recipe) : null), [recipe, production?.answers])
  // Saved by asset id; refs are rebuilt from the elements ticked right now.
  const plan = useMemo(() => (production?.plan ? assetIdsToRefs(production.plan, inventory) : null), [production?.plan, inventory])
  const editPlan = useMemo(() => (production?.edit ? normalizeEditPlan(assetIdsToRefs(production.edit, inventory), inventory, brief || {}) : null), [production?.edit, inventory, brief])
  const keep = (value) => refsToAssetIds(value, inventory)
  const built = useMemo(() => { try { return editPlan?.cuts?.length ? editPlanToSteps(editPlan, { footageSpine: recipe?.spine === 'footage' }) : null } catch { return null } }, [editPlan, recipe?.spine])
  const summary = built ? describeSteps(built) : null
  const findings = useMemo(() => (editPlan && recipe ? reviewEditPlan(editPlan, { brief, recipe }) : []), [editPlan, brief, recipe])

  const save = (changes) => {
    const next = productions.map((item) => (item.id === activeId ? { ...item, ...changes, updatedAt: nowIso() } : item))
    setMotionData?.({ version: 1, productions: next })
  }
  const assetsById = useMemo(() => new Map(mediaAssets.map((asset) => [asset.id, asset])), [mediaAssets])
  // Storyboard hand edits: one pure helper per change, then the same save
  // path as the AI plan. Any change has to be approved again.
  const editScenes = (fn) => {
    if (!plan) return
    try {
      save({ plan: keep(fn(plan)), planApproved: false })
      setError('')
    } catch (err) {
      setError(err?.message || String(err))
    }
  }
  // A missing shot: AI Sites in the browser when there is no ComfyUI and the
  // Companion is there, otherwise Generate (behind the ComfyUI guard).
  const makeInGenerate = (need) => {
    if (useComfySetupStore.getState().cloudOnly && window.electronAPI?.companionLink) {
      openAiSites({ prompt: need, kind: 'video' })
      return
    }
    if (!ensureComfyFor(tr('storyboard.generateFeature', undefined, 'AI generation'))) return
    window.dispatchEvent(new CustomEvent('comfystudio-open-generate-tab', { detail: { source: 'motion-studio', prompt: need } }))
  }
  const run = async (label, fn) => {
    setBusy(label); setError('')
    try { await fn() } catch (err) { setError(err?.message || String(err)) } finally { setBusy(''); setProgress(null) }
  }

  const createProduction = (recipeId) => {
    const r = findRecipe(recipeId, packRecipes)
    if (!r) return
    const id = newProductionId()
    const elementIds = mediaAssets.map((asset) => asset.id)
    const item = { id, recipeId, title: r.title, createdAt: nowIso(), updatedAt: nowIso(), stage: 'elements', elementIds, roles: {}, answers: {}, plan: null, planApproved: false, edit: null, applied: null }
    setMotionData?.({ version: 1, productions: [item, ...productions] })
    setActiveId(id); setPicking(false); setError('')
  }
  // A production holds a brief, plan and edit, and the timeline Undo does not
  // cover it: deleting shows an Undo here until the next delete.
  const removeProduction = (id) => {
    const { productions: next, removed } = removeFromList(productions, id)
    if (!removed) return
    setMotionData?.({ version: 1, productions: next })
    setRemovedNotice({ ...removed, wasActive: id === activeId })
    if (id === activeId) setActiveId(next[0]?.id || null)
  }
  const undoRemove = () => {
    if (!removedNotice) return
    const current = useProjectStore.getState().currentProject?.motion?.productions || []
    setMotionData?.({ version: 1, productions: restoreProduction(current, removedNotice) })
    if (removedNotice.wasActive) { setActiveId(removedNotice.item.id); setPicking(false) }
    setRemovedNotice(null)
  }

  const hasModel = Boolean(model?.model)
  const stageIndex = production ? STAGES.indexOf(production.stage) : 0
  const canReach = (stage) => {
    if (!production) return false
    if (stage === 'elements' || stage === 'brief') return true
    if (stage === 'plan') return inventory.some((item) => item.role === 'footage' || item.role === 'image')
    if (stage === 'edit') return Boolean(production.planApproved || production.edit)
    return Boolean(production.edit)
  }

  const doWritePlan = () => run('plan', async () => {
    const written = await writePlan({ recipe, brief, inventory })
    save({ plan: keep(written), planApproved: false, stage: 'plan' })
  })
  const doQuickAssemble = () => run('quick', async () => {
    save({ edit: keep(quickAssemble(inventory, brief, recipe)), editSource: 'quick', stage: 'edit', planApproved: true })
  })
  const doWriteEdit = () => run('edit', async () => {
    const edit = await writeEditPlan({ recipe, brief, inventory, plan })
    save({ edit: keep(edit), editSource: 'plan', stage: 'edit' })
  })
  const doApply = () => run('apply', async () => {
    const result = await applyMotionSteps(built, { onProgress: setProgress })
    save({ applied: { timelineId: result.timelineId, at: nowIso(), name: result.timelineName || built.timelineName }, stage: 'review' })
    if (result.skipped.length) setError(tr('applySkipped', { list: result.skipped.map((s) => (s.reason ? `${s.op} (${s.reason})` : s.op)).join(', ') }, 'Done. Some optional steps were skipped: {{list}}.'))
  })
  // Tighter / calmer keeps an approved storyboard: the AI rebuilds the edit
  // from that plan at the new pace. Only a quick assembly is re-assembled;
  // replacing a storyboard edit without AI needs the user's OK.
  const doRevise = (pace) => {
    const strategy = revisionStrategy(production, { hasModel })
    if (strategy === 'confirm' && !window.confirm(tr('reviseReplaces', undefined, 'No AI model is set, so this edit can only be rebuilt as a quick assembly. Your storyboard order, removed shots and overlays will not be used. Continue?'))) return
    const before = { productionId: production.id, edit: production.edit, editSource: production.editSource, answers: production.answers }
    return run(strategy === 'ai' ? 'edit' : 'quick', async () => {
      const answers = { ...(production.answers || {}), pace }
      const nextBrief = normalizeBrief({ ...recipe.defaults, ...answers }, recipe)
      if (strategy === 'ai') {
        const edit = await writeEditPlan({ recipe, brief: nextBrief, inventory, plan })
        save({ answers, edit: keep(edit), editSource: 'plan', stage: 'edit' })
      } else {
        save({ answers, edit: keep(quickAssemble(inventory, nextBrief, recipe)), editSource: 'quick', stage: 'edit' })
      }
      setRevertEdit(before)
    })
  }
  const undoRevise = () => {
    if (!revertEdit || revertEdit.productionId !== production?.id) return
    save({ edit: revertEdit.edit, editSource: revertEdit.editSource, answers: revertEdit.answers, stage: 'edit' })
    setRevertEdit(null)
  }

  const doCheckCut = async () => {
    if (!production?.applied) return
    cutCheckAbort.current?.abort()
    const controller = new AbortController()
    cutCheckAbort.current = controller
    const productionId = production.id
    const timelineId = production.applied.timelineId || null
    setCutCheck({ status: 'running', productionId, timelineId, findings: [], progress: null, error: '' })
    try {
      const musicAssetIds = inventory.filter((item) => item.role === 'music').map((item) => item.assetId)
      const result = await runRenderedReview({
        timelineId: production.applied.timelineId,
        musicAssetIds,
        signal: controller.signal,
        onProgress: (progress) => { if (!controller.signal.aborted) setCutCheck((state) => ({ ...state, progress })) },
      })
      if (!controller.signal.aborted) setCutCheck({ status: 'done', productionId, timelineId, findings: result.findings, progress: null, error: '' })
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) setCutCheck({ status: 'idle', productionId, timelineId, findings: [], progress: null, error: '' })
      else setCutCheck({ status: 'error', productionId, timelineId, findings: [], progress: null, error: err?.message || String(err) })
    } finally {
      if (cutCheckAbort.current === controller) cutCheckAbort.current = null
    }
  }
  const cancelCheckCut = () => cutCheckAbort.current?.abort()
  // Timestamps belong to the Motion timeline: open it first if another one is current.
  const goTo = async (seconds) => {
    const timelineId = production?.applied?.timelineId
    const project = useProjectStore.getState()
    if (timelineId && project.currentTimelineId !== timelineId) {
      if (!project.currentProject?.timelines?.some((timeline) => timeline.id === timelineId)) return
      if (!(await project.switchTimeline(timelineId))) return
    }
    useTimelineStore.getState().setPlayheadPosition?.(seconds, { snap: false })
  }
  const cutCheckHere = cutCheckFor(cutCheck, production)
  const reviseNote = revisionNoteKind(production ? revisionStrategy(production, { hasModel }) : 'quick')

  if (!hasProject) {
    return <div className="flex flex-1 items-center justify-center text-sm text-sf-text-muted">{tr('noProject', undefined, 'Open a project to use Motion Studio.')}</div>
  }

  return (
    <div className="flex min-h-0 flex-1 bg-sf-dark-950 text-sf-text-primary" data-testid="motion-studio">
      <aside className="flex w-64 shrink-0 flex-col border-r border-sf-dark-700 bg-sf-dark-900">
        <div className="flex items-center justify-between gap-2 border-b border-sf-dark-700 px-3 py-3">
          <div className="min-w-0">
            <h1 className="flex items-center gap-1.5 font-display text-sm font-semibold"><Clapperboard className="h-4 w-4 text-sf-accent" />{tr('title', undefined, 'Motion Studio')}</h1>
            <p className="mt-0.5 text-[11px] text-sf-text-muted">{tr('tagline', undefined, 'AI plans the edit; you approve it.')}</p>
          </div>
          <button type="button" className={quiet} onClick={() => setPicking(true)} data-testid="motion-new" title={tr('newProduction', undefined, 'New production')}><Plus className="h-3.5 w-3.5" /></button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto p-2">
          {productions.map((item) => (
            <li key={item.id}>
              <button type="button" onClick={() => { setActiveId(item.id); setPicking(false) }} data-testid="motion-production"
                className={`group flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left ${item.id === activeId && !picking ? 'bg-sf-dark-700' : 'hover:bg-sf-dark-800'}`}>
                <span className="min-w-0">
                  <span className="block truncate text-xs font-medium">{item.title}</span>
                  <span className="block truncate text-[10px] text-sf-text-muted">{findRecipe(item.recipeId, packRecipes) ? recipeText(findRecipe(item.recipeId, packRecipes), 'title') : tr('missingRecipeShort', undefined, 'Recipe not installed')} · {tr(`stages.${item.stage}`, undefined, item.stage)}</span>
                </span>
                <span role="button" tabIndex={0} aria-label={tr('delete', undefined, 'Delete')} onClick={(event) => { event.stopPropagation(); removeProduction(item.id) }}
                  onKeyDown={(event) => { if (event.key === 'Enter') { event.stopPropagation(); removeProduction(item.id) } }}
                  className="rounded-sm p-1 text-sf-text-muted opacity-0 hover:bg-sf-dark-600 hover:text-sf-text-primary group-hover:opacity-100"><Trash2 className="h-3 w-3" /></span>
              </button>
            </li>
          ))}
          {!productions.length && <li className="px-2 py-6 text-center text-[11px] text-sf-text-muted">{tr('empty', undefined, 'No productions yet.')}</li>}
        </ul>
        {removedNotice && (
          <div className="flex items-center justify-between gap-2 border-t border-sf-dark-700 px-3 py-2 text-[11px] text-sf-text-secondary" role="status" data-testid="motion-removed">
            <span className="min-w-0 truncate">{tr('removed', { title: removedNotice.item.title }, 'Deleted “{{title}}”.')}</span>
            <button type="button" className={quiet} onClick={undoRemove} data-testid="motion-undo-remove"><Undo2 className="h-3.5 w-3.5" />{tr('undo', undefined, 'Undo')}</button>
          </div>
        )}
        <div className="border-t border-sf-dark-700 px-3 py-2 text-[10px] text-sf-text-muted">
          {hasModel ? tr('model', { label: model.label, model: model.model }, 'AI: {{label}} · {{model}}') : tr('noModel', undefined, 'No AI model set. Quick assemble still works; for AI plans choose a model in Settings › Agents.')}
        </div>
      </aside>

      <main className="min-h-0 min-w-0 flex-1 overflow-y-auto">
        {!picking && production && !recipe && !packsLoaded ? (
          <div className="flex items-center justify-center gap-2 px-6 py-12 text-xs text-sf-text-muted" data-testid="motion-loading-recipe"><Loader2 className="h-3.5 w-3.5 animate-spin" />{tr('loadingRecipe', undefined, 'Loading recipes…')}</div>
        ) : !picking && production && !recipe ? (
          <section className="mx-auto max-w-2xl space-y-3 px-6 py-8" data-testid="motion-missing-recipe">
            <p className="flex items-start gap-2 rounded-md border border-sf-dark-600 bg-sf-dark-900 px-3 py-2 text-sm text-sf-text-secondary"><Info className="mt-0.5 h-4 w-4 shrink-0 text-sf-accent" />{tr('missingRecipe', undefined, 'This production uses a recipe from a pack that is not installed. Import the pack again to keep working on it, or start a new production.')}</p>
            <button type="button" className={quiet} onClick={() => setPicking(true)}><Plus className="h-3.5 w-3.5" />{tr('newProduction', undefined, 'New production')}</button>
          </section>
        ) : picking || !production ? (
          <section className="mx-auto max-w-4xl space-y-4 px-6 py-8" data-testid="motion-recipes">
            <div>
              <h2 className="font-display text-xl font-semibold">{tr('pickRecipe', undefined, 'What are you making?')}</h2>
              <p className="mt-1 max-w-2xl text-sm text-sf-text-secondary">{tr('pickRecipeHelp', undefined, 'Pick a recipe. Motion Studio uses the media already in this project, writes a scene plan for you to approve, and then builds the edit on a new timeline you can keep editing.')}</p>
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              {recipes.map((item) => (
                <button key={item.id} type="button" onClick={() => createProduction(item.id)} data-testid={`motion-recipe-${item.id}`}
                  className="rounded-lg border border-sf-dark-600 bg-sf-dark-800 p-4 text-left transition-colors hover:border-sf-accent/60 hover:bg-sf-dark-700">
                  <span className="flex items-center justify-between gap-2"><span className="text-sm font-semibold">{recipeText(item, 'title')}</span><span className="rounded-sm border border-sf-dark-600 px-1.5 py-0.5 font-mono text-[10px] text-sf-text-muted">{item.defaults.aspect}</span></span>
                  <span className="mt-1 block text-xs text-sf-text-secondary">{recipeText(item, 'blurb')}</span>
                  {item.pack && <span className="mt-2 block truncate text-[10px] text-sf-text-muted" data-testid="motion-recipe-pack">{tr('fromPack', { pack: item.pack }, 'From pack: {{pack}}')}</span>}
                </button>
              ))}
            </div>
            {!matureContent.enabled && (
              <p className="flex items-center gap-2 rounded-md border border-sf-dark-600 bg-sf-dark-900 px-3 py-2 text-xs text-sf-text-secondary" data-testid="motion-adult-locked">
                <Info className="h-3.5 w-3.5 text-sf-accent" />
                {tr('adultLocked', undefined, 'An 18+ Adult drama recipe is available when mature content is on (Settings › Content).')}
              </p>
            )}
            {!mediaAssets.length && <p className="flex items-center gap-2 rounded-md border border-sf-dark-600 bg-sf-dark-900 px-3 py-2 text-xs text-sf-text-secondary"><Info className="h-3.5 w-3.5 text-sf-accent" />{tr('noMedia', undefined, 'This project has no media yet. Import footage, images, voice or music first, or make some in Generate.')}</p>}
          </section>
        ) : (
          <div className="mx-auto max-w-5xl space-y-5 px-6 py-6">
            <header className="flex flex-wrap items-center gap-3">
              <input className="min-w-0 flex-1 bg-transparent font-display text-lg font-semibold outline-hidden" value={production.title} aria-label={tr('productionTitle', undefined, 'Production name')}
                onChange={(event) => save({ title: event.target.value })} data-testid="motion-title" />
              <span className="text-xs text-sf-text-muted">{recipeText(recipe, 'title')}</span>
            </header>

            <nav className="flex flex-wrap items-center gap-1" aria-label={tr('stagesLabel', undefined, 'Steps')}>
              {STAGES.map((stage, index) => (
                <button key={stage} type="button" disabled={!canReach(stage)} onClick={() => save({ stage })} data-testid={`motion-stage-${stage}`}
                  className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs ${production.stage === stage ? 'bg-sf-accent text-sf-dark-900' : index < stageIndex ? 'bg-sf-dark-700 text-sf-text-primary' : 'text-sf-text-secondary hover:bg-sf-dark-800'} disabled:opacity-40`}>
                  <span className="font-mono text-[10px]">{index + 1}</span>{tr(`stages.${stage}`, undefined, stage)}
                  {index < STAGES.length - 1 && <ChevronRight className="ml-1 h-3 w-3 opacity-50" />}
                </button>
              ))}
            </nav>

            {error && <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200" role="alert"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{error}</p>}

            {production.stage === 'elements' && (
              <section className="space-y-3" data-testid="motion-elements">
                <p className="text-sm text-sf-text-secondary">{tr('elementsHelp', undefined, 'Tick the media to use and say what each one is. Audio is guessed as music, voice or sound effect from its name.')}</p>
                <div className="overflow-hidden rounded-lg border border-sf-dark-700">
                  {mediaAssets.map((asset) => {
                    const checked = production.elementIds.includes(asset.id)
                    const role = production.roles[asset.id] || guessRole(asset)
                    const Icon = ROLE_ICON[role] || Film
                    return (
                      <label key={asset.id} className="flex items-center gap-3 border-b border-sf-dark-700 px-3 py-2 text-xs last:border-b-0 hover:bg-sf-dark-900">
                        <input type="checkbox" checked={checked} data-testid="motion-element" onChange={() => save({ elementIds: checked ? production.elementIds.filter((id) => id !== asset.id) : [...production.elementIds, asset.id] })} />
                        <Icon className="h-3.5 w-3.5 shrink-0 text-sf-text-muted" />
                        <span className="min-w-0 flex-1 truncate">{asset.name}</span>
                        <span className="w-14 text-right font-mono text-[10px] text-sf-text-muted">{asset.type === 'image' ? '—' : fmt(assetDuration(asset))}</span>
                        <select className={ROLE_SELECT_CLASS} value={role} aria-label={tr('role', undefined, 'Role')} onChange={(event) => save({ roles: { ...production.roles, [asset.id]: event.target.value } })}
                          disabled={!checked}>
                          {ROLES.filter((r) => (asset.type === 'audio' ? ['voice', 'music', 'sfx'] : asset.type === 'image' ? ['image'] : ['footage']).includes(r)).map((r) => <option key={r} value={r}>{tr(`roles.${r}`, undefined, r)}</option>)}
                        </select>
                      </label>
                    )
                  })}
                  {!mediaAssets.length && <p className="px-3 py-6 text-center text-xs text-sf-text-muted">{tr('noMedia', undefined, 'This project has no media yet.')}</p>}
                </div>
                <div className="flex justify-end"><button type="button" className={primary} onClick={() => save({ stage: 'brief' })} disabled={!production.elementIds.length} data-testid="motion-next">{tr('next', undefined, 'Next')}<ChevronRight className="h-3.5 w-3.5" /></button></div>
              </section>
            )}

            {production.stage === 'brief' && (
              <section className="space-y-3" data-testid="motion-brief">
                <div className="grid gap-3 sm:grid-cols-2">
                  {recipe.questions.map((q) => (
                    <label key={q.id} className={`block text-xs text-sf-text-secondary ${q.kind === 'text' ? 'sm:col-span-2' : ''}`}>{questionLabel(recipe, q)}{q.optional ? ` (${tr('optional', undefined, 'optional')})` : ''}
                      {q.kind === 'choice' ? (
                        <select className={`${field} mt-1`} value={production.answers[q.id] ?? recipe.defaults[q.id] ?? q.options[0]} onChange={(event) => save({ answers: { ...production.answers, [q.id]: event.target.value } })}>
                          {q.options.map((option) => <option key={option} value={option}>{tr(`options.${option}`, undefined, option)}</option>)}
                        </select>
                      ) : (
                        <input className={`${field} mt-1`} type={q.kind === 'number' ? 'number' : 'text'} min={q.min} max={q.max} placeholder={q.placeholder || ''} data-testid={`motion-q-${q.id}`}
                          value={production.answers[q.id] ?? (q.kind === 'number' ? recipe.defaults[q.id] || '' : '')} onChange={(event) => save({ answers: { ...production.answers, [q.id]: event.target.value } })} />
                      )}
                    </label>
                  ))}
                  <label className="block text-xs text-sf-text-secondary">{tr('paceLabel', undefined, 'Pace')}
                    <select className={`${field} mt-1`} value={production.answers.pace || recipe.defaults.pace} onChange={(event) => save({ answers: { ...production.answers, pace: event.target.value } })}>
                      {['calm', 'steady', 'energetic'].map((p) => <option key={p} value={p}>{tr(`pace.${p}`, undefined, p)}</option>)}
                    </select>
                  </label>
                </div>
                <div className="flex flex-wrap justify-end gap-2">
                  <button type="button" className={quiet} onClick={doQuickAssemble} disabled={Boolean(busy)} data-testid="motion-quick">{busy === 'quick' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}{tr('quickAssemble', undefined, 'Quick assemble (no AI)')}</button>
                  <button type="button" className={primary} onClick={doWritePlan} disabled={Boolean(busy) || !hasModel || !canReach('plan')} data-testid="motion-write-plan">{busy === 'plan' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}{tr('writePlan', undefined, 'Write the plan with AI')}</button>
                </div>
              </section>
            )}

            {production.stage === 'plan' && (
              <section className="space-y-3" data-testid="motion-plan">
                {!plan ? (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sf-dark-700 bg-sf-dark-900 p-4 text-xs text-sf-text-secondary">
                    {tr('planEmpty', undefined, 'No plan yet. The AI writes scenes from your brief and elements; you approve them before anything is built.')}
                    <button type="button" className={primary} onClick={doWritePlan} disabled={Boolean(busy) || !hasModel}>{busy === 'plan' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}{tr('writePlan', undefined, 'Write the plan with AI')}</button>
                  </div>
                ) : (
                  <>
                    <div><h3 className="text-sm font-semibold">{plan.title}</h3>{plan.logline && <p className="text-xs text-sf-text-secondary">{plan.logline}</p>}</div>
                    <p className="text-[11px] text-sf-text-muted">{tr('storyboard.help', undefined, 'Swap, reorder (drag or arrows) or remove shots, and set each scene\'s length and text. Changes here need approving again.')}</p>
                    <MotionStoryboard plan={plan} inventory={inventory} assetsById={assetsById} tr={tr} onEdit={editScenes} onMakeInGenerate={makeInGenerate} disabled={Boolean(busy)} />
                    <div className="flex flex-wrap justify-end gap-2">
                      <button type="button" className={quiet} onClick={doWritePlan} disabled={Boolean(busy) || !hasModel}>{tr('rewritePlan', undefined, 'Write again')}</button>
                      <button type="button" className={primary} onClick={() => save({ planApproved: true, stage: 'edit' })} disabled={Boolean(busy) || !plan.scenes.length} data-testid="motion-approve-plan"><Check className="h-3.5 w-3.5" />{tr('approvePlan', undefined, 'Approve plan')}</button>
                    </div>
                  </>
                )}
              </section>
            )}

            {production.stage === 'edit' && (
              <section className="space-y-3" data-testid="motion-edit">
                <div className="flex flex-wrap justify-end gap-2">
                  {revertEdit?.productionId === production.id && <button type="button" className={quiet} onClick={undoRevise} disabled={Boolean(busy)} data-testid="motion-undo-revise"><Undo2 className="h-3.5 w-3.5" />{tr('undoRevise', undefined, 'Back to the previous edit')}</button>}
                  <button type="button" className={quiet} onClick={doQuickAssemble} disabled={Boolean(busy)}>{busy === 'quick' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Wand2 className="h-3.5 w-3.5" />}{tr('quickAssemble', undefined, 'Quick assemble (no AI)')}</button>
                  <button type="button" className={quiet} onClick={doWriteEdit} disabled={Boolean(busy) || !hasModel || !plan} data-testid="motion-write-edit">{busy === 'edit' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}{tr('writeEdit', undefined, 'Build the edit with AI')}</button>
                </div>
                {summary ? (
                  <>
                    <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-testid="motion-summary">
                      {[[tr('sum.length', undefined, 'Length'), summary.length], [tr('sum.shots', undefined, 'Shots'), summary.shots], [tr('sum.titles', undefined, 'Titles'), summary.titles], [tr('sum.transitions', undefined, 'Transitions'), summary.transitions],
                        [tr('sum.voice', undefined, 'Voice clips'), summary.voice], [tr('sum.music', undefined, 'Music'), summary.music ? tr('yes', undefined, 'Yes') : tr('no', undefined, 'No')], [tr('sum.ducking', undefined, 'Music ducks under voice'), summary.ducking ? tr('yes', undefined, 'Yes') : tr('no', undefined, 'No')], [tr('sum.captions', undefined, 'Captions'), summary.captions ? tr('yes', undefined, 'Yes') : tr('no', undefined, 'No')]].map(([label, value]) => (
                        <div key={label} className="rounded-md border border-sf-dark-700 bg-sf-dark-900 px-3 py-2"><div className="font-display text-base font-semibold">{value}</div><div className="text-[10px] text-sf-text-muted">{label}</div></div>
                      ))}
                    </div>
                    <div className="max-h-72 overflow-auto rounded-lg border border-sf-dark-700">
                      <table className="w-full text-left text-[11px]">
                        <thead className="sticky top-0 bg-sf-dark-800 text-[10px] uppercase tracking-wider text-sf-text-muted"><tr><th className="px-3 py-1.5">#</th><th className="px-3 py-1.5">{tr('col.shot', undefined, 'Shot')}</th><th className="px-3 py-1.5">{tr('col.from', undefined, 'From')}</th><th className="px-3 py-1.5">{tr('col.length', undefined, 'Length')}</th><th className="px-3 py-1.5">{tr('col.transition', undefined, 'Into it')}</th></tr></thead>
                        <tbody>{editPlan.cuts.map((cut, index) => (
                          <tr key={index} className="border-t border-sf-dark-700"><td className="px-3 py-1.5 font-mono text-sf-text-muted">{index + 1}</td><td className="px-3 py-1.5">{inventory.find((item) => item.ref === cut.ref)?.name}</td><td className="px-3 py-1.5 font-mono">{cut.kind === 'video' ? `${cut.inSeconds.toFixed(1)} s` : '—'}</td><td className="px-3 py-1.5 font-mono">{cut.seconds.toFixed(1)} s</td><td className="px-3 py-1.5">{index === 0 ? '—' : cut.transition}</td></tr>
                        ))}</tbody>
                      </table>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-[11px] text-sf-text-muted">{tr('applyNote', undefined, 'Creates a new timeline in this project. Your current timeline is not changed.')}</p>
                      <button type="button" className={primary} onClick={doApply} disabled={Boolean(busy) || !built} data-testid="motion-apply">{busy === 'apply' ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Clapperboard className="h-3.5 w-3.5" />}{busy === 'apply' && progress ? (progress.label === 'captions' ? tr('applyingCaptions', undefined, 'Writing captions…') : tr('applying', { done: progress.index, total: progress.total }, 'Building… {{done}}/{{total}}')) : tr('apply', undefined, 'Create timeline')}</button>
                    </div>
                  </>
                ) : (
                  <p className="rounded-lg border border-sf-dark-700 bg-sf-dark-900 p-4 text-xs text-sf-text-secondary">{tr('editEmpty', undefined, 'No edit yet. Build it with AI from the approved plan, or quick assemble without AI.')}</p>
                )}
              </section>
            )}

            {production.stage === 'review' && (
              <section className="space-y-3" data-testid="motion-review">
                {production.applied && (
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-sf-accent/40 bg-sf-accent/10 px-4 py-3 text-xs">
                    <span className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4 text-sf-accent" />{tr('applied', { name: production.applied.name }, 'Built “{{name}}”. Keep editing it like any timeline; Undo works as usual.')}</span>
                    <button type="button" className={primary} onClick={() => onOpenEditor?.()} data-testid="motion-open-editor">{tr('openEditor', undefined, 'Open in the editor')}</button>
                  </div>
                )}
                <ul className="space-y-1.5" data-testid="motion-findings">
                  {findings.map((finding, index) => (
                    <li key={index} className="flex items-start gap-2 rounded-md border border-sf-dark-700 bg-sf-dark-900 px-3 py-2 text-xs text-sf-text-secondary">
                      {finding.level === 'info' ? <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sf-text-muted" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />}{finding.text}
                    </li>
                  ))}
                  {!findings.length && <li className="text-xs text-sf-text-muted">{tr('noFindings', undefined, 'No problems found.')}</li>}
                </ul>
                {production.applied && (
                  <div className="space-y-2 rounded-lg border border-sf-dark-700 bg-sf-dark-900 p-3" data-testid="motion-cut-check">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <h3 className="text-xs font-semibold">{tr('cutCheck.title', undefined, 'Check the finished cut')}</h3>
                        <p className="text-[11px] text-sf-text-muted">{tr('cutCheck.help', undefined, 'Listens for silent gaps and loudness, and looks for black frames on the new timeline. Runs on this computer.')}</p>
                      </div>
                      {cutCheckHere.status === 'running' ? (
                        <span className="flex items-center gap-2">
                          <span className="flex items-center gap-1.5 text-[11px] text-sf-text-secondary" aria-live="polite"><Loader2 className="h-3.5 w-3.5 animate-spin" />
                            {cutCheckHere.progress?.phase === 'frames' && cutCheckHere.progress.total
                              ? tr('cutCheck.frames', { done: cutCheckHere.progress.done, total: cutCheckHere.progress.total }, 'Looking at frames… {{done}}/{{total}}')
                              : tr('cutCheck.audio', undefined, 'Listening to the sound…')}
                          </span>
                          <button type="button" className={quiet} onClick={cancelCheckCut} data-testid="motion-cut-check-cancel"><X className="h-3.5 w-3.5" />{tr('cutCheck.cancel', undefined, 'Cancel')}</button>
                        </span>
                      ) : (
                        <button type="button" className={quiet} onClick={doCheckCut} disabled={Boolean(busy)} data-testid="motion-cut-check-run"><ScanSearch className="h-3.5 w-3.5" />{cutCheckHere.status === 'done' ? tr('cutCheck.again', undefined, 'Check again') : tr('cutCheck.run', undefined, 'Check the finished cut')}</button>
                      )}
                    </div>
                    {cutCheckHere.status === 'error' && <p className="flex items-start gap-2 text-xs text-amber-200" role="alert"><AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />{cutCheckHere.error}</p>}
                    {cutCheckHere.status === 'done' && (
                      <ul className="space-y-1.5" data-testid="motion-cut-findings">
                        {cutCheckHere.findings.map((finding, index) => (
                          <li key={index} className="flex items-start gap-2 rounded-md border border-sf-dark-700 bg-sf-dark-950 px-3 py-2 text-xs text-sf-text-secondary">
                            {finding.level === 'info' ? <Info className="mt-0.5 h-3.5 w-3.5 shrink-0 text-sf-text-muted" /> : <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-300" />}
                            <span className="min-w-0">
                              {finding.text}
                              {finding.spans?.length > 0 && (
                                <span className="mt-1 flex flex-wrap gap-1">
                                  {finding.spans.map((span) => (
                                    <button key={`${finding.id}-${span.start}`} type="button" onClick={() => goTo(span.start)} data-testid="motion-cut-timestamp"
                                      title={tr('cutCheck.goTo', undefined, 'Move the playhead here')}
                                      className="rounded-sm border border-sf-dark-600 px-1.5 py-0.5 font-mono text-[10px] text-sf-text-primary hover:border-sf-accent hover:text-sf-accent">
                                      {formatTimestamp(span.start)}–{formatTimestamp(span.end)}
                                    </button>
                                  ))}
                                </span>
                              )}
                            </span>
                          </li>
                        ))}
                        {!cutCheckHere.findings.some((finding) => finding.level !== 'info') && <li className="flex items-center gap-2 text-xs text-sf-text-muted"><CheckCircle2 className="h-3.5 w-3.5 text-sf-accent" />{tr('cutCheck.clean', undefined, 'No dead air, loudness or black-frame problems found.')}</li>}
                      </ul>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={quiet} onClick={() => doRevise('energetic')} disabled={Boolean(busy)} data-testid="motion-tighter">{tr('tighter', undefined, 'Make it tighter')}</button>
                  <button type="button" className={quiet} onClick={() => doRevise('calm')} disabled={Boolean(busy)} data-testid="motion-calmer">{tr('calmer', undefined, 'Make it calmer')}</button>
                  <span className="self-center text-[11px] text-sf-text-muted" data-testid="motion-revise-note">{reviseNote === 'quick'
                    ? tr('reviseNoteQuick', undefined, 'Revisions assemble the edit again at the new pace; press Create timeline again to make a new version.')
                    : reviseNote === 'replace'
                    ? tr('reviseNoteReplace', undefined, 'No AI model is set, so a revision replaces your storyboard edit with a quick assembly at the new pace. Choose a model in Settings › Agents to keep the storyboard.')
                    : tr('reviseNotePlan', undefined, 'Revisions rebuild the edit from your approved storyboard at the new pace; press Create timeline again to make a new version.')}</span>
                </div>
              </section>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
