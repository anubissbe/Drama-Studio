// Motion Studio MCP tools: the server schemas, and the renderer rules in
// src/utils/motion/mcpMotion.mjs run against fake stores and a fake run().
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { pathToFileURL } = require('node:url')

const { createComfyStudioMcpServer } = require('../electron/mcpServer')

const loadMotion = () => import(pathToFileURL(path.join(__dirname, '../src/utils/motion/mcpMotion.mjs')).href)

const ASSETS = [
  { id: 'clip-a', name: 'Street.mp4', type: 'video', duration: 12 },
  { id: 'clip-b', name: 'Rain.mp4', type: 'video', duration: 8 },
  { id: 'still-c', name: 'Poster.png', type: 'image' },
  { id: 'song-d', name: 'Theme song.mp3', type: 'audio', duration: 40 },
  { id: 'text-e', name: 'Title', type: 'text' },
]

function fixture({ mature = false, motion = undefined, project = true } = {}) {
  const state = { project: project ? { name: 'Test', motion } : null, saves: 0 }
  const calls = []
  // Fake run(): records every timeline action, like motionApply's run().
  const run = async (action, payload) => {
    calls.push({ action, payload })
    if (action === 'create_project_checkpoint') return { checkpointId: 'cp-1' }
    if (action === 'create_timeline') return { timeline: { id: 'tl-new' } }
    if (action === 'add_track') return { track: { id: `track-${calls.length}` } }
    if (action === 'add_asset_to_timeline') return { clip: { id: `clip-${calls.length}` } }
    if (action === 'add_text_clip') return { clip: { id: `text-${calls.length}` } }
    return { success: true }
  }
  let n = 0
  const deps = {
    getProject: () => state.project,
    getAssets: () => ASSETS,
    setMotionData: (motion) => { state.saves += 1; state.project = { ...state.project, motion } },
    isMatureEnabled: async () => mature,
    applySteps: async (built) => {
      for (const step of built.steps) {
        if (step.op === 'checkpoint') await run('create_project_checkpoint', { previewOnly: false })
        else if (step.op === 'createTimeline') await run('create_timeline', { name: step.name, previewOnly: false })
        else if (step.op === 'placeClip') await run('add_asset_to_timeline', { assetId: step.assetId, previewOnly: false })
      }
      return { timelineId: 'tl-new', checkpointId: 'cp-1', skipped: [] }
    },
    now: () => '2026-12-13T10:00:00.000Z',
    makeId: () => `mp-test-${(n += 1).toString().padStart(4, '0')}`,
  }
  return { state, calls, deps }
}

async function handlersFor(options) {
  const { createMotionMcpHandlers } = await loadMotion()
  const fx = fixture(options)
  return { ...fx, h: createMotionMcpHandlers(fx.deps) }
}

test('the MCP server lists the five Motion Studio tools with preview-first write schemas', () => {
  const server = createComfyStudioMcpServer({})
  const byName = new Map(server.tools.map((tool) => [tool.name, tool]))
  for (const name of ['motion_list_recipes', 'motion_start', 'motion_get_state', 'motion_approve', 'motion_apply_edit']) {
    assert.ok(byName.has(name), `${name} is listed`)
  }
  assert.deepEqual(byName.get('motion_start').inputSchema.required, ['recipeId'])
  assert.ok(byName.get('motion_start').inputSchema.properties.elementRefs)
  assert.deepEqual(byName.get('motion_approve').inputSchema.properties.gate.enum, ['plan'])
  for (const name of ['motion_start', 'motion_approve', 'motion_apply_edit']) {
    assert.equal(byName.get(name).inputSchema.properties.previewOnly.type, 'boolean', `${name} has previewOnly`)
  }
  assert.equal(byName.get('motion_list_recipes').inputSchema.properties.previewOnly, undefined)
})

test('motion_apply_edit is sent to the renderer with previewOnly true by default', async () => {
  const sent = []
  const server = createComfyStudioMcpServer({ performAction: async (request) => { sent.push(request); return { previewOnly: true } } })
  server.updateSnapshot({ app: { name: 'Drama Studio' }, project: { id: 'p', name: 'P', path: 'C:/p' }, timelines: [], currentTimeline: null, assets: [] })
  const result = await server.callTool('motion_apply_edit', { productionId: 'mp-test-0001' })
  assert.equal(result.isError, undefined)
  assert.equal(sent[0].action, 'motion_apply_edit')
  assert.equal(sent[0].payload.previewOnly, true)
  const body = JSON.parse(result.content[0].text)
  assert.equal(body.suggestedApplyCall.arguments.previewOnly, false)
})

test('the workflow guide has a Motion Studio entry', async () => {
  const server = createComfyStudioMcpServer({})
  server.updateSnapshot({ app: { name: 'Drama Studio' }, project: { id: 'p', name: 'P', path: 'C:/p' }, timelines: [], currentTimeline: null, assets: [] })
  const body = JSON.parse((await server.callTool('get_mcp_recipes', {})).content[0].text)
  const entry = JSON.stringify(body).includes('motion_studio_production')
  assert.ok(entry)
})

test('motion_list_recipes hides mature recipes while mature content is off', async () => {
  const off = await handlersFor({ mature: false })
  const listOff = await off.h.motion_list_recipes()
  assert.ok(!listOff.recipes.some((recipe) => recipe.mature))
  assert.equal(listOff.matureContent, false)
  assert.ok(listOff.recipes.some((recipe) => recipe.id === 'talking-head'))

  const on = await handlersFor({ mature: true })
  const listOn = await on.h.motion_list_recipes()
  assert.ok(listOn.recipes.some((recipe) => recipe.id === 'adult-drama'))
})

test('motion_start refuses a mature recipe while mature content is off', async () => {
  const { h, state } = await handlersFor({ mature: false })
  await assert.rejects(h.motion_start({ recipeId: 'adult-drama', previewOnly: false }), /mature content/)
  assert.equal(state.saves, 0)
  const on = await handlersFor({ mature: true })
  const started = await on.h.motion_start({ recipeId: 'adult-drama', previewOnly: false })
  assert.equal(started.success, true)
})

test('motion_start rejects unknown or non-media element refs and unknown recipes', async () => {
  const { h, state } = await handlersFor()
  await assert.rejects(h.motion_start({ recipeId: 'documentary-montage', elementRefs: ['clip-a', 'nope'], previewOnly: false }), /nope/)
  await assert.rejects(h.motion_start({ recipeId: 'documentary-montage', elementRefs: ['text-e'], previewOnly: false }), /text-e/)
  await assert.rejects(h.motion_start({ recipeId: 'no-such-recipe' }), /Unknown recipe/)
  await assert.rejects(h.motion_start({ recipeId: 'documentary-montage', elementRefs: ['song-d'], previewOnly: false }), /video or image/)
  assert.equal(state.saves, 0)
})

test('motion_start previews without saving, then saves a production in project.motion', async () => {
  const { h, state } = await handlersFor()
  const preview = await h.motion_start({ recipeId: 'documentary-montage', brief: { topic: 'Rainy city', targetSeconds: 20, bogus: 'x' }, elementRefs: ['clip-a', 'clip-b', 'song-d'] })
  assert.equal(preview.previewOnly, true)
  assert.equal(state.saves, 0)
  assert.deepEqual(preview.production.elements.map((item) => item.ref), ['e1', 'e2', 'e3'])

  const saved = await h.motion_start({ recipeId: 'documentary-montage', brief: { topic: 'Rainy city', targetSeconds: 20, bogus: 'x' }, elementRefs: ['clip-a', 'clip-b', 'song-d'], previewOnly: false })
  assert.equal(saved.success, true)
  const stored = state.project.motion.productions[0]
  assert.equal(stored.id, saved.production.productionId)
  assert.deepEqual(stored.elementIds, ['clip-a', 'clip-b', 'song-d'])
  assert.equal(stored.answers.topic, 'Rainy city')
  assert.equal(stored.answers.bogus, undefined)
  assert.equal(stored.stage, 'brief')
})

test('an agent plan is checked: unknown refs are rejected, a good plan is saved by asset id', async () => {
  const { h, state } = await handlersFor()
  const bad = { scenes: [{ title: 'Open', shots: [{ ref: 'e9' }] }] }
  await assert.rejects(h.motion_start({ recipeId: 'documentary-montage', elementRefs: ['clip-a', 'clip-b'], plan: bad, previewOnly: false }), /e9/)
  assert.equal(state.saves, 0)

  const plan = { title: 'Rain', scenes: [{ title: 'Open', seconds: 6, shots: [{ ref: 'e2', note: 'wide' }] }] }
  const saved = await h.motion_start({ recipeId: 'documentary-montage', elementRefs: ['clip-a', 'clip-b'], plan, previewOnly: false })
  const stored = state.project.motion.productions[0]
  assert.equal(stored.stage, 'plan')
  assert.equal(stored.plan.scenes[0].shots[0].assetId, 'clip-b')

  const got = await h.motion_get_state({ productionId: saved.production.productionId })
  assert.equal(got.stage, 'plan')
  assert.equal(got.approval.plan, false)
  assert.equal(got.plan.scenes[0].shots[0].ref, 'e2')
  assert.deepEqual(got.reviewFindings, [])
})

test('an unapproved plan blocks apply until motion_approve, which previews first', async () => {
  const { h, state, calls } = await handlersFor()
  const plan = { scenes: [{ title: 'Open', shots: [{ ref: 'e1' }] }] }
  const { production } = await h.motion_start({ recipeId: 'documentary-montage', elementRefs: ['clip-a', 'clip-b'], plan, previewOnly: false })
  await assert.rejects(h.motion_apply_edit({ productionId: production.productionId, previewOnly: false }), /not approved/)
  await assert.rejects(h.motion_apply_edit({ productionId: production.productionId, edit: { cuts: [{ ref: 'e1', seconds: 2 }] } }), /not approved/, 'an agent edit does not skip the plan gate')
  await assert.rejects(h.motion_approve({ productionId: production.productionId, gate: 'edit' }), /Unknown gate/)

  const savesBefore = state.saves
  const preview = await h.motion_approve({ productionId: production.productionId })
  assert.equal(preview.previewOnly, true)
  assert.equal(state.saves, savesBefore)
  const approved = await h.motion_approve({ productionId: production.productionId, gate: 'plan', previewOnly: false })
  assert.equal(approved.planApproved, true)
  assert.equal(state.project.motion.productions[0].stage, 'edit')
  assert.equal(calls.length, 0)
})

test('motion_apply_edit preview describes the steps and does not create a timeline', async () => {
  const { h, state, calls } = await handlersFor()
  const { production } = await h.motion_start({ recipeId: 'documentary-montage', brief: { topic: 'Rain', targetSeconds: 15 }, elementRefs: ['clip-a', 'clip-b', 'song-d'], previewOnly: false })
  const savesBefore = state.saves
  const preview = await h.motion_apply_edit({ productionId: production.productionId })
  assert.equal(preview.previewOnly, true)
  assert.equal(preview.source, 'quick-assemble')
  assert.ok(preview.summary.shots > 0)
  assert.equal(preview.summary.music, true)
  assert.equal(calls.length, 0, 'no timeline action ran')
  assert.equal(state.saves, savesBefore)
  assert.equal(state.project.motion.productions[0].applied, null)
})

test('motion_apply_edit with previewOnly false checkpoints, builds a new timeline and records it', async () => {
  const { h, state, calls } = await handlersFor()
  const { production } = await h.motion_start({ recipeId: 'documentary-montage', brief: { topic: 'Rain', targetSeconds: 15 }, elementRefs: ['clip-a', 'clip-b', 'song-d'], previewOnly: false })
  const done = await h.motion_apply_edit({ productionId: production.productionId, previewOnly: false })
  assert.equal(done.success, true)
  assert.equal(calls[0].action, 'create_project_checkpoint')
  assert.equal(calls[1].action, 'create_timeline')
  assert.equal(done.timelineId, 'tl-new')
  assert.equal(done.checkpointId, 'cp-1')
  const stored = state.project.motion.productions[0]
  assert.equal(stored.stage, 'review')
  assert.equal(stored.applied.timelineId, 'tl-new')
  assert.ok(stored.edit, 'the quick assembly is kept with the production')

  const got = await h.motion_get_state({ productionId: production.productionId })
  assert.equal(got.stage, 'review')
  assert.ok(got.summary.shots > 0)
  assert.ok(Array.isArray(got.reviewFindings))
})

test('an agent edit with unknown refs is rejected; a valid one is previewed, then saved checked', async () => {
  const { h, state, calls } = await handlersFor()
  const { production } = await h.motion_start({ recipeId: 'music-video', elementRefs: ['clip-a', 'clip-b', 'song-d'], previewOnly: false })
  await assert.rejects(h.motion_apply_edit({ productionId: production.productionId, edit: { cuts: [{ ref: 'e7', seconds: 2 }] } }), /e7/)
  const edit = { title: 'Neon', cuts: [{ ref: 'e1', seconds: 2 }, { ref: 'e2', seconds: 3, transition: 'dissolve' }], music: { ref: 'e3', start: 0 } }
  const preview = await h.motion_apply_edit({ productionId: production.productionId, edit })
  assert.equal(preview.source, 'agent')
  assert.equal(preview.summary.shots, 2)
  assert.equal(preview.summary.transitions, 1)
  assert.equal(calls.length, 0)

  const done = await h.motion_apply_edit({ productionId: production.productionId, edit: { ...edit, junk: 'x'.repeat(50) }, previewOnly: false })
  assert.equal(done.success, true)
  const stored = state.project.motion.productions[0].edit
  assert.equal(stored.junk, undefined, 'only the checked edit is saved')
  assert.equal(stored.cuts[0].assetId, 'clip-a')
  const got = await h.motion_get_state({ productionId: production.productionId })
  assert.equal(got.summary.shots, 2)
})

test('motion_get_state lists productions without an id and refuses unknown ids', async () => {
  const { h } = await handlersFor()
  const empty = await h.motion_get_state({})
  assert.deepEqual(empty.productions, [])
  await assert.rejects(h.motion_get_state({ productionId: 'mp-nope-0000' }), /No Motion Studio production/)
  const none = await handlersFor({ project: false })
  await assert.rejects(none.h.motion_start({ recipeId: 'talking-head' }), /Open a project/)
  const list = await none.h.motion_list_recipes()
  assert.ok(list.recipes.length > 0)
})

test('mature productions are not approved or applied by agents while mature content is off', async () => {
  const on = await handlersFor({ mature: true })
  const { production } = await on.h.motion_start({ recipeId: 'adult-drama', elementRefs: ['clip-a'], previewOnly: false })
  const { createMotionMcpHandlers } = await loadMotion()
  const off = createMotionMcpHandlers({ ...on.deps, getProject: () => on.state.project, isMatureEnabled: async () => false })
  await assert.rejects(off.motion_apply_edit({ productionId: production.productionId }), /mature content/)
  await assert.rejects(off.motion_approve({ productionId: production.productionId }), /mature content/)
  const state = await off.motion_get_state({ productionId: production.productionId })
  assert.equal(state.recipeId, 'adult-drama')
})

test('motion_start preview shows no productionId; the saved production carries the one to use', async () => {
  const { h, state } = await handlersFor()
  const args = { recipeId: 'documentary-montage', brief: { topic: 'Rainy city' }, elementRefs: ['clip-a', 'song-d'] }
  const preview = await h.motion_start(args)
  assert.equal(preview.previewOnly, true)
  assert.equal(preview.production.productionId, undefined)
  assert.deepEqual(preview.suggestedApplyCall, { tool: 'motion_start', arguments: { ...args, previewOnly: false } })
  const saved = await h.motion_start(preview.suggestedApplyCall.arguments)
  assert.equal(saved.production.productionId, state.project.motion.productions[0].id)
  const got = await h.motion_get_state({ productionId: saved.production.productionId })
  assert.equal(got.productionId, saved.production.productionId)
})
