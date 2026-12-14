// Comfy Cloud key messages name Settings › ComfyUI Connection, but Generate
// has no Settings entry in its header. Every surface that shows such a
// message must offer a button that opens that section (E2E comfy-cloud r2).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import {
  COMFY_CONNECTION_SETTINGS_COMMAND,
  COMFY_CONNECTION_SETTINGS_SECTION,
  openComfyConnectionSettings,
  pointsToComfyConnectionSettings,
} from './comfyConnectionSettingsLink.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8')
const require = createRequire(import.meta.url)

test('the rejected-key and no-key messages point to the ComfyUI Connection settings', () => {
  const { KEY_REJECTED_MESSAGE } = require('../../electron/comfyCloud.cjs')
  assert.equal(pointsToComfyConnectionSettings(KEY_REJECTED_MESSAGE), true)
  assert.equal(pointsToComfyConnectionSettings('Add a Comfy Cloud API key in Settings › ComfyUI Connection to run this workflow in the cloud.'), true)
  assert.equal(pointsToComfyConnectionSettings('Set that port in Drama Studio Settings > ComfyUI Connection.'), true)
  assert.equal(pointsToComfyConnectionSettings('', 'CLOUD_NO_KEY'), true)
  assert.equal(pointsToComfyConnectionSettings('', 'CLOUD_KEY_REJECTED'), true)
})

test('other cloud errors get no settings button', () => {
  assert.equal(pointsToComfyConnectionSettings('Comfy Cloud says this workspace has no credits left for that job.'), false)
  assert.equal(pointsToComfyConnectionSettings('Comfy Cloud job cancelled.', 'CLOUD_JOB_CANCELED'), false)
  assert.equal(pointsToComfyConnectionSettings(''), false)
  assert.equal(pointsToComfyConnectionSettings(null), false)
})

test('the button runs the settings.connection app command', () => {
  const calls = []
  assert.equal(openComfyConnectionSettings((id) => { calls.push(id); return true }), true)
  assert.deepEqual(calls, ['settings.connection'])
  assert.equal(openComfyConnectionSettings(null), false)
  assert.equal(openComfyConnectionSettings(() => false), false)
})

test('the app command registry serves settings.connection on every workspace', () => {
  const source = read('src/services/appCommands.js')
  assert.equal(COMFY_CONNECTION_SETTINGS_COMMAND, `settings.${COMFY_CONNECTION_SETTINGS_SECTION}`)
  assert.match(source, /\['connection', 'ComfyUI Connection'/)
  assert.match(source, /id: `settings\.\$\{id\}`[\s\S]*?run: \(\) => handlers\.openSettings\(id\)/)
  assert.match(read('src/components/SettingsModal.jsx'), /id: 'connection'/)
  // App.jsx registers the provider outside any workspace branch.
  assert.match(read('src/App.jsx'), /registerCommandProvider\('app'/)
})

test('Generate surfaces that show a Comfy Cloud key message also show the settings button', () => {
  const button = read('src/components/generate/ComfyConnectionSettingsButton.jsx')
  assert.match(button, /pointsToComfyConnectionSettings\(message, code\)/)
  assert.match(button, /openComfyConnectionSettings\(\(id\) => runCommandById\(id, getCommandContext\(\)\)\)/)

  const detail = read('src/components/generate/WorkflowDetail.jsx')
  assert.match(detail, /<ComfyConnectionSettingsButton message=\{values\.cloudRun\.error\}/, 'cloud run error in Generate › workflow detail')
  assert.match(detail, /<ComfyConnectionSettingsButton message=\{values\.cloudHint\}/, 'no-key hint in Generate › workflow detail')

  const browser = read('src/components/generate/WorkflowBrowser.jsx')
  assert.match(browser, /<ComfyConnectionSettingsButton code="CLOUD_NO_KEY"/, 'no-key hint in My Workflows')
  assert.match(browser, /<ComfyConnectionSettingsButton message=\{cloudRun\.error\}/, 'cloud run error in My Workflows')

  const longShot = read('src/components/generate/LongShotBuilder.jsx')
  assert.match(longShot, /<ComfyConnectionSettingsButton message=\{blockReason\}/, 'Long Shot route reason')
})
