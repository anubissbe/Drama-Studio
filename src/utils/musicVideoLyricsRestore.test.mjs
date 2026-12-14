// Music Video › Align My Lyrics: the plain lyrics a creator pasted must come
// back after saving and reopening the project, like the SRT and style.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { restoreMusicVideoLyrics } from './musicVideoLyricsRestore.mjs'
import { detectTimedLyricsFormat } from '../config/musicVideoShotConfig.js'

const SRT = '1\n00:00:01,000 --> 00:00:03,000\nFirst line\n\n2\n00:00:03,000 --> 00:00:05,000\nSecond line\n'
const PLAIN = 'First line\nSecond line\nThird line\nFourth line\nFifth line\nSixth line'

test('a saved SRT and pasted plain lyrics both come back', () => {
  const restored = restoreMusicVideoLyrics({
    yoloMusicLyrics: SRT,
    yoloMusicProvidedLyrics: PLAIN,
    yoloMusicAlignProvidedLyrics: true,
  }, detectTimedLyricsFormat)
  assert.deepEqual(restored, { lyrics: SRT, providedLyrics: PLAIN, alignProvidedLyrics: true })
})

test('the saved Align switch wins over the format guess', () => {
  const restored = restoreMusicVideoLyrics({
    yoloMusicLyrics: SRT,
    yoloMusicProvidedLyrics: '',
    yoloMusicAlignProvidedLyrics: false,
  }, detectTimedLyricsFormat)
  assert.equal(restored.alignProvidedLyrics, false)
  assert.equal(restored.lyrics, SRT)
})

test('older saves keep the one-time migration', () => {
  assert.deepEqual(
    restoreMusicVideoLyrics({ yoloMusicLyrics: PLAIN }, detectTimedLyricsFormat),
    { lyrics: '', providedLyrics: PLAIN, alignProvidedLyrics: false },
  )
  assert.deepEqual(
    restoreMusicVideoLyrics({ yoloMusicLyrics: SRT }, detectTimedLyricsFormat),
    { lyrics: SRT, providedLyrics: '', alignProvidedLyrics: true },
  )
  assert.deepEqual(
    restoreMusicVideoLyrics({ yoloMusicLyrics: PLAIN, yoloMusicLyricsSrt: SRT }, detectTimedLyricsFormat),
    { lyrics: SRT, providedLyrics: PLAIN, alignProvidedLyrics: false },
  )
  assert.deepEqual(
    restoreMusicVideoLyrics(null, detectTimedLyricsFormat),
    { lyrics: '', providedLyrics: '', alignProvidedLyrics: false },
  )
})

test('GenerateWorkspace restores the lyric fields through restoreMusicVideoLyrics', () => {
  const src = fs.readFileSync(new URL('../components/GenerateWorkspace.jsx', import.meta.url), 'utf8')
  assert.match(src, /restoreMusicVideoLyrics\(persistedState, detectTimedLyricsFormat\)/)
  assert.match(src, /useState\(\(\) => restoredMusicLyrics\.providedLyrics\)/)
  // Still saved, so the restore has something to read.
  assert.match(src, /\r?\n\s+yoloMusicProvidedLyrics,\r?\n\s+yoloMusicAlignProvidedLyrics,\r?\n/)
})
