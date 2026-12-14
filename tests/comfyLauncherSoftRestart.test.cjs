'use strict'

// "Restart ComfyUI now" on a ComfyUI that Drama Studio adopted but did not
// start (Comfy Desktop, a terminal) and has no launcher for: stopping it would
// leave it down, because start() has nothing to run. Restart must go through
// ComfyUI-Manager instead, and never stop the process.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('http')
const { ComfyLauncher } = require('../electron/comfyLauncher.js')

async function fakeComfy(t, { managerReboot = true } = {}) {
  const hits = []
  const server = http.createServer((req, res) => {
    hits.push(`${req.method} ${req.url}`)
    if (req.url === '/system_stats') { res.writeHead(200); res.end('{}'); return }
    if (managerReboot && req.url === '/api/v2/manager/reboot' && req.method === 'POST') { res.writeHead(200); res.end(''); return }
    res.writeHead(404); res.end('')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { httpBase: `http://127.0.0.1:${server.address().port}`, hits, server }
}

function adoptedLauncher(httpBase, config = {}) {
  const launcher = new ComfyLauncher({ getHttpBase: () => httpBase, getConfig: () => config, softRestartPollMs: 10, softRestartTimeoutMs: 200 })
  launcher._appendLog = () => {}
  launcher._findOwningPidFor = async () => null
  launcher._pid = 62700
  launcher._ownership = 'ours'
  launcher._state = 'running'
  const stops = []
  launcher.stop = async () => { stops.push('stop'); return { success: true } }
  launcher.start = async () => { stops.push('start'); return { success: false, error: 'No ComfyUI launcher script is configured.' } }
  return { launcher, stops }
}

test('an adopted ComfyUI without a launcher restarts through ComfyUI-Manager and is never stopped', async (t) => {
  const { httpBase, hits } = await fakeComfy(t)
  const { launcher, stops } = adoptedLauncher(httpBase, { launcherScript: '' })
  const result = await launcher.restart()
  assert.equal(result.success, true)
  assert.equal(result.soft, true)
  assert.deepEqual(stops, [], 'stop()/start() must not run')
  assert.ok(hits.includes('POST /api/v2/manager/reboot'))
  assert.equal(launcher.getState().state, 'starting')
  await launcher._softRestartPromise
})

test('without ComfyUI-Manager the restart is refused with a manual-restart message, ComfyUI keeps running', async (t) => {
  const { httpBase } = await fakeComfy(t, { managerReboot: false })
  const { launcher, stops } = adoptedLauncher(httpBase, { launcherScript: '' })
  const result = await launcher.restart()
  assert.equal(result.success, false)
  assert.equal(result.manualRestart, true)
  assert.match(result.error, /Restart ComfyUI yourself/)
  assert.deepEqual(stops, [])
  assert.equal(launcher._pid, 62700)
  assert.equal(launcher.getState().state, 'running')
})

test('with a launcher script the adopted process is still stopped and started again', async (t) => {
  const { httpBase } = await fakeComfy(t)
  const { launcher, stops } = adoptedLauncher(httpBase, { launcherScript: 'C:/ComfyUI/run_nvidia_gpu.bat' })
  await launcher.restart()
  assert.deepEqual(stops, ['stop', 'start'])
})
