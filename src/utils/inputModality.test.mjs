import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { installInputModalityTracking } from './inputModality.mjs'

function fakeEnv() {
  const listeners = new Map()
  const win = {
    addEventListener: (type, fn, capture) => listeners.set(type, { fn, capture }),
    removeEventListener: (type, fn) => { if (listeners.get(type)?.fn === fn) listeners.delete(type) },
  }
  const doc = { documentElement: { dataset: {} } }
  return { win, doc, listeners }
}

test('Tab switches to keyboard modality (focus ring on), pointer switches it back', () => {
  const { win, doc, listeners } = fakeEnv()
  const stop = installInputModalityTracking({ win, doc })
  assert.equal(doc.documentElement.dataset.inputModality, 'pointer')
  assert.equal(listeners.get('keydown').capture, true)
  listeners.get('keydown').fn({ key: 'a' })
  assert.equal(doc.documentElement.dataset.inputModality, 'pointer')
  listeners.get('keydown').fn({ key: 'Tab' })
  assert.equal(doc.documentElement.dataset.inputModality, 'keyboard')
  listeners.get('pointerdown').fn({})
  assert.equal(doc.documentElement.dataset.inputModality, 'pointer')
  stop()
  assert.equal(listeners.size, 0)
})

test('no window/document (export worker in node, tests) is a no-op', () => {
  assert.equal(typeof installInputModalityTracking({ win: null, doc: null }), 'function')
})

test('modality tracking is installed in main.jsx before render, so the ComfyUI setup gate gets the focus ring', () => {
  const main = readFileSync(new URL('../main.jsx', import.meta.url), 'utf8')
  const install = main.indexOf('installInputModalityTracking()')
  assert.ok(install > 0, 'main.jsx installs the tracker')
  assert.ok(install < main.indexOf('.render('), 'before the first render (the gate wraps App)')
  const app = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(app, /dataset\.inputModality\s*=/, 'App no longer owns it (it is not mounted while the gate shows)')
})
