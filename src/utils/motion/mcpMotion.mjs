// Motion Studio tools for agents (docs/PLAN_MOTION_STUDIO.md, "Agents"):
//   motion_list_recipes  recipes the user may pick (read only, honours mature content)
//   motion_start         new production in project.motion (preview first)
//   motion_get_state     stage, brief, plan, approval, edit summary, review findings (read only)
//   motion_approve       approve the scene plan (preview first)
//   motion_apply_edit    build the edit on a NEW timeline (preview first)
//
// Pure: every store, setting and timeline action comes in through `deps`, so
// the rules here run under node --test. services/mcpMotion.js wires the real
// stores. Plans written by an agent go through the same normalizePlan /
// normalizeEditPlan checks as plans written in the app, and the timeline is
// built by the same applyMotionSteps (checkpoint, new timeline).

import {
  MATURE_RECIPE_IDS,
  RECIPE_BY_ID,
  ROLES,
  buildInventory,
  newProductionId,
  normalizeBrief,
  normalizeEditPlan,
  normalizeMotionData,
  normalizePlan,
  quickAssemble,
  recipesForContent,
  assetIdsToRefs,
  refsToAssetIds,
} from './contracts.mjs'
import { describeSteps, editPlanToSteps } from './editPlanToSteps.mjs'
import { reviewEditPlan } from './review.mjs'

export const MOTION_MCP_ACTIONS = Object.freeze([
  'motion_list_recipes',
  'motion_start',
  'motion_get_state',
  'motion_approve',
  'motion_apply_edit',
])

const MEDIA_TYPES = new Set(['video', 'audio', 'image'])
const MATURE_REFUSAL = 'This recipe is for mature content, which is turned off. The user can turn it on in Settings › Mature content; do not work around it.'

const text = (value, max = 200) => String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function summarizeRecipe(recipe) {
  return {
    id: recipe.id,
    title: recipe.title,
    blurb: recipe.blurb,
    roles: [...recipe.roles],
    defaults: { ...recipe.defaults },
    questions: recipe.questions.map((q) => ({
      id: q.id,
      label: q.label,
      kind: q.kind,
      ...(q.options ? { options: [...q.options] } : {}),
      ...(Number.isFinite(q.min) ? { min: q.min } : {}),
      ...(Number.isFinite(q.max) ? { max: q.max } : {}),
      ...(q.optional ? { optional: true } : {}),
    })),
    ...(recipe.mature ? { mature: true } : {}),
  }
}

/** Only the answers a recipe asks for (plus pace), as plain strings/numbers. */
function cleanAnswers(raw, recipe) {
  const answers = {}
  if (!isObject(raw)) return answers
  const allowed = new Set([...recipe.questions.map((q) => q.id), 'pace', 'tone', 'mood', 'audience'])
  for (const [key, value] of Object.entries(raw)) {
    if (!allowed.has(key)) continue
    if (typeof value === 'number' && Number.isFinite(value)) answers[key] = value
    else if (typeof value === 'string') answers[key] = text(value, 300)
  }
  return answers
}

/**
 * Refs (e1, e2…) an agent's plan or edit names that are not in the inventory.
 * The app's own checks drop such shots quietly; an agent gets told instead.
 */
export function unknownRefs(raw, inventory = []) {
  const known = new Set(inventory.map((item) => item.ref))
  const found = new Set()
  const walk = (node) => {
    if (Array.isArray(node)) { node.forEach(walk); return }
    if (!isObject(node)) return
    for (const key of ['ref', 'element']) {
      const value = node[key]
      if (typeof value === 'string' && value.trim() && !known.has(value.trim())) found.add(value.trim().slice(0, 40))
    }
    Object.values(node).forEach(walk)
  }
  walk(raw)
  return [...found]
}

const rejectUnknownRefs = (raw, inventory, what) => {
  const unknown = unknownRefs(raw, inventory)
  if (unknown.length) {
    throw new Error(`The ${what} names elements that are not in this production: ${unknown.join(', ')}. Use the refs from the elements list (${inventory.map((item) => item.ref).join(', ') || 'none'}).`)
  }
}

export function createMotionMcpHandlers(deps = {}) {
  const {
    getProject = () => null,
    getAssets = () => [],
    setMotionData = () => null,
    isMatureEnabled = async () => false,
    applySteps = async () => { throw new Error('Building a timeline is not available here.') },
    now = () => new Date().toISOString(),
    makeId = () => newProductionId(),
  } = deps

  const requireProject = () => {
    const project = getProject()
    if (!project) throw new Error('Open a project first: Motion Studio productions are saved with the project.')
    return project
  }
  const productions = () => normalizeMotionData(requireProject().motion).productions
  const mediaAssets = () => (getAssets() || []).filter((asset) => asset && asset.id && MEDIA_TYPES.has(String(asset.type)))

  const findProduction = (productionId) => {
    const id = text(productionId, 64)
    if (!id) throw new Error('Pass the productionId from motion_start or motion_get_state.')
    const list = productions()
    const production = list.find((item) => item.id === id)
    if (!production) throw new Error(`No Motion Studio production "${id}" in this project. Call motion_get_state without an id to list them.`)
    return { production, list }
  }

  const saveProduction = (list, id, changes) => {
    const next = list.map((item) => (item.id === id ? { ...item, ...changes, updatedAt: now() } : item))
    setMotionData({ version: 1, productions: next })
    return next.find((item) => item.id === id)
  }

  /** Everything derived from a saved production, the same way the workspace derives it. */
  const derive = (production) => {
    const recipe = RECIPE_BY_ID[production.recipeId]
    const ids = new Set(production.elementIds)
    const selected = mediaAssets().filter((asset) => ids.has(String(asset.id)))
    const inventory = buildInventory(selected, production.roles || {})
    const brief = normalizeBrief({ ...recipe.defaults, ...(production.answers || {}) }, recipe)
    const plan = production.plan ? assetIdsToRefs(production.plan, inventory) : null
    const edit = production.edit ? normalizeEditPlan(assetIdsToRefs(production.edit, inventory), inventory, brief) : null
    return { recipe, inventory, brief, plan, edit, missingElements: production.elementIds.filter((id) => !selected.some((asset) => String(asset.id) === id)) }
  }

  const refuseMature = async (recipeId) => {
    if (MATURE_RECIPE_IDS.includes(recipeId) && (await isMatureEnabled()) !== true) throw new Error(MATURE_REFUSAL)
  }

  const describeProduction = (production, derived) => ({
    productionId: production.id,
    title: production.title,
    recipeId: production.recipeId,
    stage: production.stage,
    updatedAt: production.updatedAt,
    applied: production.applied,
    planApproved: production.planApproved,
    hasPlan: Boolean(production.plan),
    hasEdit: Boolean(production.edit),
    elementCount: derived ? derived.inventory.length : production.elementIds.length,
  })

  async function listRecipes() {
    const mature = (await isMatureEnabled()) === true
    const recipes = recipesForContent({ mature }).map(summarizeRecipe)
    const project = getProject()
    return {
      action: 'motion_list_recipes',
      recipes,
      matureContent: mature,
      ...(!mature && MATURE_RECIPE_IDS.length ? { note: 'Mature recipes are hidden because mature content is off in Settings.' } : {}),
      productions: project ? normalizeMotionData(project.motion).productions.map((item) => describeProduction(item)) : [],
      next: 'Call motion_start with a recipeId, the brief answers and the asset ids to use (from get_assets).',
    }
  }

  async function start(payload = {}) {
    requireProject()
    const recipeId = text(payload.recipeId, 64)
    const recipe = RECIPE_BY_ID[recipeId]
    if (!recipe) throw new Error(`Unknown recipe "${recipeId}". Call motion_list_recipes for the ids.`)
    await refuseMature(recipeId)

    const media = mediaAssets()
    const byId = new Map(media.map((asset) => [String(asset.id), asset]))
    const refs = payload.elementRefs ?? payload.elementIds
    let elementIds
    if (refs === undefined || refs === null) {
      elementIds = media.map((asset) => String(asset.id))
    } else {
      if (!Array.isArray(refs)) throw new Error('elementRefs must be a list of asset ids from get_assets.')
      const wanted = [...new Set(refs.map((ref) => text(ref, 128)).filter(Boolean))]
      const unknown = wanted.filter((id) => !byId.has(id))
      if (unknown.length) throw new Error(`These elements are not video, image or audio assets in the project: ${unknown.join(', ')}. Use asset ids from get_assets.`)
      elementIds = wanted
    }
    if (!elementIds.length) throw new Error('A production needs at least one video, image or audio asset. Import media first.')
    if (elementIds.length > 400) throw new Error('A production can use at most 400 elements.')

    const roles = {}
    if (isObject(payload.roles)) {
      for (const [assetId, role] of Object.entries(payload.roles)) {
        if (!elementIds.includes(assetId)) throw new Error(`roles names "${assetId}", which is not one of the production's elements.`)
        if (!ROLES.includes(role)) throw new Error(`Role "${role}" is not one of ${ROLES.join(', ')}.`)
        roles[assetId] = role
      }
    }

    const answers = cleanAnswers(payload.brief ?? payload.answers, recipe)
    const brief = normalizeBrief({ ...recipe.defaults, ...answers }, recipe)
    const inventory = buildInventory(elementIds.map((id) => byId.get(id)), roles)
    if (!inventory.some((item) => item.role === 'footage' || item.role === 'image')) {
      throw new Error('Pick at least one video or image: a production needs something to show.')
    }

    let plan = null
    let planIssues = []
    if (payload.plan !== undefined && payload.plan !== null) {
      if (!isObject(payload.plan)) throw new Error('plan must be a JSON object with scenes.')
      rejectUnknownRefs(payload.plan, inventory, 'plan')
      const checked = normalizePlan(payload.plan, inventory)
      if (!checked.scenes.length) throw new Error(`The plan cannot be used: ${checked.issues.join(' ')}`)
      planIssues = checked.issues
      plan = checked
    }

    const stamp = now()
    const item = {
      id: '',
      recipeId,
      title: text(payload.title, 80) || recipe.title,
      createdAt: stamp,
      updatedAt: stamp,
      stage: plan ? 'plan' : 'brief',
      elementIds,
      roles,
      answers,
      plan: plan ? refsToAssetIds(plan, inventory) : null,
      planApproved: false,
      edit: null,
      applied: null,
    }
    const preview = {
      title: item.title,
      recipeId,
      stage: item.stage,
      brief,
      elements: inventory,
      ...(plan ? { plan, planIssues } : {}),
    }
    if (payload.previewOnly !== false) {
      return {
        previewOnly: true,
        action: 'motion_start',
        // No productionId yet: the id is made when the production is saved,
        // so an id shown here would point at nothing.
        message: 'Preview only: no production was saved, so there is no productionId yet. Call again with previewOnly false to save it in Motion Studio; that result carries the productionId.',
        production: preview,
        suggestedApplyCall: { tool: 'motion_start', arguments: { ...payload, previewOnly: false } },
      }
    }
    const id = makeId()
    item.id = id
    const list = productions()
    setMotionData({ version: 1, productions: [item, ...list] })
    return {
      success: true,
      action: 'motion_start',
      message: plan
        ? 'Production saved with the plan. Show the scenes to the user, then motion_approve once they agree.'
        : 'Production saved. The user can write the plan with AI in Motion Studio, or you can pass a plan to motion_start, or go straight to motion_apply_edit for a quick no-AI assembly.',
      production: { productionId: id, ...preview },
    }
  }

  async function getState(payload = {}) {
    if (!text(payload.productionId, 64)) {
      const list = productions()
      return { action: 'motion_get_state', productions: list.map((item) => describeProduction(item)), message: list.length ? 'Pass a productionId for the full state.' : 'No productions yet. Start one with motion_start.' }
    }
    const { production } = findProduction(payload.productionId)
    const derived = derive(production)
    let summary = null
    let applyBlocker = ''
    if (derived.edit?.cuts?.length) {
      try { summary = describeSteps(editPlanToSteps(derived.edit, { footageSpine: derived.recipe?.spine === 'footage' })) } catch (error) { applyBlocker = error?.message || String(error) }
    }
    return {
      action: 'motion_get_state',
      ...describeProduction(production, derived),
      brief: derived.brief,
      elements: derived.inventory,
      ...(derived.missingElements.length ? { missingElements: derived.missingElements } : {}),
      plan: derived.plan,
      approval: { plan: production.planApproved },
      edit: derived.edit ? { title: derived.edit.title, aspect: derived.edit.aspect, totalSeconds: derived.edit.totalSeconds, cuts: derived.edit.cuts.length, overlays: derived.edit.overlays.length, issues: derived.edit.issues } : null,
      summary,
      ...(applyBlocker ? { applyBlocker } : {}),
      reviewFindings: derived.edit ? reviewEditPlan(derived.edit, { brief: derived.brief, recipe: derived.recipe }) : [],
    }
  }

  async function approve(payload = {}) {
    const gate = text(payload.gate || 'plan', 16)
    if (gate !== 'plan') throw new Error(`Unknown gate "${gate}". Only the scene plan ("plan") is approved this way.`)
    const { production, list } = findProduction(payload.productionId)
    await refuseMature(production.recipeId)
    const derived = derive(production)
    if (!derived.plan?.scenes?.length) throw new Error('There is no plan to approve yet. Write it in Motion Studio or pass one to motion_start.')
    if (payload.previewOnly !== false) {
      return {
        previewOnly: true,
        action: 'motion_approve',
        productionId: production.id,
        alreadyApproved: production.planApproved,
        plan: derived.plan,
        message: 'Preview only: show the user these scenes and approve only after they agree.',
      }
    }
    const saved = saveProduction(list, production.id, { planApproved: true, stage: 'edit' })
    return { success: true, action: 'motion_approve', productionId: saved.id, stage: saved.stage, planApproved: true, message: 'Plan approved. Next: motion_apply_edit with previewOnly first.' }
  }

  async function applyEdit(payload = {}) {
    const { production, list } = findProduction(payload.productionId)
    await refuseMature(production.recipeId)
    const derived = derive(production)
    if (!derived.inventory.length) throw new Error('None of the production\'s elements are in the project any more. Start a new production.')

    let edit = derived.edit
    let rawEdit = null
    let source = 'saved'
    const hasNewEdit = payload.edit !== undefined && payload.edit !== null
    // A new edit (the agent's or the quick assembly) must not skip a scene
    // plan that is waiting for the user's approval.
    if ((hasNewEdit || !edit) && production.plan && !production.planApproved) {
      throw new Error('The plan is not approved yet. Show it to the user, then call motion_approve.')
    }
    if (hasNewEdit) {
      if (!isObject(payload.edit)) throw new Error('edit must be a JSON object with cuts.')
      rejectUnknownRefs(payload.edit, derived.inventory, 'edit')
      rawEdit = payload.edit
      source = 'agent'
    } else if (!edit) {
      rawEdit = quickAssemble(derived.inventory, derived.brief, derived.recipe)
      source = 'quick-assemble'
    }
    if (rawEdit) edit = normalizeEditPlan(rawEdit, derived.inventory, derived.brief)
    if (!edit.cuts.length) throw new Error(`The edit cannot be used: ${edit.issues.join(' ')}`)

    const built = editPlanToSteps(edit, { timelineName: payload.timelineName ? `Motion: ${text(payload.timelineName, 70)}` : undefined, footageSpine: derived.recipe?.spine === 'footage' })
    const summary = describeSteps(built)
    const findings = reviewEditPlan(edit, { brief: derived.brief, recipe: derived.recipe })
    if (payload.previewOnly !== false) {
      return {
        previewOnly: true,
        action: 'motion_apply_edit',
        productionId: production.id,
        source,
        timelineName: built.timelineName,
        summary,
        issues: edit.issues,
        reviewFindings: findings,
        message: 'Preview only: nothing changed. Applying makes a checkpoint and builds a NEW timeline; the current edit is not touched.',
      }
    }
    const result = await applySteps(built)
    const at = now()
    const changes = { applied: { timelineId: result?.timelineId || '', at, name: built.timelineName }, stage: 'review' }
    // Keep the checked edit, not the raw agent JSON, so only known fields are saved.
    if (rawEdit) Object.assign(changes, { edit: refsToAssetIds(edit, derived.inventory), planApproved: true })
    saveProduction(list, production.id, changes)
    return {
      success: true,
      action: 'motion_apply_edit',
      productionId: production.id,
      source,
      timelineId: result?.timelineId || null,
      timelineName: built.timelineName,
      checkpointId: result?.checkpointId || null,
      summary,
      skipped: result?.skipped || [],
      ...(result?.pending?.length ? { pending: result.pending } : {}),
      reviewFindings: findings,
      message: 'Built the edit on a new timeline. To roll back, restore_project_checkpoint with the checkpointId, or delete the new timeline.',
    }
  }

  return {
    motion_list_recipes: listRecipes,
    motion_start: start,
    motion_get_state: getState,
    motion_approve: approve,
    motion_apply_edit: applyEdit,
  }
}
