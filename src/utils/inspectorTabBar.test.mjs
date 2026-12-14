import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

// The inspector tab strip gave every tab the same width (flex-1) without
// clipping, so long labels such as "Transform" ran into "Color" at the
// default inspector width. Tabs size to their label and clip, never overlap.
test('inspector tabs size to their labels and clip instead of overlapping', () => {
  const source = readFileSync(new URL('../components/InspectorPanel.jsx', import.meta.url), 'utf8')
  const start = source.indexOf('const renderInspectorTabBar')
  assert.ok(start > 0)
  const tabBar = source.slice(start, source.indexOf('\n  )\n', start))
  assert.match(tabBar, /relative flex-auto min-w-0 overflow-hidden whitespace-nowrap/)
  assert.doesNotMatch(tabBar, /relative flex-1 min-w-0 px-0\.5/)
  assert.match(tabBar, /block truncate/)
})
