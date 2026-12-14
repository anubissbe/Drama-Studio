import test from 'node:test'
import assert from 'node:assert/strict'
import { sequenceCardCounts } from './sequenceCardCounts.mjs'

const staleCopy = { id: 'tl-motion', clips: [], tracks: [{ id: 'v1' }, { id: 'a1' }] }

test('the active timeline card shows the live clip and track counts, not the stale project copy', () => {
  // A Motion build put 17 clips on 4 tracks; the project copy still says 0 and 2.
  const live = { clipCount: 17, trackCount: 4, inCompound: false }
  assert.deepEqual(sequenceCardCounts(staleCopy, { isCurrent: true, live }), { clipCount: 17, trackCount: 4 })
})

test('other timelines and an open compound clip use the saved copy', () => {
  const live = { clipCount: 17, trackCount: 4, inCompound: false }
  assert.deepEqual(sequenceCardCounts(staleCopy, { isCurrent: false, live }), { clipCount: 0, trackCount: 2 })
  assert.deepEqual(sequenceCardCounts(staleCopy, { isCurrent: true, live: { ...live, inCompound: true } }), { clipCount: 0, trackCount: 2 })
  assert.deepEqual(sequenceCardCounts({}, { isCurrent: true }), { clipCount: 0, trackCount: 0 })
})
