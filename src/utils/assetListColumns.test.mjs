import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import { ASSET_LIST_FULL_MIN_WIDTH, getAssetListLayout } from './assetListColumns.js'

const fixedWidth = (gridColumns) => [...gridColumns.matchAll(/_(\d+)px/g)].reduce((sum, m) => sum + Number(m[1]), 0)

test('at the default 280px Assets panel the Name column keeps room for names', () => {
  const layout = getAssetListLayout(280 - 12)
  assert.equal(layout.compact, true)
  const gaps = 4 * 2
  const nameWidth = 268 - fixedWidth(layout.gridColumns) - gaps
  assert.ok(nameWidth >= 140, `name column only ${nameWidth}px`)
  assert.equal(layout.optionalColumnClass, 'hidden')
})

test('wide panels show every column', () => {
  const layout = getAssetListLayout(ASSET_LIST_FULL_MIN_WIDTH + 100)
  assert.equal(layout.compact, false)
  assert.equal(fixedWidth(layout.gridColumns), 64 + 44 + 86 + 28)
  assert.equal(layout.optionalColumnClass, '')
})

test('the Assets panel list view uses the measured layout', () => {
  const source = readFileSync(new URL('../components/panels/AssetsPanel.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /const listDetailsGridColumns = 'grid-cols-\[minmax\(0,1fr\)_64px_44px_86px_28px\]'/)
  assert.match(source, /getAssetListLayout\(/)
})
