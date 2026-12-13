import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { URL, fileURLToPath } from 'node:url'
import { build } from 'esbuild'

import {
  BUNDLED_WORKFLOW_GOALS,
  GUIDED_ENTRY_GOALS,
  OTHER_WORKFLOW_GOAL,
  WORKFLOW_GOALS,
  WORKFLOW_GOAL_IDS,
  getGuidedEntryGoal,
  getWorkflowGoalSearchText,
  getWorkflowGoals,
  groupWorkflowsByGoal,
  isWorkflowGoalId,
  normalizeWorkflowGoals,
  validateWorkflowGoals,
  withWorkflowGoals,
} from './workflowGoals.mjs'

const require = createRequire(import.meta.url)

// The catalog uses extensionless Vite imports, so bundle it for node.
async function loadCatalog() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('./generateWorkflowCatalog.js', import.meta.url))],
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
  return mod.exports
}
const { GENERATE_WORKFLOW_CATALOG } = await loadCatalog()

test('the goal list is the agreed set, in order', () => {
  assert.deepEqual(WORKFLOW_GOAL_IDS, [
    'product-ad', 'talking-head', 'music-video-shot', 'character-portrait',
    'b-roll', 'voice-and-dialogue', 'sound-and-music', 'fix-and-upscale',
  ])
  for (const goal of WORKFLOW_GOALS) {
    assert.ok(goal.label && typeof goal.label === 'string', goal.id)
  }
})

test('every bundled workflow has at least one goal and a goals array', () => {
  assert.ok(GENERATE_WORKFLOW_CATALOG.length > 30)
  for (const workflow of GENERATE_WORKFLOW_CATALOG) {
    assert.ok(Array.isArray(workflow.goals), `${workflow.id} has no goals array`)
    assert.ok(workflow.goals.length >= 1, `${workflow.id} has no goal`)
    assert.deepEqual(validateWorkflowGoals(workflow.goals).unknown, [], workflow.id)
  }
})

test('the bundled mapping only names real catalog entries and known goals', () => {
  const catalogIds = new Set(GENERATE_WORKFLOW_CATALOG.map((workflow) => workflow.id))
  for (const [id, goals] of Object.entries(BUNDLED_WORKFLOW_GOALS)) {
    assert.ok(catalogIds.has(id), `mapping names unknown workflow ${id}`)
    assert.ok(validateWorkflowGoals(goals).ok, `${id} names an unknown goal`)
  }
  for (const [id, goalId] of Object.entries(GUIDED_ENTRY_GOALS)) {
    assert.ok(catalogIds.has(id), `guided entry ${id} is not in the catalog`)
    assert.ok(isWorkflowGoalId(goalId), `guided entry ${id} points at ${goalId}`)
  }
})

test('unknown goal ids are rejected', () => {
  assert.equal(isWorkflowGoalId('product-ad'), true)
  assert.equal(isWorkflowGoalId('cooking-show'), false)
  assert.equal(isWorkflowGoalId(undefined), false)
  assert.equal(isWorkflowGoalId('other'), false)

  const result = validateWorkflowGoals(['b-roll', 'cooking-show', 42, 'product-ad', 'b-roll'])
  assert.equal(result.ok, false)
  assert.deepEqual(result.unknown, ['cooking-show', 42])
  assert.deepEqual(result.goals, ['product-ad', 'b-roll'])

  assert.deepEqual(normalizeWorkflowGoals('product-ad'), [])
  assert.deepEqual(normalizeWorkflowGoals(null), [])
})

test('imported and custom workflows opt in with their own goals array', () => {
  assert.deepEqual(getWorkflowGoals({ id: 'tpl-foo', goals: ['sound-and-music', 'nope'] }), ['sound-and-music'])
  assert.deepEqual(getWorkflowGoals({ id: 'tpl-bar' }), [])
  // An explicit array overrides the bundled mapping, even when empty.
  assert.deepEqual(getWorkflowGoals({ id: 'ltx23-i2v', goals: [] }), [])
  assert.deepEqual(getWorkflowGoals({ id: 'ltx23-i2v' }), ['product-ad', 'music-video-shot', 'b-roll'])
  assert.deepEqual(withWorkflowGoals({ id: 'music-gen', title: 'Music' }).goals, ['sound-and-music'])
  assert.equal(getWorkflowGoals(null).length, 0)
})

test('search text carries goal labels', () => {
  const text = getWorkflowGoalSearchText({ id: 'sync-lipsync' }).toLowerCase()
  assert.match(text, /talking head/)
  assert.match(text, /voice and dialogue/)
  assert.equal(getWorkflowGoalSearchText({ id: 'tpl-x' }), '')
})

test('grouping returns a stable order and lists a workflow under each goal', () => {
  const a = { id: 'a', goals: ['b-roll', 'product-ad'] }
  const b = { id: 'b', goals: ['sound-and-music'] }
  const c = { id: 'c' }
  const d = { id: 'd', goals: ['product-ad'] }
  const groups = groupWorkflowsByGoal([a, b, c, d])
  assert.deepEqual(groups.map((group) => group.goal.id), ['product-ad', 'b-roll', 'sound-and-music', OTHER_WORKFLOW_GOAL.id])
  assert.deepEqual(groups[0].workflows.map((w) => w.id), ['a', 'd'])
  assert.deepEqual(groups[1].workflows.map((w) => w.id), ['a'])
  assert.deepEqual(groups[3].workflows.map((w) => w.id), ['c'])

  // Same goal order whatever the input order; members keep input order.
  const reversed = groupWorkflowsByGoal([d, c, b, a])
  assert.deepEqual(reversed.map((group) => group.goal.id), groups.map((group) => group.goal.id))
  assert.deepEqual(reversed[0].workflows.map((w) => w.id), ['d', 'a'])

  // Deterministic across runs on the real catalog.
  const first = groupWorkflowsByGoal(GENERATE_WORKFLOW_CATALOG)
  const second = groupWorkflowsByGoal(GENERATE_WORKFLOW_CATALOG)
  assert.deepEqual(
    first.map((group) => [group.goal.id, group.workflows.map((w) => w.id)]),
    second.map((group) => [group.goal.id, group.workflows.map((w) => w.id)]),
  )
  assert.deepEqual(first.map((group) => group.goal.id), WORKFLOW_GOAL_IDS)
  assert.deepEqual(groupWorkflowsByGoal(undefined), [])
})

test('guided entry points resolve to their goal group', () => {
  assert.equal(getGuidedEntryGoal('short-film-easy-mode').id, 'talking-head')
  assert.equal(getGuidedEntryGoal('business-ad-creator').id, 'product-ad')
  assert.equal(getGuidedEntryGoal('ugc-ad-creator').id, 'product-ad')
  assert.equal(getGuidedEntryGoal('music-video-template').id, 'music-video-shot')
  assert.equal(getGuidedEntryGoal('ltx23-i2v'), null)
})
