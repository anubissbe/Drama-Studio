const assert = require('node:assert/strict')
const test = require('node:test')

const loadFilter = () => import('../electron/captionMixFilter.mjs')

const audioTrack = (id, extra = {}) => ({ id, type: 'audio', ...extra })
const audioClip = (id, trackId, extra = {}) => ({
  id, type: 'audio', trackId, assetId: 'asset-voice', startTime: 0, duration: 2, ...extra,
})
const assets = [{ id: 'asset-voice', type: 'audio', hasAudio: true }]

async function decide(clip, { clips = [clip], tracks, withAssets = true } = {}) {
  const { createCaptionMixContext, getCaptionMixClipDecision } = await loadFilter()
  const context = createCaptionMixContext({ clips, tracks, assets: withAssets ? assets : null })
  return getCaptionMixClipDecision(clip, context)
}

test('a clip on an unmuted, visible audio track is heard', async () => {
  const clip = audioClip('c1', 'a1')
  assert.deepEqual(await decide(clip, { tracks: [audioTrack('a1')] }), { include: true, reason: 'audible' })
})

test('a muted track is skipped', async () => {
  const clip = audioClip('c1', 'a1')
  const result = await decide(clip, { tracks: [audioTrack('a1', { muted: true })] })
  assert.equal(result.include, false)
  assert.equal(result.reason, 'track-muted')
})

test('a disabled clip is skipped', async () => {
  const clip = audioClip('c1', 'a1', { enabled: false })
  const result = await decide(clip, { tracks: [audioTrack('a1')] })
  assert.equal(result.reason, 'clip-disabled')
})

test('a hidden track is skipped', async () => {
  const clip = audioClip('c1', 'a1')
  const result = await decide(clip, { tracks: [audioTrack('a1', { visible: false })] })
  assert.equal(result.reason, 'track-hidden')
})

test('a clip whose track id is missing is skipped', async () => {
  const clip = audioClip('c1', 'gone')
  const result = await decide(clip, { tracks: [audioTrack('a1')] })
  assert.equal(result.reason, 'no-matching-track')
  const noTrackId = audioClip('c2', undefined)
  assert.equal((await decide(noTrackId, { tracks: [audioTrack('a1')] })).reason, 'no-matching-track')
})

test('a project reloaded from JSON keeps string and missing flags straight', async () => {
  const { selectCaptionMixClips } = await loadFilter()
  const project = JSON.parse(JSON.stringify({
    tracks: [
      { id: 1, type: 'audio', muted: 'true' },
      { id: 2, type: 'audio', muted: 'false', visible: 'true' },
      { id: 3, type: 'audio' }, // muted / visible missing after the round trip
      { id: 4, type: 'audio', visible: 'false' },
      { id: 5, type: 'audio', muted: 1 },
    ],
    clips: [
      audioClip('muted-string', 1),
      audioClip('unmuted-string', '2'), // numeric track id saved as a string
      audioClip('flags-missing', 3, { enabled: undefined }),
      audioClip('hidden-string', 4),
      audioClip('muted-number', 5),
      audioClip('disabled-string', 3, { enabled: 'false' }),
    ],
  }))
  const heard = selectCaptionMixClips({ ...project, assets })
  assert.deepEqual(heard.map((clip) => clip.id), ['unmuted-string', 'flags-missing'])
})

test('audio linked to a disabled video clip is skipped, by id or by link group', async () => {
  const { selectCaptionMixClips } = await loadFilter()
  const tracks = [{ id: 'v1', type: 'video' }, audioTrack('a1')]
  const clips = [
    { id: 'video-off', type: 'video', trackId: 'v1', enabled: false, linkGroupId: 'link-1' },
    audioClip('audio-by-id', 'a1', { linkedVideoClipId: 'video-off' }),
    audioClip('audio-by-group', 'a1', { linkGroupId: 'link-1' }),
    { id: 'video-on', type: 'video', trackId: 'v1', linkGroupId: 'link-2' },
    audioClip('audio-live', 'a1', { linkGroupId: 'link-2', linkedVideoClipId: 'video-on' }),
  ]
  const heard = selectCaptionMixClips({ clips, tracks, assets })
  assert.deepEqual(heard.map((clip) => clip.id), ['audio-live'])
})

test('text, shape and video clips never join the captions mix', async () => {
  const { selectCaptionMixClips } = await loadFilter()
  const tracks = [{ id: 'v1', type: 'video' }, audioTrack('a1')]
  const clips = [
    { id: 'title', type: 'text', trackId: 'v1', startTime: 0, duration: 2 }, // addTextClip
    { id: 'title-on-audio', type: 'text', trackId: 'a1', startTime: 0, duration: 2 },
    { id: 'shape', type: 'shape', trackId: 'v1' },
    { id: 'picture', type: 'video', trackId: 'v1', assetId: 'asset-voice' },
    audioClip('voice', 'a1'),
  ]
  assert.deepEqual(selectCaptionMixClips({ clips, tracks, assets }).map((clip) => clip.id), ['voice'])
})

test('solo, clip audio-off, reverse and asset checks match playback', async () => {
  const { selectCaptionMixClips } = await loadFilter()
  const tracks = [audioTrack('a1', { solo: true }), audioTrack('a2'), audioTrack('a3', { solo: 'true', muted: true })]
  const clips = [
    audioClip('soloed', 'a1'),
    audioClip('not-soloed', 'a2'),
    audioClip('soloed-but-muted', 'a3'),
    audioClip('audio-off', 'a1', { audioEnabled: false }),
    audioClip('reversed', 'a1', { reverse: true }),
    audioClip('no-asset', 'a1', { assetId: 'missing' }),
    audioClip('silent-asset', 'a1', { assetId: 'asset-silent' }),
  ]
  const heard = selectCaptionMixClips({
    clips, tracks, assets: [...assets, { id: 'asset-silent', hasAudio: false }],
  })
  assert.deepEqual(heard.map((clip) => clip.id), ['soloed'])
})

// ---------------------------------------------------------------------------
// Silence guard
// ---------------------------------------------------------------------------

function makeWav(samples, { sampleRate = 16000, bits = 16, float = false } = {}) {
  const bytesPerSample = bits / 8
  const data = Buffer.alloc(samples.length * bytesPerSample)
  samples.forEach((value, index) => {
    const clamped = Math.max(-1, Math.min(1, value))
    const offset = index * bytesPerSample
    if (float) data.writeFloatLE(clamped, offset)
    else data.writeInt16LE(Math.round(clamped * 32767), offset)
  })
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + data.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16)
  header.writeUInt16LE(float ? 3 : 1, 20)
  header.writeUInt16LE(1, 22)
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * bytesPerSample, 28)
  header.writeUInt16LE(bytesPerSample, 32)
  header.writeUInt16LE(bits, 34)
  header.write('data', 36)
  header.writeUInt32LE(data.length, 40)
  return Buffer.concat([header, data])
}

const tone = (seconds, amplitude, sampleRate = 16000) => Array.from(
  { length: Math.round(seconds * sampleRate) },
  (_, index) => amplitude * Math.sin(2 * Math.PI * 440 * index / sampleRate),
)

test('a silent mix is too quiet for speech recognition', async () => {
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  const level = measureWavLevel(makeWav(new Array(16000 * 3).fill(0)))
  assert.equal(level.rmsDbfs, -Infinity)
  assert.equal(isMixTooQuietForSpeech(level), true)
})

test('a near-silent mix (dither-level noise) is too quiet', async () => {
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  const level = measureWavLevel(makeWav(tone(2, 0.001))) // about -63 dBFS
  assert.ok(level.loudestWindowRmsDbfs < -55)
  assert.equal(isMixTooQuietForSpeech(level), true)
})

test('a tone mix is loud enough and its RMS is measured correctly', async () => {
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  const level = measureWavLevel(makeWav(tone(2, 0.5)))
  // A sine at amplitude 0.5 has an RMS of 0.5 / sqrt(2), about -9 dBFS.
  assert.ok(Math.abs(level.rmsDbfs - (20 * Math.log10(0.5 / Math.SQRT2))) < 0.1)
  assert.equal(isMixTooQuietForSpeech(level), false)
})

test('one short line on a long, mostly silent timeline still counts as audible', async () => {
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  const samples = [...new Array(16000 * 600).fill(0), ...tone(1, 0.1)]
  const level = measureWavLevel(makeWav(samples))
  assert.ok(level.rmsDbfs < -45, 'whole-file RMS alone would have called this silent')
  assert.equal(isMixTooQuietForSpeech(level), false)
})

test('32-bit float WAVs are measured too', async () => {
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  assert.equal(isMixTooQuietForSpeech(measureWavLevel(makeWav(tone(1, 0.3), { bits: 32, float: true }))), false)
  assert.equal(isMixTooQuietForSpeech(measureWavLevel(makeWav(new Array(8000).fill(0), { bits: 32, float: true }))), true)
})

test('non-WAV input is rejected instead of being called silent', async () => {
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  assert.throws(() => measureWavLevel(Buffer.from('not a wav file at all')), /Not a WAV/)
  assert.equal(isMixTooQuietForSpeech(null), false)
})

test('WAVs written by the bundled FFmpeg (same settings as the captions mix) are measured', async (t) => {
  let ffmpegPath = null
  try { ffmpegPath = require('ffmpeg-static') } catch { /* not installed */ }
  if (!ffmpegPath || !require('node:fs').existsSync(ffmpegPath)) {
    t.skip('ffmpeg-static binary not available')
    return
  }
  const { execFileSync } = require('node:child_process')
  const { measureWavLevel, isMixTooQuietForSpeech } = await loadFilter()
  const render = (source) => execFileSync(ffmpegPath, [
    '-v', 'error', '-f', 'lavfi', '-i', source,
    '-ar', '16000', '-ac', '1', '-c:a', 'pcm_s16le', '-f', 'wav', 'pipe:1',
  ], { maxBuffer: 16 * 1024 * 1024, windowsHide: true })

  const silent = measureWavLevel(render('anullsrc=r=16000:cl=mono:d=2'))
  assert.equal(isMixTooQuietForSpeech(silent), true)

  const toneLevel = measureWavLevel(render('sine=frequency=440:sample_rate=16000:duration=2'))
  assert.ok(toneLevel.rmsDbfs > -25 && toneLevel.rmsDbfs < -5, `tone RMS ${toneLevel.rmsDbfs}`)
  assert.equal(isMixTooQuietForSpeech(toneLevel), false)

  const quiet = measureWavLevel(render('sine=frequency=440:sample_rate=16000:duration=2,volume=-60dB'))
  assert.equal(isMixTooQuietForSpeech(quiet), true)
})
