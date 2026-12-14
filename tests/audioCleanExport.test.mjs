import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import vm from 'node:vm'
import { setTimeout, clearTimeout } from 'node:timers'
import { createRequire } from 'node:module'
import { spawn, spawnSync } from 'node:child_process'
import { buildAudioEqFilters } from '../electron/audioEq.mjs'
import { buildAudioVolumeEnvelopeFilter } from '../electron/audioVolumeEnvelope.mjs'
import * as eligibility from '../electron/audioMixEligibility.mjs'
import { normalizeAudioEq } from '../src/utils/audioEq.mjs'
import { normalizeAudioVolumeEnvelope } from '../src/utils/audioVolumeEnvelope.mjs'
import { normalizeCleanVoice } from '../src/utils/cleanVoice.mjs'

// Export must read the cleaned copy: run the real export:mixAudio handler
// from electron/main.js (same harness as audioEqNative.test.mjs) on a clip
// whose original and cleaned files are different tones.
const require = createRequire(import.meta.url)
const { resolveCleanVoiceClipInput } = require('../electron/audioClean.cjs')
const ffmpegPath = require('ffmpeg-static')
const root = path.resolve(import.meta.dirname, '..')

function run(args) {
  const result = spawnSync(ffmpegPath, ['-v', 'error', ...args], { maxBuffer: 32 * 1024 * 1024, timeout: 30000 })
  assert.equal(result.status, 0, result.stderr?.toString() || String(result.error))
  return result.stdout
}

function loadNativeMixHandler() {
  const main = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8')
  const helpers = main.slice(main.indexOf('const formatFilterNumber ='), main.indexOf('// Ask the running export worker'))
  let handler = main.slice(main.indexOf("ipcMain.handle('export:mixAudio'"), main.indexOf('// Encode a mixed WAV'))
  handler = handler.replace("await import('./audioMixEligibility.mjs')", 'dependencies.eligibility')
    .replace("await import('./audioVolumeEnvelope.mjs')", 'dependencies.envelope')
    .replace("await import('./audioEq.mjs')", 'dependencies.eq')
  let callback
  vm.runInNewContext(helpers + handler, {
    ipcMain: { handle(name, fn) { assert.equal(name, 'export:mixAudio'); callback = fn } },
    dependencies: { eligibility, envelope: { buildAudioVolumeEnvelopeFilter }, eq: { buildAudioEqFilters } },
    getFfmpegUnavailableError: () => null, fs: fsp, fsSync: fs, path, spawn, ffmpegPath, setTimeout, clearTimeout,
    resolveMediaInputPath: value => value, probeAudioDurationSeconds: async () => null, resolveCleanVoiceClipInput,
  })
  return callback
}

const peakFrequencyIsHigh = (data) => {
  // Count zero crossings over the mixed mono float PCM: 1 kHz vs 250 Hz at 8 kHz.
  let crossings = 0
  for (let i = 4; i < data.length; i += 4) {
    if ((data.readFloatLE(i - 4) < 0) !== (data.readFloatLE(i) < 0)) crossings++
  }
  return crossings / (data.length / 4 / 8000) / 2
}

test('export mixes the cleaned copy while Clean voice is on, and the original when it is off', async () => {
  const temp = await fsp.mkdtemp(path.join(os.tmpdir(), 'drama-studio-clean-export-'))
  try {
    const key = 'f'.repeat(24)
    const cleanedRel = `cache/clean_voice/${key}.wav`
    await fsp.mkdir(path.join(temp, 'cache', 'clean_voice'), { recursive: true })
    run(['-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*1000*t):s=8000:d=4', '-c:a', 'pcm_f32le', path.join(temp, 'take.wav')])
    run(['-f', 'lavfi', '-i', 'aevalsrc=0.2*sin(2*PI*250*t):s=8000:d=4', '-c:a', 'pcm_f32le', path.join(temp, ...cleanedRel.split('/'))])
    const handler = loadNativeMixHandler()
    const mix = async (cleanVoice, name) => {
      const outputPath = path.join(temp, `${name}.wav`)
      const clip = { id: 'a', type: 'audio', trackId: 'a1', assetId: 'take', startTime: 0, duration: 4, trimStart: 0,
        ...(cleanVoice ? { cleanVoice } : {}) }
      const result = await handler({}, { projectPath: temp, outputPath, sampleRate: 8000, channels: 1, rangeStart: 0, rangeEnd: 2,
        clips: [clip], tracks: [{ id: 'a1', type: 'audio', volume: 100 }], assets: [{ id: 'take', path: 'take.wav' }] })
      assert.equal(result.success, true, result.error)
      assert.equal(result.clipCount, 1)
      return peakFrequencyIsHigh(run(['-i', outputPath, '-f', 'f32le', 'pipe:1']))
    }
    const on = normalizeCleanVoice({ enabled: true, preset: 'medium', path: cleanedRel, key })
    assert.ok(Math.abs(await mix(on, 'on') - 250) < 15, 'cleaned copy exported')
    assert.ok(Math.abs(await mix({ ...on, enabled: false }, 'off') - 1000) < 30, 'toggle off restores the original')
    assert.ok(Math.abs(await mix(null, 'none') - 1000) < 30)
    await fsp.rm(path.join(temp, ...cleanedRel.split('/')))
    assert.ok(Math.abs(await mix(on, 'missing') - 1000) < 30, 'a deleted cache falls back to the original instead of dropping the clip')
  } finally { await fsp.rm(temp, { recursive: true, force: true }) }
})

test('every mix payload carries the Clean voice descriptor to the main process', () => {
  const exporter = fs.readFileSync(path.join(root, 'src/services/exporter.js'), 'utf8')
  const snippet = exporter.slice(exporter.indexOf('const serializeAudioClipForMix ='), exporter.indexOf('const serializeAudioAssetsForMix ='))
  const serialize = vm.runInNewContext(snippet + '\nserializeAudioClipForMix', {
    normalizeAudioVolumeEnvelope, normalizeAudioEq, normalizeCleanVoice, normalizeAudioClipGainDb: value => value ?? 0,
  })
  const cleanVoice = { enabled: true, preset: 'light', path: `cache/clean_voice/${'a'.repeat(24)}.wav` }
  assert.deepEqual(serialize({ cleanVoice }).cleanVoice, normalizeCleanVoice(cleanVoice))
  assert.equal(serialize({}).cleanVoice, null)
  assert.match(fs.readFileSync(path.join(root, 'src/services/timelineAudioMix.js'), 'utf8'), /cleanVoice: normalizeCleanVoice\(clip.cleanVoice\)/)
  const main = fs.readFileSync(path.join(root, 'electron/main.js'), 'utf8')
  const captions = main.slice(main.indexOf("ipcMain.handle('captions:mixTimelineAudio'"), main.indexOf("ipcMain.handle('captions:mixTimelineAudio'") + 6000)
  assert.match(captions, /resolveCleanVoiceClipInput\(\{ clip, projectPath, path, existsSync: fsSync.existsSync \}\)/, 'captions hear the cleaned copy')
})
