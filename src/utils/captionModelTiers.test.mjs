import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import {
  CAPTION_MODEL_TIERS, DEFAULT_CAPTION_MODEL_ID, captionModelOptionLabel, normalizeCaptionModelId,
} from './captionModelTiers.mjs'

const read = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8')

test('the caption model marked Recommended is the one the picker starts on', () => {
  const recommended = CAPTION_MODEL_TIERS.filter((tier) => captionModelOptionLabel(tier).includes('Recommended'))
  assert.deepEqual(recommended.map((tier) => tier.id), [DEFAULT_CAPTION_MODEL_ID])
  assert.equal(normalizeCaptionModelId(null), DEFAULT_CAPTION_MODEL_ID)
  assert.equal(normalizeCaptionModelId('nonsense'), DEFAULT_CAPTION_MODEL_ID)
  assert.equal(normalizeCaptionModelId('large-v3-turbo'), 'large-v3-turbo')
  assert.equal(captionModelOptionLabel(CAPTION_MODEL_TIERS[2], { installed: true }), 'Best (1.6 GB) ✓ · Most accurate')
  // The main process falls back to the same model.
  assert.match(read('../../electron/captionWhisper.js'), new RegExp(`const DEFAULT_MODEL_ID = '${DEFAULT_CAPTION_MODEL_ID}'`))
})

test('the Captions dialog uses the shared tiers and keeps the model text readable', () => {
  const source = read('../components/CaptionWorkspace.jsx')
  assert.doesNotMatch(source, /' · Recommended'/, 'no hard-coded Recommended tag on a non-default tier')
  assert.match(source, /captionModelOptionLabel\(tier/)
  // The "Transcription model" text column needs a real minimum width so the
  // picker wraps below it instead of squeezing it to a ~50 px column.
  const column = source.match(/<div className="([^"]*)">\s*<div className="[^"]*">Transcription model<\/div>/)
  assert.ok(column, 'found the Transcription model column')
  assert.doesNotMatch(column[1], /\bmin-w-0\b/)
  assert.match(column[1], /min-w-\[\d+(\.\d+)?rem\]/)
})
