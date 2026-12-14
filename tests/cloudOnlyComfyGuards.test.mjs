// Cloud-only mode ("Continue without ComfyUI"): every ComfyUI-backed entry
// point must go through ensureComfyFor, and nothing may poll local ComfyUI.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { shouldRetryHistoryBaseline, shouldRunComfyAutoImport } from '../src/utils/comfyAutoImportPolicy.mjs'

const root = path.resolve(import.meta.dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')

test('every way into Generate Music (toolbar, audio header, command) is guarded by ensureComfyFor', () => {
  const source = read('src/components/Timeline.jsx')
  const opens = [...source.matchAll(/setIsMusicPopoverOpen\(true\)/g)]
  assert.equal(opens.length, 1, 'open the music popover only from the guarded openMusicPopover helper')
  const helper = /const openMusicPopover = \(anchorRect\) => \{\n([\s\S]*?)\n {2}\}/.exec(source)
  assert.ok(helper, 'openMusicPopover helper exists')
  const body = helper[1]
  assert.ok(body.includes('setIsMusicPopoverOpen(true)'))
  assert.ok(
    body.indexOf("if (!ensureComfyFor('Music generation')) return") > -1
      && body.indexOf("if (!ensureComfyFor('Music generation')) return") < body.indexOf('setIsMusicPopoverOpen(true)'),
    'ensureComfyFor runs before the popover opens',
  )
  // The toolbar Music button and the audio-section header button both toggle through it.
  assert.equal([...source.matchAll(/onClick=\{\(event\) => toggleMusicPopover\(/g)].length, 2)
  assert.match(source, /openMusicPopover: \(\) => openMusicPopover\(null\)/)
})

test('auto-import of ComfyUI outputs does not run in cloud-only mode', () => {
  assert.equal(shouldRunComfyAutoImport({ cloudOnly: true }), false)
  assert.equal(shouldRunComfyAutoImport({ cloudOnly: false }), true)
  assert.equal(shouldRunComfyAutoImport(), true)
  const app = read('src/App.jsx')
  assert.match(app, /if \(!shouldRunComfyAutoImport\(\{ cloudOnly: comfyCloudOnly \}\)\) return undefined\n\s+const stop = startComfyAutoImport\(/)
  assert.match(app, /return \(\) => \{ try \{ stop\?\.\(\) \} catch \(_\) \{ \/\* ignore \*\/ \} \}\n {2}\}, \[comfyCloudOnly\]\)/)
})

test('the history baseline is only fetched while the ComfyUI tab can be observed', () => {
  assert.equal(shouldRetryHistoryBaseline({ baselineInitialized: false, canObserve: false }), false)
  assert.equal(shouldRetryHistoryBaseline({ baselineInitialized: false, canObserve: true }), true)
  assert.equal(shouldRetryHistoryBaseline({ baselineInitialized: true, canObserve: true }), false)
  const service = read('src/services/comfyAutoImport.js')
  // No unconditional baseline fetch left: each call is behind the policy.
  const calls = [...service.matchAll(/void initializeHistoryBaseline\(\)/g)].length
  const guarded = [...service.matchAll(/if \(shouldRetryHistoryBaseline\([^\n]*\)\) \{\n\s+void initializeHistoryBaseline\(\)/g)].length
  assert.ok(calls >= 1)
  assert.equal(guarded, calls)
})
