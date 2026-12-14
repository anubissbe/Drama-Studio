import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { attachEscapeToClose } from './dialogEscape.mjs'

const keydown = (key, init = {}) => {
  const event = new Event('keydown', { cancelable: true, ...init })
  Object.defineProperty(event, 'key', { value: key })
  if (init.isComposing) Object.defineProperty(event, 'isComposing', { value: true })
  return event
}

test('Escape closes, other keys do not', () => {
  const target = new EventTarget()
  let closed = 0
  attachEscapeToClose(target, () => { closed += 1 })
  target.dispatchEvent(keydown('Enter'))
  target.dispatchEvent(keydown('a'))
  assert.equal(closed, 0)
  const event = keydown('Escape')
  target.dispatchEvent(event)
  assert.equal(closed, 1)
  assert.equal(event.defaultPrevented, true)
})

test('an Escape another handler consumed, or one ending an IME composition, is left alone', () => {
  const target = new EventTarget()
  let closed = 0
  target.addEventListener('keydown', (event) => event.preventDefault())
  attachEscapeToClose(target, () => { closed += 1 })
  target.dispatchEvent(keydown('Escape'))
  const plain = new EventTarget()
  attachEscapeToClose(plain, () => { closed += 1 })
  plain.dispatchEvent(keydown('Escape', { isComposing: true }))
  assert.equal(closed, 0)
})

test('the returned function removes the listener', () => {
  const target = new EventTarget()
  let closed = 0
  const detach = attachEscapeToClose(target, () => { closed += 1 })
  detach()
  target.dispatchEvent(keydown('Escape'))
  assert.equal(closed, 0)
  assert.equal(typeof attachEscapeToClose(null, () => {}), 'function')
})

test('the AI Sites dialog closes on Escape while it is open', () => {
  const source = fs.readFileSync(new URL('../components/browserJobs/AiSitesDialog.jsx', import.meta.url), 'utf8')
  assert.match(source, /import \{ attachEscapeToClose \} from '\.\.\/\.\.\/utils\/dialogEscape\.mjs'/)
  assert.match(source, /useEffect\(\(\) => \(open \? attachEscapeToClose\(window, close\) : undefined\), \[open, close\]\)/)
  // The hook must run before the early returns, or React sees a hook-order change.
  assert.ok(source.indexOf('attachEscapeToClose(window') < source.indexOf('if (!request) return null'))
})
