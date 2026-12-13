import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'

import { modifyMusicVideoShotWorkflow, MUSIC_VIDEO_SHOT_NODE_SPECS } from './musicVideoShotWorkflow.mjs'
import { resolveWorkflowNode } from '../utils/comfyNodeResolver.mjs'

const BUNDLED = JSON.parse(readFileSync(
  new URL('../../public/workflows/music_video_shot_ltx2_3_i2v_audio.json', import.meta.url),
  'utf8',
))

// Simulate a ComfyUI re-export: every node gets a new id and links follow.
function renumber(workflow, offset = 90000) {
  const map = new Map(Object.keys(workflow).map((id, index) => [id, String(offset + index)]))
  const remapValue = (value) => {
    if (Array.isArray(value) && value.length === 2 && typeof value[0] === 'string' && map.has(value[0])) {
      return [map.get(value[0]), value[1]]
    }
    return value
  }
  const out = {}
  for (const [id, node] of Object.entries(workflow)) {
    const copy = JSON.parse(JSON.stringify(node))
    for (const key of Object.keys(copy.inputs || {})) copy.inputs[key] = remapValue(copy.inputs[key])
    out[map.get(id)] = copy
  }
  return { workflow: out, map }
}

const OPTIONS = {
  shot: { shotType: 'performance', shotPrompt: 'Singer under neon rain', audioStart: 12.5, length: 4, seed: 4242 },
  inputImage: 'ref_shot.png',
  inputAudio: 'vocals.wav',
  useVocalsOnly: true,
  width: 1280,
  height: 720,
  fps: 24,
  filenamePrefix: 'video/music_shot/test',
  negativePrompt: 'blurry',
}

function assertModified(result, idOf) {
  assert.equal(result[idOf('444')].inputs.image, 'ref_shot.png')
  assert.equal(result[idOf('1594')].inputs.audio, 'vocals.wav')
  assert.equal(result[idOf('1616')].inputs.switch, true)
  assert.match(result[idOf('1624')].inputs.value, /^Singer under neon rain/)
  assert.equal(result[idOf('5100')].inputs.value, 12.5)
  assert.equal(result[idOf('2012')].inputs.value, 4)
  assert.equal(result[idOf('1606')].inputs.value, 1280)
  assert.equal(result[idOf('1591')].inputs.value, 720)
  assert.equal(result[idOf('1586')].inputs.value, 24)
  assert.equal(result[idOf('1626')].inputs.text, 'blurry')
  assert.equal(result[idOf('2179')].inputs.noise_seed, 4242)
  assert.equal(result[idOf('2169')].inputs.noise_seed, (4242 + 1000003) >>> 0)
  assert.equal(result[idOf('5001')].inputs.filename_prefix, 'video/music_shot/test')
}

test('bundled workflow: modifier writes the known node ids', () => {
  const result = modifyMusicVideoShotWorkflow(BUNDLED, OPTIONS)
  assertModified(result, (id) => id)
  // The input workflow is not mutated.
  assert.notEqual(BUNDLED['444'].inputs.image, 'ref_shot.png')
})

test('every spec resolves to its bundled id', () => {
  for (const [key, spec] of Object.entries(MUSIC_VIDEO_SHOT_NODE_SPECS)) {
    assert.equal(resolveWorkflowNode(BUNDLED, spec)?.id, spec.id, key)
  }
})

test('renumbered workflow: modifier finds nodes by title and class_type', () => {
  const { workflow, map } = renumber(BUNDLED)
  assert.equal(workflow['444'], undefined)
  const result = modifyMusicVideoShotWorkflow(workflow, OPTIONS)
  assertModified(result, (id) => map.get(id))
})

test('ids reused by different nodes are not trusted', () => {
  // Swap ids so '444' now holds the LoadAudio node and '1594' the LoadImage node.
  const workflow = JSON.parse(JSON.stringify(BUNDLED))
  const image = workflow['444']
  workflow['444'] = workflow['1594']
  workflow['1594'] = image
  const result = modifyMusicVideoShotWorkflow(workflow, OPTIONS)
  assert.equal(result['1594'].inputs.image, 'ref_shot.png')
  assert.equal(result['444'].inputs.audio, 'vocals.wav')
})

test('same-class nodes with swapped ids are matched by title', () => {
  // FPS and LENGTH are both PrimitiveFloat: the known id alone cannot tell them apart.
  const workflow = JSON.parse(JSON.stringify(BUNDLED))
  const fps = workflow['1586']
  workflow['1586'] = workflow['2012']
  workflow['2012'] = fps
  const result = modifyMusicVideoShotWorkflow(workflow, OPTIONS)
  assert.equal(result['2012'].inputs.value, 24)
  assert.equal(result['1586'].inputs.value, 4)
})

test('a retitled node at its known id is still used', () => {
  const workflow = JSON.parse(JSON.stringify(BUNDLED))
  workflow['1586']._meta.title = 'Frame rate'
  const result = modifyMusicVideoShotWorkflow(workflow, OPTIONS)
  assert.equal(result['1586'].inputs.value, 24)
})

test('title match is case and whitespace insensitive', () => {
  const { workflow, map } = renumber(BUNDLED)
  workflow[map.get('1616')]._meta.title = '  use   vocals only '
  const result = modifyMusicVideoShotWorkflow(workflow, { ...OPTIONS, useVocalsOnly: false })
  assert.equal(result[map.get('1616')].inputs.switch, false)
})

test('a missing required node throws a clear error naming it', () => {
  const { workflow, map } = renumber(BUNDLED)
  delete workflow[map.get('1616')]
  assert.throws(
    () => modifyMusicVideoShotWorkflow(workflow, OPTIONS),
    (error) => /USE VOCALS ONLY/.test(error.message) && /ComfySwitchNode/.test(error.message),
  )
})

test('several missing nodes are reported together', () => {
  const { workflow, map } = renumber(BUNDLED)
  delete workflow[map.get('1616')]
  workflow[map.get('1624')]._meta.title = 'Something else'
  assert.throws(
    () => modifyMusicVideoShotWorkflow(workflow, OPTIONS),
    (error) => /USE VOCALS ONLY/.test(error.message) && /"PROMPT"/.test(error.message),
  )
})

test('optional nodes may be missing', () => {
  const workflow = JSON.parse(JSON.stringify(BUNDLED))
  delete workflow['2169']
  delete workflow['2116']
  const result = modifyMusicVideoShotWorkflow(workflow, OPTIONS)
  assert.equal(result['2179'].inputs.noise_seed, 4242)
  assert.equal(result['2169'], undefined)
})

test('duplicate titles are reported as ambiguous', () => {
  const { workflow, map } = renumber(BUNDLED)
  workflow['77777'] = JSON.parse(JSON.stringify(workflow[map.get('1624')]))
  assert.throws(() => modifyMusicVideoShotWorkflow(workflow, OPTIONS), /Found 2 nodes named "PROMPT"/)
})

test('unique-class fallback finds a retitled LoadImage', () => {
  const { workflow, map } = renumber(BUNDLED)
  workflow[map.get('444')]._meta.title = 'My still'
  const result = modifyMusicVideoShotWorkflow(workflow, OPTIONS)
  assert.equal(result[map.get('444')].inputs.image, 'ref_shot.png')
})

test('resolveWorkflowNode returns null for an optional missing node', () => {
  assert.equal(resolveWorkflowNode({}, { id: '1', classType: 'X', title: 'Y', required: false }), null)
  assert.throws(() => resolveWorkflowNode({}, { id: '1', classType: 'X', title: 'Y' }), /Missing node "Y" \(X\)/)
})
