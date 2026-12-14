const test = require('node:test')
const assert = require('node:assert/strict')
const { detectWavSilences } = require('../electron/captionWhisper.js')

// The local caption engine measures pauses on the WAV whisper reads, so the
// renderer can keep captions off them (whisper never leaves word gaps).

test('detectWavSilences runs silencedetect on the transcription WAV and returns the spans', async () => {
  const calls = []
  const run = async (binary, args, options) => {
    calls.push({ binary, args })
    for (const line of [
      'Input #0, wav, from \'timeline.wav\':',
      '[silencedetect @ 000001] silence_start: 12.713',
      '[silencedetect @ 000001] silence_end: 16.558 | silence_duration: 3.845',
      'size=N/A time=00:00:29.40 bitrate=N/A speed= 900x',
    ]) options.onStderrLine(line)
    return { stdout: '', stderr: '' }
  }
  const silences = await detectWavSilences('ffmpeg.exe', 'C:/tmp/timeline.wav', { run })
  assert.deepEqual(silences, [{ start: 12.713, end: 16.558 }])
  assert.equal(calls[0].binary, 'ffmpeg.exe')
  assert.ok(calls[0].args.includes('C:/tmp/timeline.wav'))
  assert.ok(calls[0].args.some((arg) => /^silencedetect=noise=-40\.0dB:d=0\.450$/.test(arg)), calls[0].args.join(' '))
})

test('detectWavSilences is best effort: a failure means no silences, not a failed transcription', async () => {
  const run = async () => { throw new Error('ffmpeg exited with code 1') }
  assert.equal(await detectWavSilences('ffmpeg.exe', 'x.wav', { run }), null)
  assert.equal(await detectWavSilences(null, 'x.wav', { run }), null)
})
