import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildSrtFromProvidedLyricsAndAsrTiming,
  describeLyricSnapChange,
  getPlainMusicLyricLines,
  LYRIC_SNAP_TOLERANCE_SEC,
  resolveLyricTimingAudioAsset,
  snapScriptStartsToLyricLines,
} from './musicLyricTiming.mjs'
import { parseTimedLyrics, VOCAL_EXTRACT_WORKFLOW_ID } from '../config/musicVideoShotConfig.js'

// Fake ASR words: each word sung for 0.4 s with a 0.1 s gap, phrases start at
// the given times.
function wordsFor(phrases) {
  const words = []
  for (const [start, text] of phrases) {
    let t = start
    for (const word of text.split(/\s+/)) {
      words.push({ text: word, start: t, end: t + 0.4 })
      t += 0.5
    }
  }
  return words
}

const near = (actual, expected, epsilon = 0.011) => {
  assert.ok(Math.abs(actual - expected) <= epsilon, `expected ${actual} to be within ${epsilon} of ${expected}`)
}

test('plain lyric lines drop timed formats and comment lines', () => {
  assert.deepEqual(getPlainMusicLyricLines('Hello there\n# note\n\nGeneral Kenobi'), ['Hello there', 'General Kenobi'])
  assert.deepEqual(getPlainMusicLyricLines('1\n00:00:01,000 --> 00:00:02,000\nHi'), [])
  assert.deepEqual(getPlainMusicLyricLines(''), [])
})

test('provided lyrics align to ASR word timings', () => {
  const lyrics = 'Walking down the empty road\nCounting stars above my head\nNever looking back again'
  const words = wordsFor([
    [5, 'walking down the empty road'],
    [9, 'counting stars above my head'],
    [14, 'never looking back again'],
  ])
  const result = buildSrtFromProvidedLyricsAndAsrTiming(lyrics, [], words)
  assert.equal(result.timingSource, 'asr-word-alignment')
  assert.equal(result.lyricLineCount, 3)
  assert.equal(result.cues.length, 3)
  near(result.cues[0].start, 5)
  near(result.cues[1].start, 9)
  near(result.cues[2].start, 14)
  near(result.cues[0].end, 7.4)
  assert.equal(result.firstStart, result.cues[0].start)
  assert.match(result.srt, /^1\n00:00:05,000 --> 00:00:07,400\nWalking down the empty road/)
  // The SRT text is the creator's lyrics, not the ASR text.
  assert.ok(result.srt.includes('Counting stars above my head'))
})

test('misheard and missing ASR words still anchor the line', () => {
  const lyrics = 'Burning brighter than the sun\nHolding on to everyone'
  const words = [
    // "burning" was missed entirely; "brighter" misheard as "brighta".
    { text: 'brighta', start: 3.0, end: 3.4 },
    { text: 'than', start: 3.5, end: 3.7 },
    { text: 'the', start: 3.8, end: 3.9 },
    { text: 'sun', start: 4.0, end: 4.6 },
    ...wordsFor([[8, 'holding on to everyone']]),
  ]
  const result = buildSrtFromProvidedLyricsAndAsrTiming(lyrics, [], words)
  assert.equal(result.cues.length, 2)
  // Missing prefix word pulls the start earlier than the first matched word.
  assert.ok(result.cues[0].start < 3.0, `start ${result.cues[0].start} should precede 3.0`)
  assert.ok(result.cues[0].start >= 2.0)
  near(result.cues[1].start, 8)
})

test('a line with no ASR match falls back to the word cursor', () => {
  const lyrics = 'First line here today\nZzz qqq xxx www\nLast line right now'
  const words = wordsFor([
    [1, 'first line here today'],
    [10, 'last line right now'],
  ])
  const result = buildSrtFromProvidedLyricsAndAsrTiming(lyrics, [], words)
  assert.equal(result.cues.length, 3)
  near(result.cues[0].start, 1)
  // Unmatched line: starts at the next unused ASR word with a 1.5 s cue.
  near(result.cues[1].start, 10)
  near(result.cues[1].end - result.cues[1].start, 1.5)
  near(result.cues[2].start, 10)
})

test('repeated choruses map to successive occurrences in order', () => {
  const chorus = 'We are the fire tonight'
  const lyrics = `Verse one begins slowly\n${chorus}\nVerse two comes along\n${chorus}`
  const words = wordsFor([
    [2, 'verse one begins slowly'],
    [10, 'we are the fire tonight'],
    [30, 'verse two comes along'],
    [40, 'we are the fire tonight'],
  ])
  const result = buildSrtFromProvidedLyricsAndAsrTiming(lyrics, [], words)
  assert.deepEqual(result.cues.map((cue) => Math.round(cue.start)), [2, 10, 30, 40])
})

test('without word timings, lyrics align to ASR cues', () => {
  const lyrics = 'Hello darkness my old friend\nI have come to talk again'
  const cues = [
    { start: 4, end: 7, text: 'hello darkness my old friend' },
    { start: 8, end: 11, text: 'i have come to talk again' },
  ]
  const result = buildSrtFromProvidedLyricsAndAsrTiming(lyrics, cues, [])
  assert.equal(result.timingSource, 'asr-cue-alignment')
  assert.equal(result.cueCount, 2)
  assert.deepEqual(result.cues.map((cue) => [cue.start, cue.end]), [[4, 7], [8, 11]])
})

test('no lyrics or no timing returns an empty SRT', () => {
  assert.equal(buildSrtFromProvidedLyricsAndAsrTiming('', [], []).srt, '')
  assert.equal(buildSrtFromProvidedLyricsAndAsrTiming('Some line', [], []).srt, '')
})

// ---------------------------------------------------------------------------

const song = { id: 'song', type: 'audio', name: 'Song.wav' }

test('timing audio: song when there is no stem', () => {
  assert.deepEqual(resolveLyricTimingAudioAsset({ songAsset: song, audioKind: 'mixed_track', assets: [song] }), { asset: song, source: 'song' })
  assert.equal(resolveLyricTimingAudioAsset({ songAsset: null }), null)
})

test('timing audio: a song marked as vocal stem is used directly', () => {
  const stem = { id: 'other', type: 'audio', settings: { generation: { version: 1, workflowId: VOCAL_EXTRACT_WORKFLOW_ID, inputAssetId: 'song' } } }
  const result = resolveLyricTimingAudioAsset({ songAsset: song, audioKind: 'vocal_stem', assets: [song, stem] })
  assert.equal(result.asset, song)
  assert.equal(result.source, 'song-is-vocal-stem')
})

test('timing audio: newest Vocal Extract output of this song wins', () => {
  const older = { id: 'stem-old', type: 'audio', createdAt: '2026-01-01T00:00:00Z', settings: { generation: { version: 1, workflowId: VOCAL_EXTRACT_WORKFLOW_ID, inputAssetId: 'song' } } }
  const newer = { id: 'stem-new', type: 'audio', createdAt: '2026-02-01T00:00:00Z', settings: { generation: { version: 1, workflowId: VOCAL_EXTRACT_WORKFLOW_ID, assetFieldIds: { audio: 'song' } } } }
  const otherSong = { id: 'stem-other', type: 'audio', createdAt: '2026-03-01T00:00:00Z', settings: { generation: { version: 1, workflowId: VOCAL_EXTRACT_WORKFLOW_ID, inputAssetId: 'different-song' } } }
  const notStem = { id: 'tts', type: 'audio', createdAt: '2026-04-01T00:00:00Z', settings: { generation: { version: 1, workflowId: 'qwen3-tts', inputAssetId: 'song' } } }
  const result = resolveLyricTimingAudioAsset({ songAsset: song, audioKind: 'mixed_track', assets: [song, older, newer, otherSong, notStem] })
  assert.equal(result.asset.id, 'stem-new')
  assert.equal(result.source, 'vocal-stem')
})

test('timing audio: an explicit stem link wins over provenance', () => {
  const linked = { id: 'linked', type: 'audio' }
  const provenance = { id: 'prov', type: 'audio', settings: { generation: { version: 1, workflowId: VOCAL_EXTRACT_WORKFLOW_ID, inputAssetId: 'song' } } }
  const songWithLink = { ...song, settings: { vocalStemAssetId: 'linked' } }
  assert.equal(resolveLyricTimingAudioAsset({ songAsset: songWithLink, assets: [songWithLink, linked, provenance] }).asset.id, 'linked')
  assert.equal(resolveLyricTimingAudioAsset({ songAsset: song, vocalStemAssetId: 'linked', assets: [song, linked, provenance] }).asset.id, 'linked')
  // A dangling link (stem deleted) falls through to provenance, then the song.
  assert.equal(resolveLyricTimingAudioAsset({ songAsset: song, vocalStemAssetId: 'gone', assets: [song, provenance] }).asset.id, 'prov')
  assert.equal(resolveLyricTimingAudioAsset({ songAsset: song, vocalStemAssetId: 'gone', assets: [song] }).asset.id, 'song')
  // Non-audio assets are never picked.
  const image = { id: 'img', type: 'image', settings: { vocalStemOf: 'song' } }
  assert.equal(resolveLyricTimingAudioAsset({ songAsset: song, assets: [song, image] }).source, 'song')
})

// ---------------------------------------------------------------------------

const SRT = `1
00:00:05,200 --> 00:00:08,000
First line of the verse

2
00:00:12,500 --> 00:00:15,000
Second line of the verse

3
00:01:03,250 --> 00:01:06,000
Into the chorus`

const timedLines = parseTimedLyrics(SRT).lines

test('snap moves Start at within tolerance and keeps everything else', () => {
  const script = [
    'Shot 1: Opening',
    'Start at: 0:00',
    'Shot type: b_roll',
    'Length: 5',
    '',
    'Shot 2: Verse close-up',
    'Start at: 0:05.6',
    'Lyric moment: "First line of the verse"',
    'Length: 4',
    '',
    'Shot 3: Second line',
    'Start at: 0:12',
    'Length: 3',
    '',
    'Shot 4: Far away',
    'Start at: 0:20',
    '',
    'Shot 5: Chorus',
    'start at:   1:03.9',
  ].join('\n')
  const result = snapScriptStartsToLyricLines(script, timedLines)
  assert.equal(result.startCount, 5)
  assert.deepEqual(result.changes.map((c) => [c.shotNumber, c.fromSec, c.toSec]), [
    [2, 5.6, 5.2],
    [3, 12, 12.5],
    [5, 63.9, 63.25],
  ])
  assert.equal(result.changes[0].shotLabel, 'Verse close-up')
  assert.equal(result.changes[0].lyric, 'First line of the verse')
  const outLines = result.script.split('\n')
  assert.equal(outLines[6], 'Start at: 0:05.2')
  assert.equal(outLines[11], 'Start at: 0:12.5')
  assert.equal(outLines[15], 'Start at: 0:20')
  assert.equal(outLines[18], 'start at:   1:03.25')
  // Only Start at lines changed.
  const before = script.split('\n')
  before.forEach((line, i) => {
    if (![6, 11, 18].includes(i)) assert.equal(outLines[i], line)
  })
  assert.equal(describeLyricSnapChange(result.changes[0]), 'Shot 2 (Verse close-up): 0:05.6 -> 0:05.2 to "First line of the verse"')
})

test('snap tolerance boundary is inclusive and configurable', () => {
  const lines = [{ startSec: 10, text: 'Line' }]
  const at = (value, options) => snapScriptStartsToLyricLines(`Shot 1\nStart at: ${value}`, lines, options)
  assert.equal(LYRIC_SNAP_TOLERANCE_SEC, 0.75)
  assert.equal(at('0:10.75').changes.length, 1)
  assert.equal(at('0:09.25').changes.length, 1)
  assert.equal(at('0:10.76').changes.length, 0)
  assert.equal(at('0:09.2').changes.length, 0)
  assert.equal(at('0:11.5', { toleranceSec: 2 }).changes.length, 1)
  // Already on the line: no change.
  assert.equal(at('0:10').changes.length, 0)
})

test('snap picks the nearest of several line starts', () => {
  const lines = [{ startSec: 10, text: 'A' }, { startSec: 10.6, text: 'B' }]
  const result = snapScriptStartsToLyricLines('Shot 1\nStart at: 0:10.4', lines)
  assert.equal(result.changes[0].toSec, 10.6)
  assert.equal(result.changes[0].lyric, 'B')
})

test('snap is a no-op without timed lines, Start at lines, or parseable times', () => {
  const script = 'Shot 1\nStart at: 0:05'
  assert.equal(snapScriptStartsToLyricLines(script, []).script, script)
  assert.equal(snapScriptStartsToLyricLines('Shot 1\nShot type: b_roll', timedLines).startCount, 0)
  const unparseable = snapScriptStartsToLyricLines('Shot 1\nStart at: whenever', timedLines)
  assert.equal(unparseable.changes.length, 0)
  assert.equal(unparseable.script, 'Shot 1\nStart at: whenever')
})

test('snap keeps CRLF line endings and numbers shots without headings', () => {
  const script = 'Start at: 0:05\r\nLength: 3\r\n\r\nStart at: 0:12.2\r\nLength: 2'
  const result = snapScriptStartsToLyricLines(script, timedLines)
  assert.deepEqual(result.changes.map((c) => c.shotNumber), [1, 2])
  assert.equal(result.script, 'Start at: 0:05.2\r\nLength: 3\r\n\r\nStart at: 0:12.5\r\nLength: 2')
})

test('snap never puts two shots on the same lyric line start', () => {
  const lines = [{ startSec: 10, text: 'Line' }]
  // Both are within tolerance of 0:10; the closer one (0:10.2) takes it.
  const result = snapScriptStartsToLyricLines('Shot 1\nStart at: 0:09.5\n\nShot 2\nStart at: 0:10.2', lines)
  assert.deepEqual(result.changes.map((c) => [c.shotNumber, c.toSec]), [[2, 10]])
  assert.deepEqual(result.conflicts.map((c) => c.shotNumber), [1])
  assert.equal(result.script, 'Shot 1\nStart at: 0:09.5\n\nShot 2\nStart at: 0:10')
  // A line start that a shot already sits on is never taken by another shot.
  const taken = snapScriptStartsToLyricLines('Shot 1\nStart at: 0:10\n\nShot 2\nStart at: 0:10.4', lines)
  assert.equal(taken.changes.length, 0)
  assert.deepEqual(taken.conflicts.map((c) => c.shotNumber), [2])
  assert.equal(taken.script, 'Shot 1\nStart at: 0:10\n\nShot 2\nStart at: 0:10.4')
})
