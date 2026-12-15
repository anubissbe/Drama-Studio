import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import {
  NSFW_KEYFRAME_MODES,
  NSFW_KEYFRAME_WORKFLOW_ID,
  NSFW_TEMPLATE_GRAPH_FILES,
  NSFW_VIDEO_TEMPLATES,
  isNsfwRiskControlError,
  nsfwFallbackWorkflowIds,
  NSFW_VIDEO_TEMPLATE_IDS,
  buildNsfwPrompt,
  getNsfwVideoTemplate,
  getNsfwVideoDurationPresets,
  localGraphForNsfwTemplate,
  NSFW_LOCAL_GRAPH_ID,
  isNsfwVideoWorkflowId,
} from './nsfwVideoTemplates.js'
import { LONG_SHOT_WORKFLOW_IDS, isLongShotWorkflowId } from '../utils/longShotPlan.mjs'
import { CAST_SLOT_PROFILE, getCastSlotProfile } from '../services/comfyCastBinder.js'

const workflowDir = join(dirname(fileURLToPath(import.meta.url)), '../../public/workflows')

test('templates are well formed and uniquely identified', () => {
  const seen = new Set()
  assert.ok(NSFW_VIDEO_TEMPLATES.length >= 6)
  for (const template of NSFW_VIDEO_TEMPLATES) {
    assert.match(template.id, /^nsfw-[a-z-]+$/)
    assert.equal(seen.has(template.id), false, `${template.id} is listed once`)
    seen.add(template.id)
    assert.equal(template.workflowId, template.id)
    assert.match(template.title, /\S/)
    assert.match(template.scene, /^SCENE — /)
    assert.ok(template.tags.includes('nsfw'))
    assert.equal(getNsfwVideoTemplate(template.id), template)
    assert.equal(isNsfwVideoWorkflowId(template.id), true)
  }
})

test('every template chains in Long Shot and takes the face as its start frame', () => {
  for (const template of NSFW_VIDEO_TEMPLATES) {
    assert.equal(isLongShotWorkflowId(template.id), true, `${template.id} is a Long Shot workflow`)
    assert.ok(LONG_SHOT_WORKFLOW_IDS.includes(template.id))
    assert.equal(getCastSlotProfile(template.id), CAST_SLOT_PROFILE.I2V_START)
  }
})

test('each engine graph is bundled, and the keyframe graph is the bundled Image Edit', () => {
  for (const file of Object.values(NSFW_TEMPLATE_GRAPH_FILES)) {
    assert.equal(existsSync(join(workflowDir, file)), true, `${file} exists`)
  }
  assert.equal(existsSync(join(workflowDir, `${NSFW_KEYFRAME_WORKFLOW_ID === 'image-edit' ? 'image_qwen_image_edit_2509' : ''}.json`)), true)
  assert.deepEqual(Object.values(NSFW_KEYFRAME_MODES), ['off', 'first', 'each-segment'])
})

test('the prompt a run sends is scaffolded exactly once', () => {
  const template = NSFW_VIDEO_TEMPLATES[0]
  assert.equal(buildNsfwPrompt(template.id, ''), template.scaffold)
  const once = buildNsfwPrompt(template.id, 'slower')
  assert.match(once, /Creator direction: slower$/)
  assert.equal(buildNsfwPrompt(template.id, once), once)
  assert.equal(buildNsfwPrompt('wan22-i2v', ' plain '), 'plain')
})


test('a risk-controlled segment falls back to another engine', () => {
  // Kling is the strictest; Vidu and Grok take the same still.
  const kling = nsfwFallbackWorkflowIds('kling')
  assert.equal(kling.length, 2)
  assert.deepEqual(kling, ['nsfw-pov-closeup', 'nsfw-cowgirl'])
  assert.deepEqual(nsfwFallbackWorkflowIds('vidu'), ['nsfw-cowgirl'])
  assert.deepEqual(nsfwFallbackWorkflowIds('grok'), ['nsfw-pov-closeup'])
  assert.deepEqual(nsfwFallbackWorkflowIds(''), [])
  // Every fallback id must be a real template, or the retry has no graph.
  for (const id of [...kling, ...nsfwFallbackWorkflowIds('vidu')]) {
    assert.ok(getNsfwVideoTemplate(id), `${id} is not a template`)
  }
})

test('only a content-policy failure triggers the fallback', () => {
  assert.equal(isNsfwRiskControlError(new Error('Task failed ... Failure to pass the risk control system')), true)
  assert.equal(isNsfwRiskControlError(new Error('risk_control')), true)
  assert.equal(isNsfwRiskControlError(new Error('Vidu task 1 failed: AuditSubmitIllegal (blocked: text 1, image 1)')), true)
  assert.equal(isNsfwRiskControlError(new Error('Generated video rejected by content moderation.')), true)
  assert.equal(isNsfwRiskControlError(new Error("rejected by the model's content policy.")), true)
  assert.equal(isNsfwRiskControlError(new Error('Comfy Cloud rejected that API key.')), false)
  assert.equal(isNsfwRiskControlError(null), false)
})

test('the Adult templates offer no clip shorter than 3 seconds', () => {
  for (const template of NSFW_VIDEO_TEMPLATES) {
    const presets = getNsfwVideoDurationPresets(template.id)
    assert.ok(Math.min(...presets) >= 3, `${template.id} offers ${presets.join('/')}`)
  }
  assert.equal(getNsfwVideoDurationPresets('wan22-i2v'), null, 'other workflows keep their own presets')
})

test('every Adult template has a fully local graph for the Local route', () => {
  for (const template of NSFW_VIDEO_TEMPLATES) {
    assert.equal(localGraphForNsfwTemplate(template.id), NSFW_LOCAL_GRAPH_ID)
  }
  // Wan 2.2 is a real bundled graph with a dependency pack, so the route can
  // offer model installs instead of a dead end.
  assert.equal(NSFW_LOCAL_GRAPH_ID, 'wan22-i2v')
  assert.equal(localGraphForNsfwTemplate('kling-o3-i2v'), '')
})
