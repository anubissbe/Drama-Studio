import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

const source = readFileSync(new URL('../components/Timeline.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

const sliceFunction = (name) => {
  const start = source.indexOf(`const ${name} = `)
  assert.ok(start > 0, `${name} not found`)
  return source.slice(start, source.indexOf('\n  }\n', start))
}

test('ripple trim handles let asset drops through to the clip and track', () => {
  const body = sliceFunction('renderRippleTrimHandles')
  assert.doesNotMatch(body, /onDragOver=/)
  assert.doesNotMatch(body, /onDrop=/)
})

test('no trim handle swallows dragover or drop', () => {
  const lines = source.split('\n')
  const starts = lines.map((line, index) => (line.includes('data-trim-handle="true"') ? index : -1)).filter(index => index >= 0)
  assert.ok(starts.length >= 5)
  for (const index of starts) {
    // The handle's own attributes end at the first line that closes the tag.
    let end = index
    while (end < lines.length - 1 && !/\/>|^\s*>\s*$/.test(lines[end])) end += 1
    const tag = lines.slice(index, end + 1).join('\n')
    assert.doesNotMatch(tag, /onDrop=|onDragOver=/, `trim handle at Timeline.jsx:${index + 1}`)
  }
})
