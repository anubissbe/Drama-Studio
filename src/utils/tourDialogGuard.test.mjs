import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { mutationsOpenDialog, nodeOpensDialog, watchForDialogs } from './tourDialogGuard.mjs'

// Minimal element fake: a class list, attributes, children, and a parent chain.
function el({ classes = [], attrs = {}, id = '', children = [] } = {}) {
  const node = { nodeType: 1, classes: new Set(classes), attrs, id, children, parent: null }
  children.forEach((child) => { child.parent = node })
  const matchesOne = (selector) => {
    selector = selector.trim()
    if (selector.startsWith('#')) return node.id === selector.slice(1)
    const attr = selector.match(/^\[([a-z-]+)="([^"]+)"\]$/)
    if (attr) return node.attrs[attr[1]] === attr[2]
    return selector.split('.').filter(Boolean).every((name) => node.classes.has(name))
  }
  node.matches = (selector) => selector.split(',').some(matchesOne)
  node.closest = (selector) => {
    for (let cur = node; cur; cur = cur.parent) if (cur.matches(selector)) return cur
    return null
  }
  node.querySelectorAll = (selector) => {
    const out = []
    const walk = (n) => n.children.forEach((c) => { if (c.matches(selector)) out.push(c); walk(c) })
    walk(node)
    return out
  }
  return node
}

const newProjectDialog = () => el({ classes: ['fixed', 'inset-0', 'bg-black/60'], children: [el({ classes: ['bg-sf-dark-900'] })] })
const tourPopover = () => el({ classes: ['driver-popover'], attrs: { role: 'dialog' }, id: 'driver-popover-content' })

test('the New Project modal (fixed inset-0) and role=dialog nodes count as dialogs', () => {
  assert.equal(nodeOpensDialog(newProjectDialog()), true)
  assert.equal(nodeOpensDialog(el({ attrs: { role: 'dialog' } })), true)
  assert.equal(nodeOpensDialog(el({ attrs: { 'aria-modal': 'true' } })), true)
  assert.equal(nodeOpensDialog(el({ children: [newProjectDialog()] })), true, 'a wrapper that contains the modal')
})

test("the tour's own popover, plain nodes and text nodes do not end the tour", () => {
  assert.equal(nodeOpensDialog(tourPopover()), false)
  assert.equal(nodeOpensDialog(el({ classes: ['driver-popover'], children: [el({ attrs: { role: 'dialog' } })] })), false)
  assert.equal(nodeOpensDialog(el({ classes: ['fixed', 'bottom-4'] })), false, 'a toast is not a dialog')
  assert.equal(nodeOpensDialog({ nodeType: 3 }), false)
  assert.equal(mutationsOpenDialog([{ addedNodes: [tourPopover()] }, { addedNodes: [] }]), false)
})

test('watchForDialogs calls onDialog once when a dialog is added, then disconnects', () => {
  let callback = null
  let observed = null
  let disconnected = 0
  class FakeObserver {
    constructor(cb) { callback = cb }
    observe(root, options) { observed = { root, options } }
    disconnect() { disconnected += 1 }
  }
  const body = el()
  let calls = 0
  watchForDialogs({ root: body, onDialog: () => { calls += 1 }, MutationObserverImpl: FakeObserver })
  assert.equal(observed.root, body)
  assert.deepEqual(observed.options, { childList: true, subtree: true })

  callback([{ addedNodes: [tourPopover()] }])
  assert.equal(calls, 0, 'tour steps re-rendering the popover keep the tour')
  callback([{ addedNodes: [newProjectDialog()] }])
  assert.equal(calls, 1)
  assert.equal(disconnected, 1)
  callback([{ addedNodes: [newProjectDialog()] }])
  assert.equal(calls, 1, 'only once')
})

test('the guided tour ends itself when a dialog opens over it (welcome › New Project)', () => {
  const source = readFileSync(new URL('../services/guidedTour.js', import.meta.url), 'utf8')
  assert.match(source, /import \{ watchForDialogs \} from '..\/utils\/tourDialogGuard\.mjs'/)
  const afterDrive = source.slice(source.indexOf('activeTour.drive()'))
  assert.match(afterDrive, /watchForDialogs\(\{[\s\S]*tour\.destroy\(\)/, 'the watcher is started with the tour and destroys it')
  assert.match(source, /onDestroyed:[\s\S]*stopDialogWatch\?\.\(\)/, 'the watcher stops when the tour ends')
})
