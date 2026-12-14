'use strict'

// Quitting asked "Drama Studio started ComfyUI" with "Stop ComfyUI & quit" as
// the default even for a ComfyUI the user runs themselves (Comfy Desktop):
// adopting a running ComfyUI with a known PID set ownership 'ours', and the
// quit prompt keyed on ownership alone. Only a spawned ComfyUI may prompt.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const { ComfyLauncher, isQuitPromptComfyState } = require('../electron/comfyLauncher.js')

async function fakeComfy(t) {
  const server = http.createServer((req, res) => {
    res.writeHead(req.url === '/system_stats' ? 200 : 404, { 'Content-Type': 'application/json' })
    res.end('{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return `http://127.0.0.1:${server.address().port}`
}

function makeLauncher(t, httpBase) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'drama-studio-quit-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const stateFilePath = path.join(dir, 'comfy-launcher.state.json')
  const launcher = new ComfyLauncher({ stateFilePath, getHttpBase: () => httpBase, getConfig: () => ({}) })
  return { launcher, stateFilePath }
}

test('an adopted ComfyUI (already running, PID known) never triggers the quit prompt', async (t) => {
  const httpBase = await fakeComfy(t)
  const { launcher } = makeLauncher(t, httpBase)
  launcher._findOwningPidFor = async () => process.pid
  assert.equal(await launcher._tryAdoptExistingInstance(httpBase), true)
  const state = launcher.getState()
  assert.equal(state.ownership, 'ours', 'Stop/Restart stay available')
  assert.equal(state.startedByUs, false)
  assert.equal(isQuitPromptComfyState(state), null)
})

test('external detection that identifies the PID is not "started by us"', async (t) => {
  const httpBase = await fakeComfy(t)
  const { launcher } = makeLauncher(t, httpBase)
  launcher._findOwningPidFor = async () => process.pid
  await launcher._detectExternal()
  assert.equal(launcher.getState().state, 'running')
  assert.equal(isQuitPromptComfyState(launcher.getState()), null)
})

test('a reclaimed record only prompts when the earlier session spawned it', async (t) => {
  const httpBase = await fakeComfy(t)
  for (const [record, expected] of [
    [{ pid: process.pid, spawned: true }, true],
    [{ pid: process.pid }, false],
  ]) {
    const { launcher, stateFilePath } = makeLauncher(t, httpBase)
    fs.writeFileSync(stateFilePath, JSON.stringify({ httpBase, startedAt: 1, ...record }))
    launcher._findOwningPidFor = async () => null
    assert.equal(await launcher._tryReclaimFromStateFile(), true)
    assert.equal(Boolean(isQuitPromptComfyState(launcher.getState())), expected)
  }
})

test('a spawned, running ComfyUI still prompts', () => {
  assert.ok(isQuitPromptComfyState({ ownership: 'ours', startedByUs: true, state: 'running' }))
  assert.equal(isQuitPromptComfyState({ ownership: 'ours', startedByUs: true, state: 'stopped' }), null)
  assert.equal(isQuitPromptComfyState({ ownership: 'external', startedByUs: false, state: 'external' }), null)
})

test('the main process gates both quit prompts on isQuitPromptComfyState', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
  assert.match(source, /return isQuitPromptComfyState\(comfyLauncher\.getState\(\)\)/)
})
