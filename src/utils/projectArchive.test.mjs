import assert from 'node:assert/strict'
import test from 'node:test'

import { archiveProgressPercent, archiveTargetFrom, formatArchiveSize, listMissingNames } from './projectArchive.mjs'

test('formatArchiveSize picks a readable unit', () => {
  assert.equal(formatArchiveSize(0), '0 B')
  assert.equal(formatArchiveSize(900), '900 B')
  assert.equal(formatArchiveSize(2048), '2 KB')
  assert.equal(formatArchiveSize(5.5 * 1024 * 1024), '5.5 MB')
  assert.equal(formatArchiveSize(3 * 1024 ** 3), '3 GB')
  assert.equal(formatArchiveSize(250 * 1024 ** 2), '250 MB')
  assert.equal(formatArchiveSize(-1), '—')
  assert.equal(formatArchiveSize('x'), '—')
})

test('archiveProgressPercent stays below 100 until done', () => {
  assert.equal(archiveProgressPercent(null), 0)
  assert.equal(archiveProgressPercent({ processedBytes: 50, totalBytes: 200 }), 25)
  assert.equal(archiveProgressPercent({ processedBytes: 200, totalBytes: 200 }), 99)
  assert.equal(archiveProgressPercent({ processedBytes: 500, totalBytes: 200 }), 99)
  assert.equal(archiveProgressPercent({ phase: 'done', processedBytes: 0, totalBytes: 0 }), 100)
})

test('listMissingNames shows a few and counts the rest', () => {
  const missing = Array.from({ length: 7 }, (_, index) => ({ name: `clip ${index}.mp4` }))
  assert.deepEqual(listMissingNames(missing, 12, 3), { shown: ['clip 0.mp4', 'clip 1.mp4', 'clip 2.mp4'], more: 9 })
  assert.deepEqual(listMissingNames([{ path: '/x/y.mov' }]), { shown: ['/x/y.mov'], more: 0 })
  assert.deepEqual(listMissingNames(undefined), { shown: [], more: 0 })
})

test('archiveTargetFrom needs a folder path', () => {
  assert.deepEqual(archiveTargetFrom({ name: 'Film', path: 'C:\\Projects\\Film' }), { name: 'Film', path: 'C:\\Projects\\Film' })
  assert.deepEqual(archiveTargetFrom({ name: '' }, '/home/me/Projects/Short'), { name: 'Short', path: '/home/me/Projects/Short' })
  assert.equal(archiveTargetFrom({ name: 'Web only' }), null)
  assert.equal(archiveTargetFrom(null, ''), null)
})
