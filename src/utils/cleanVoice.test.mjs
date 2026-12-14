import test from 'node:test'
import assert from 'node:assert/strict'
import { pathToFileURL, URL } from 'node:url'
import {
  buildProjectFileUrl, findCleanVoiceStudioOutput, getActiveCleanVoicePath, getCleanVoiceTargets, getCleanVoiceUrl,
  normalizeCleanVoice,
} from './cleanVoice.mjs'

const PATH = `cache/clean_voice/${'c'.repeat(24)}.wav`

test('normalizeCleanVoice keeps only a safe project cache descriptor', () => {
  assert.deepEqual(normalizeCleanVoice({ enabled: true, preset: 'strong', path: PATH, key: 'k', extra: 1 }),
    { version: 1, enabled: true, mode: 'local', preset: 'strong', path: PATH, key: 'k' })
  assert.equal(normalizeCleanVoice({ enabled: true, path: PATH, preset: 'loud' }).preset, 'medium')
  assert.equal(normalizeCleanVoice({ enabled: 'yes', path: PATH }).enabled, false)
  assert.equal(normalizeCleanVoice({ enabled: true, mode: 'studio', preset: 'light', path: PATH }).preset, 'studio')
  for (const bad of [null, undefined, 'x', {}, { enabled: true, path: '../../x.wav' }, { enabled: true, path: 'C:/x.wav' }]) {
    assert.equal(normalizeCleanVoice(bad), null)
  }
})

test('only an enabled descriptor swaps the source', () => {
  assert.equal(getActiveCleanVoicePath({ cleanVoice: { enabled: true, path: PATH } }), PATH)
  assert.equal(getActiveCleanVoicePath({ cleanVoice: { enabled: false, path: PATH } }), null)
  assert.equal(getActiveCleanVoicePath({}), null)
  assert.equal(getCleanVoiceUrl({ cleanVoice: { enabled: true, path: PATH } }, ''), null, 'unsaved project')
})

test('project file URLs match Node pathToFileURL on Windows and POSIX paths', () => {
  const cases = [
    ['C:\\Users\\Bert C\\Drama Projects\\Film #1', true],
    ['D:/Work/100% take', true],
    ['/home/bert/My Projects/Shot (1)', false],
  ]
  for (const [projectPath, windows] of cases) {
    const expected = pathToFileURL(`${projectPath.replace(/[\\/]+$/, '')}${windows ? '\\' : '/'}${windows ? PATH.replace(/\//g, '\\') : PATH}`, { windows }).href
    const actual = buildProjectFileUrl(projectPath, PATH)
    assert.equal(decodeURIComponent(new URL(actual).pathname), decodeURIComponent(new URL(expected).pathname), projectPath)
    assert.equal(new URL(actual).protocol, 'file:')
  }
  assert.equal(buildProjectFileUrl('\\\\nas\\share\\proj', PATH), `file://nas/share/proj/${PATH}`)
  assert.equal(buildProjectFileUrl('relative/proj', PATH), null)
  assert.equal(buildProjectFileUrl(null, PATH), null)
})

test('targets: an audio clip itself, or the audio linked to a video clip', () => {
  const tracks = [{ id: 'v1', type: 'video' }, { id: 'a1', type: 'audio' }, { id: 'a2', type: 'audio' }]
  const video = { id: 'v', type: 'video', trackId: 'v1', assetId: 'asset', linkGroupId: 'link-1' }
  const linked = { id: 'a', type: 'audio', trackId: 'a1', assetId: 'asset', linkGroupId: 'link-1' }
  const otherTake = { id: 'b', type: 'audio', trackId: 'a2', assetId: 'asset', linkGroupId: 'link-2' }
  const legacy = { id: 'l', type: 'video', trackId: 'a2', assetId: 'asset' }
  const clips = [video, linked, otherTake, legacy]
  assert.deepEqual(getCleanVoiceTargets(linked, clips, tracks), [linked])
  assert.deepEqual(getCleanVoiceTargets(legacy, clips, tracks), [legacy], 'legacy video-backed audio on an audio track')
  assert.deepEqual(getCleanVoiceTargets(video, clips, tracks), [linked])
  const unlinkedVideo = { ...video, linkGroupId: undefined }
  assert.deepEqual(getCleanVoiceTargets(unlinkedVideo, [unlinkedVideo, linked, otherTake, legacy], tracks).map(c => c.id), ['a', 'b', 'l'])
  assert.deepEqual(getCleanVoiceTargets({ id: 'i', type: 'image', trackId: 'v1' }, clips, tracks), [])
  assert.deepEqual(getCleanVoiceTargets(null, clips, tracks), [])
})

test('studio output lookup finds our vocal stem in ComfyUI history', () => {
  const outputs = {
    9: { images: [{ filename: 'preview.png' }] },
    40: { audio: [{ filename: 'other_00001_.mp3', subfolder: 'audio', type: 'output' },
      { filename: 'clean_voice_abc_00001_.mp3', subfolder: 'audio', type: 'output' }] },
  }
  assert.deepEqual(findCleanVoiceStudioOutput(outputs, 'audio/clean_voice_abc'),
    { filename: 'clean_voice_abc_00001_.mp3', subfolder: 'audio', type: 'output' })
  assert.equal(findCleanVoiceStudioOutput(outputs, 'audio/clean_voice_zzz'), null)
  assert.equal(findCleanVoiceStudioOutput(null, 'x'), null)
})
