import test from 'node:test'
import assert from 'node:assert/strict'
import { requestAudioSyncOffsets } from './audioSync.js'

test('sync requests go through the narrow desktop bridge and surface its errors', async () => {
  const calls = []
  const bridge = { syncAudioBySound: async (request) => { calls.push(request); return { success: true, sync: { results: [{ success: true, offsetSeconds: 1.5, confidence: 0.9 }] } } } }
  const results = await requestAudioSyncOffsets({ reference: {}, others: [] }, bridge)
  assert.equal(results[0].offsetSeconds, 1.5)
  assert.equal(calls.length, 1)
  await assert.rejects(requestAudioSyncOffsets({}, {}), /desktop app/)
  await assert.rejects(requestAudioSyncOffsets({}, { syncAudioBySound: async () => ({ success: false, error: 'busy', code: 'AUDIO_ANALYSIS_BUSY' }) }),
    (error) => error.message === 'busy' && error.code === 'AUDIO_ANALYSIS_BUSY')
  await assert.rejects(requestAudioSyncOffsets({}, { syncAudioBySound: async () => ({ success: true }) }), /compare/)
})
