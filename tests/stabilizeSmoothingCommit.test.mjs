import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { createSettledCommit } from '../src/utils/settledCommit.mjs'

// E2E video-fx round 1: pressing ArrowRight 10 times on the Stabilize
// Smoothing slider ended at 17, not 25. Each keyup committed and started a
// rebuild, the rebuild disabled the slider, and the remaining presses were
// lost.

function fakeTimers() {
  let now = 0
  let nextId = 1
  const timers = new Map()
  return {
    setTimer: (callback, ms) => { const id = nextId++; timers.set(id, { at: now + ms, callback }); return id },
    clearTimer: (id) => { timers.delete(id) },
    advance(ms) {
      now += ms
      for (const [id, timer] of [...timers].sort((a, b) => a[1].at - b[1].at)) {
        if (timer.at <= now && timers.has(id)) { timers.delete(id); timer.callback() }
      }
    },
  }
}

// The slider as the Inspector wires it: disabled while a rebuild runs, a
// keyup hands its value to the settled commit.
function makeSlider({ timers }) {
  const slider = { value: 15, committed: 15, working: false, commits: [] }
  const settled = createSettledCommit({ delayMs: 700, setTimer: timers.setTimer, clearTimer: timers.clearTimer })
  const commit = (value) => {
    if (value === slider.committed) return
    slider.committed = value
    slider.commits.push(value)
    slider.working = true // the rebuild starts and disables the slider
  }
  slider.pressArrowRight = () => {
    if (slider.working) return // a disabled range input ignores keys
    slider.value += 1
    const value = slider.value
    settled.schedule(() => commit(value))
  }
  slider.blur = () => { settled.cancel(); commit(slider.value) }
  return slider
}

test('ten quick arrow presses all land and start one rebuild', () => {
  const timers = fakeTimers()
  const slider = makeSlider({ timers })
  for (let press = 0; press < 10; press += 1) {
    slider.pressArrowRight()
    timers.advance(80) // key repeat / quick presses
  }
  assert.equal(slider.value, 25)
  assert.deepEqual(slider.commits, [], 'nothing is committed while the user is still pressing keys')
  timers.advance(700)
  assert.deepEqual(slider.commits, [25])
  assert.equal(slider.committed, 25)
})

test('blur commits a pending keyboard change right away, once', () => {
  const timers = fakeTimers()
  const slider = makeSlider({ timers })
  slider.pressArrowRight()
  slider.pressArrowRight()
  slider.blur()
  timers.advance(2000)
  assert.deepEqual(slider.commits, [17])
})

test('settled commit: latest wins, flush runs it now, cancel drops it', () => {
  const timers = fakeTimers()
  const settled = createSettledCommit({ delayMs: 500, setTimer: timers.setTimer, clearTimer: timers.clearTimer })
  const ran = []
  settled.schedule(() => ran.push('a'))
  settled.schedule(() => ran.push('b'))
  assert.equal(settled.pending, true)
  timers.advance(499)
  assert.deepEqual(ran, [])
  timers.advance(1)
  assert.deepEqual(ran, ['b'])
  assert.equal(settled.pending, false)

  settled.schedule(() => ran.push('c'))
  assert.equal(settled.flush(), true)
  assert.equal(settled.flush(), false)
  settled.schedule(() => ran.push('d'))
  settled.cancel()
  timers.advance(1000)
  assert.deepEqual(ran, ['b', 'c'])
})

test('the Stabilize Inspector commits Smoothing keyups through the settled commit', () => {
  const source = readFileSync(new URL('../src/components/StabilizeInspector.jsx', import.meta.url), 'utf8')
  assert.match(source, /createSettledCommit\(/)
  const keyUp = source.match(/onKeyUp=\{([^\r\n]+)\}\r?\n/)
  assert.ok(keyUp, 'the Smoothing slider handles keyup')
  assert.doesNotMatch(keyUp[1], /^commitSmoothing$/, 'a keyup must not commit (and rebuild) directly')
  assert.match(keyUp[1], /scheduleSmoothingCommit/)
  assert.match(source, /smoothingCommitRef\.current\.schedule\(/)
  assert.match(source, /useEffect\(\(\) => \(\) => \{ smoothingCommitRef\.current\?\.flush\(\) \}, \[clip\?\.id\]\)/,
    'a pending change is kept when the clip changes or the Inspector closes')
})
