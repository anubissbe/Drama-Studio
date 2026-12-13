import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import {
  buildMusicVideoVocalStemName,
  getMusicVideoVocalStemStatus,
  isMusicVideoShotVocalAligned,
  normalizeMusicVideoVocalStem,
  planMusicVideoVocalExtraction,
  resolveMusicVideoAudioSource,
  resolveMusicVideoShotTypeForAudioKind,
} from './musicVideoShotConfig.js'

const has = (...ids) => (id) => ids.includes(id)
const stem = { songAssetId: 'song-1', vocalStemAssetId: 'stem-1' }

test('normalizeMusicVideoVocalStem keeps only complete pairs', () => {
  assert.deepEqual(normalizeMusicVideoVocalStem(stem), stem)
  assert.deepEqual(normalizeMusicVideoVocalStem({ songAssetId: ' song-1 ', vocalStemAssetId: 'stem-1', extra: 1 }), stem)
  assert.equal(normalizeMusicVideoVocalStem({ songAssetId: 'song-1' }), null)
  assert.equal(normalizeMusicVideoVocalStem(null), null)
  assert.equal(normalizeMusicVideoVocalStem('song-1'), null)
})

test('buildMusicVideoVocalStemName names the stem after the song', () => {
  assert.equal(buildMusicVideoVocalStemName('Midnight Drive.mp3'), 'Midnight Drive (vocals)')
  assert.equal(buildMusicVideoVocalStemName('Midnight Drive'), 'Midnight Drive (vocals)')
  assert.equal(buildMusicVideoVocalStemName(''), 'Song (vocals)')
})

test('mixed track with a stem: performance shots load the stem, no in-graph separation', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'performance', vocalStem: stem, hasAsset: has('song-1', 'stem-1'),
  })
  assert.deepEqual(result, {
    audioAssetId: 'stem-1', useVocalsOnly: false, needsVocalAlignment: true, source: 'vocal_stem', warning: '',
  })
  const wide = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'performance_wide', vocalStem: stem, hasAsset: has('stem-1'),
  })
  assert.equal(wide.audioAssetId, 'stem-1')
  assert.equal(wide.useVocalsOnly, false)
})

test('mixed track b-roll keeps the full mix', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'b_roll', vocalStem: stem, hasAsset: has('stem-1'),
  })
  assert.equal(result.audioAssetId, 'song-1')
  assert.equal(result.useVocalsOnly, false)
  assert.equal(result.source, 'song')
})

test('mixed track without a stem falls back to the in-graph switch with a warning', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'performance', vocalStem: null, hasAsset: has('song-1'),
  })
  assert.equal(result.audioAssetId, 'song-1')
  assert.equal(result.useVocalsOnly, true)
  assert.equal(result.source, 'song_in_graph_vocals')
  assert.match(result.warning, /No separated vocals/)
})

test('mixed track with a deleted stem falls back with a missing-stem warning', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'performance', vocalStem: stem, hasAsset: has('song-1'),
  })
  assert.equal(result.audioAssetId, 'song-1')
  assert.equal(result.useVocalsOnly, true)
  assert.match(result.warning, /missing/)
})

test('a stem made for another song is ignored', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-2', shotType: 'performance', vocalStem: stem, hasAsset: has('song-2', 'stem-1'),
  })
  assert.equal(result.audioAssetId, 'song-2')
  assert.equal(result.useVocalsOnly, true)
})

test('vocal stem input passes straight through', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'vocal_stem', songAssetId: 'song-1', shotType: 'performance', vocalStem: null, hasAsset: has('song-1'),
  })
  assert.equal(result.audioAssetId, 'song-1')
  assert.equal(result.useVocalsOnly, false)
  assert.equal(result.needsVocalAlignment, true)
})

test('instrumental overrides vocal alignment and close performance shots', () => {
  const result = resolveMusicVideoAudioSource({
    audioKind: 'instrumental', songAssetId: 'song-1', shotType: 'performance', vocalStem: stem, hasAsset: has('stem-1'),
  })
  assert.equal(result.audioAssetId, 'song-1')
  assert.equal(result.useVocalsOnly, false)
  assert.equal(result.needsVocalAlignment, false)
  assert.equal(isMusicVideoShotVocalAligned('performance', 'instrumental'), false)
  assert.equal(isMusicVideoShotVocalAligned('performance', 'mixed_track'), true)
  assert.equal(isMusicVideoShotVocalAligned('b_roll', 'mixed_track'), false)
  assert.equal(resolveMusicVideoShotTypeForAudioKind('performance', 'instrumental'), 'performance_wide')
  assert.equal(resolveMusicVideoShotTypeForAudioKind('b_roll', 'instrumental'), 'b_roll')
  assert.equal(resolveMusicVideoShotTypeForAudioKind('performance', 'mixed_track'), 'performance')
})

test('vocal stem status covers every state', () => {
  const base = { audioKind: 'mixed_track', songAssetId: 'song-1', vocalStem: stem }
  assert.equal(getMusicVideoVocalStemStatus({ ...base, hasAsset: has('stem-1') }), 'ready')
  assert.equal(getMusicVideoVocalStemStatus({ ...base, hasAsset: has() }), 'missing')
  assert.equal(getMusicVideoVocalStemStatus({ ...base, vocalStem: null, hasAsset: has() }), 'none')
  assert.equal(getMusicVideoVocalStemStatus({ ...base, hasAsset: has(), extractionActive: true }), 'running')
  assert.equal(getMusicVideoVocalStemStatus({ ...base, audioKind: 'vocal_stem' }), 'not_needed')
  assert.equal(getMusicVideoVocalStemStatus({ ...base, songAssetId: '' }), 'not_needed')
})

test('extraction is planned once per song', () => {
  const base = { audioKind: 'mixed_track', songAssetId: 'song-1' }
  assert.deepEqual(
    planMusicVideoVocalExtraction({ ...base, vocalStem: null, hasAsset: has() }),
    { queue: true, status: 'none', reason: 'no-stem' }
  )
  assert.equal(planMusicVideoVocalExtraction({ ...base, vocalStem: stem, hasAsset: has('stem-1') }).queue, false)
  assert.equal(planMusicVideoVocalExtraction({ ...base, vocalStem: stem, hasAsset: has() }).reason, 'stem-missing')
  assert.equal(planMusicVideoVocalExtraction({ ...base, vocalStem: null, hasAsset: has(), extractionActive: true }).queue, false)
  assert.equal(planMusicVideoVocalExtraction({ ...base, vocalStem: null, hasAsset: has(), needsVocals: false }).queue, false)
  assert.equal(planMusicVideoVocalExtraction({ ...base, audioKind: 'instrumental' }).queue, false)
  assert.equal(planMusicVideoVocalExtraction({ ...base, audioKind: 'vocal_stem' }).queue, false)
})

test('redo re-queues even when the stem is ready, but not while one is running', () => {
  const base = { audioKind: 'mixed_track', songAssetId: 'song-1', vocalStem: stem, hasAsset: has('stem-1') }
  assert.deepEqual(planMusicVideoVocalExtraction({ ...base, force: true }), { queue: true, status: 'ready', reason: 'redo' })
  assert.equal(planMusicVideoVocalExtraction({ ...base, force: true, extractionActive: true }).queue, false)
})

// The ComfyUI side: the bundled graphs the decision above drives.
async function loadComfyModifiers() {
  const result = await build({
    entryPoints: [fileURLToPath(new URL('../services/comfyui.js', import.meta.url))],
    bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  })
  const mod = { exports: {} }
  const unrefInterval = (fn, ms) => { const timer = setInterval(fn, ms); timer.unref?.(); return timer }
  Function('require', 'module', 'exports', 'setInterval', result.outputFiles[0].text)(() => ({}), mod, mod.exports, unrefInterval)
  return mod.exports
}
const readWorkflow = (name) => JSON.parse(fs.readFileSync(new URL(`../../public/workflows/${name}`, import.meta.url), 'utf8'))

test('vocal extract graph gets the uploaded song and an audio output prefix', async () => {
  const { modifyVocalExtractWorkflow } = await loadComfyModifiers()
  const graph = modifyVocalExtractWorkflow(readWorkflow('vocal_extract_melband.json'), {
    inputAudio: 'audio_123.mp3', filenamePrefix: 'audio/drama_studio_job_1',
  })
  assert.equal(graph['10'].inputs.audio, 'audio_123.mp3')
  assert.equal(graph['40'].inputs.filename_prefix, 'audio/drama_studio_job_1')
})

test('shot graph keeps USE VOCALS ONLY off when it loads the stem, on for the fallback', async () => {
  const { modifyMusicVideoShotWorkflow } = await loadComfyModifiers()
  const workflow = readWorkflow('music_video_shot_ltx2_3_i2v_audio.json')
  const shot = { shotType: 'performance', audioStart: 4, length: 3, shotPrompt: 'Singer under neon' }
  const withStem = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'performance', vocalStem: stem, hasAsset: has('stem-1'),
  })
  const stemGraph = modifyMusicVideoShotWorkflow(workflow, { shot, inputAudio: 'stem.mp3', useVocalsOnly: withStem.useVocalsOnly })
  assert.equal(stemGraph['1616'].inputs.switch, false)
  assert.equal(stemGraph['1594'].inputs.audio, 'stem.mp3')
  const fallback = resolveMusicVideoAudioSource({
    audioKind: 'mixed_track', songAssetId: 'song-1', shotType: 'performance', vocalStem: null, hasAsset: has(),
  })
  const fallbackGraph = modifyMusicVideoShotWorkflow(workflow, { shot, inputAudio: 'song.mp3', useVocalsOnly: fallback.useVocalsOnly })
  assert.equal(fallbackGraph['1616'].inputs.switch, true)
})
