// repair_comfyui_connection when the ComfyUI launcher's --port and the Drama
// Studio port disagree: both fix options in the preview, the launcher fix only
// on fixTarget "launcher" + previewOnly false, and only the --port token changes.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { createComfyStudioMcpServer } = require('../electron/mcpServer.js')
const { getLauncherScriptPortHint, rewriteLauncherPortArg } = require('../electron/comfyLauncherPortArgs.cjs')

function makeDiagnosis({ port, ok, extraArgs, launcherMode = 'script' }) {
  return {
    summary: ok ? `ComfyUI is reachable at http://127.0.0.1:${port}` : `ComfyUI is not reachable at http://127.0.0.1:${port}.`,
    connection: { ok, port, httpBase: `http://127.0.0.1:${port}` },
    api: { objectInfo: { nodeClassCount: ok ? 10 : 0 } },
    launcher: {
      config: { launcherMode, extraArgs },
      configuredPortHint: getLauncherScriptPortHint(extraArgs),
    },
  }
}

function makeServer({ dramaPort = 8188, extraArgs = '', reachablePorts = [], launcherMode = 'script' } = {}) {
  const calls = { diagnose: [], set: [], launcherUpdates: [], control: [] }
  const launcherConfig = { launcherScript: 'C:/ComfyUI/run_nvidia_gpu.bat', extraArgs }
  const server = createComfyStudioMcpServer({
    port: 0,
    authToken: 'test-only-mcp-token-0123456789abcdef',
    version: 'test',
    diagnoseComfyUIConnection: async (options = {}) => {
      calls.diagnose.push(options)
      const port = options.port || dramaPort
      return makeDiagnosis({ port, ok: reachablePorts.includes(port), extraArgs: launcherConfig.extraArgs, launcherMode })
    },
    setComfyUIConnection: async (options) => {
      calls.set.push(options)
      return {
        success: true,
        previewOnly: options.previewOnly,
        before: { port: dramaPort },
        after: { port: options.port },
      }
    },
    getComfyLauncherConfig: async () => ({ ...launcherConfig }),
    updateComfyLauncherConfig: async (partial) => {
      calls.launcherUpdates.push(partial)
      Object.assign(launcherConfig, partial)
      return { ...launcherConfig }
    },
    controlComfyLauncher: async (options) => {
      calls.control.push(options)
      return { success: true }
    },
  })
  return { server, calls, launcherConfig }
}

function parse(result) {
  assert.ok(!result.isError, result.content?.[0]?.text)
  return JSON.parse(result.content[0].text)
}

test('rewriteLauncherPortArg changes only the --port value in both spellings', () => {
  assert.equal(
    rewriteLauncherPortArg('--listen 0.0.0.0 --port=8190 --enable-cors-header *', 8188),
    '--listen 0.0.0.0 --port=8188 --enable-cors-header *',
  )
  assert.equal(
    rewriteLauncherPortArg('--lowvram  --port 8190\t--preview-method auto', 8188),
    '--lowvram  --port 8188\t--preview-method auto',
  )
  assert.equal(rewriteLauncherPortArg('--port 8190', 8188), '--port 8188')
  assert.equal(rewriteLauncherPortArg('--lowvram', 8188), '--lowvram --port 8188')
  assert.equal(rewriteLauncherPortArg('', 8188), '--port 8188')
  // --portable-ish flags are not the port flag.
  assert.equal(rewriteLauncherPortArg('--port-forward 1 --port 8190', 8188), '--port-forward 1 --port 8188')
  assert.throws(() => rewriteLauncherPortArg('--port 8190', 0))
})

test('healthy connection with matching launcher port needs no repair', async () => {
  const { server, calls } = makeServer({ extraArgs: '--port 8188', reachablePorts: [8188] })
  const body = parse(await server.callTool('repair_comfyui_connection', {}))
  assert.equal(body.needed, false)
  assert.equal(body.fixOptions, undefined)
  assert.equal(calls.set.length, 0)
  assert.equal(calls.launcherUpdates.length, 0)
})

test('launcher --port 8190 vs Drama Studio 8188: preview lists both options and writes nothing', async () => {
  const { server, calls, launcherConfig } = makeServer({ extraArgs: '--listen --port 8190 --lowvram' })
  const body = parse(await server.callTool('repair_comfyui_connection', {}))
  assert.equal(body.needed, true)
  assert.equal(body.previewOnly, true)
  assert.equal(body.repaired, false)
  assert.deepEqual(body.fixOptions.map((option) => option.fixTarget), ['drama-studio', 'launcher'])
  const [dramaFix, launcherFix] = body.fixOptions
  assert.equal(dramaFix.before.port, 8188)
  assert.equal(dramaFix.after.port, 8190)
  assert.equal(launcherFix.before.extraArgs, '--listen --port 8190 --lowvram')
  assert.equal(launcherFix.after.extraArgs, '--listen --port 8188 --lowvram')
  assert.equal(body.recommendedFixTarget, 'launcher')
  assert.ok(body.recommendations.some((line) => line.includes('control_comfyui_launcher')))
  assert.equal(calls.set.length, 0)
  assert.equal(calls.launcherUpdates.length, 0)
  assert.equal(calls.control.length, 0)
  assert.equal(launcherConfig.extraArgs, '--listen --port 8190 --lowvram')
})

test('no fixTarget never writes, even with previewOnly false', async () => {
  const { server, calls } = makeServer({ extraArgs: '--port 8190' })
  const body = parse(await server.callTool('repair_comfyui_connection', { previewOnly: false }))
  assert.equal(body.previewOnly, true)
  assert.equal(body.fixOptions.length, 2)
  assert.equal(calls.set.length, 0)
  assert.equal(calls.launcherUpdates.length, 0)
})

test('recommends the Drama Studio fix when ComfyUI already answers on the launcher port', async () => {
  const { server } = makeServer({ extraArgs: '--port 8190', reachablePorts: [8190] })
  const body = parse(await server.callTool('repair_comfyui_connection', {}))
  assert.equal(body.recommendedFixTarget, 'drama-studio')
  assert.equal(body.portMismatch.launcherPortReachable, true)
})

test('fixTarget launcher previews by default and writes nothing', async () => {
  const { server, calls } = makeServer({ extraArgs: '--port=8190' })
  const body = parse(await server.callTool('repair_comfyui_connection', { fixTarget: 'launcher' }))
  assert.equal(body.previewOnly, true)
  assert.equal(body.repaired, false)
  assert.equal(body.proposedChange.before.extraArgs, '--port=8190')
  assert.equal(body.proposedChange.after.extraArgs, '--port=8188')
  assert.equal(calls.launcherUpdates.length, 0)
})

for (const [label, before, after] of [
  ['--port=8190', '--listen 0.0.0.0 --port=8190 --enable-cors-header *', '--listen 0.0.0.0 --port=8188 --enable-cors-header *'],
  ['--port 8190', '--listen 0.0.0.0 --port 8190 --enable-cors-header *', '--listen 0.0.0.0 --port 8188 --enable-cors-header *'],
]) {
  test(`apply fixTarget launcher rewrites only the ${label} token`, async () => {
    const { server, calls, launcherConfig } = makeServer({ extraArgs: before })
    const body = parse(await server.callTool('repair_comfyui_connection', { fixTarget: 'launcher', previewOnly: false }))
    assert.equal(body.repaired, true)
    assert.equal(body.restartRequired, true)
    assert.deepEqual(calls.launcherUpdates, [{ extraArgs: after }])
    assert.equal(launcherConfig.extraArgs, after)
    assert.equal(launcherConfig.launcherScript, 'C:/ComfyUI/run_nvidia_gpu.bat')
    assert.equal(body.change.before.extraArgs, before)
    assert.equal(body.change.after.extraArgs, after)
    // Recommends a restart but does not do it, and leaves the Drama Studio port alone.
    assert.ok(body.recommendations.some((line) => line.includes('control_comfyui_launcher')))
    assert.equal(calls.control.length, 0)
    assert.equal(calls.set.length, 0)
  })
}

test('fixTarget drama-studio uses the set_comfyui_connection path with the launcher port', async () => {
  const { server, calls } = makeServer({ extraArgs: '--port 8190' })
  const preview = parse(await server.callTool('repair_comfyui_connection', { fixTarget: 'drama-studio' }))
  assert.equal(preview.repaired, false)
  assert.deepEqual(calls.set, [{ port: 8190, previewOnly: true }])
  const applied = parse(await server.callTool('repair_comfyui_connection', { fixTarget: 'drama-studio', previewOnly: false }))
  assert.equal(applied.repaired, true)
  assert.deepEqual(calls.set[1], { port: 8190, previewOnly: false })
  assert.equal(calls.launcherUpdates.length, 0)
})

test('fixTarget launcher without a port mismatch is refused', async () => {
  const { server, calls } = makeServer({ extraArgs: '--lowvram', reachablePorts: [8188] })
  const result = await server.callTool('repair_comfyui_connection', { fixTarget: 'launcher', previewOnly: false })
  assert.equal(result.isError, true)
  assert.equal(calls.launcherUpdates.length, 0)
})

test('mac-app launcher mode ignores extra args, so no launcher port fix is offered', async () => {
  const { server, calls } = makeServer({ extraArgs: '--port 8190', reachablePorts: [8188], launcherMode: 'mac-app' })
  const body = parse(await server.callTool('repair_comfyui_connection', {}))
  assert.equal(body.needed, false)
  assert.equal(body.fixOptions, undefined)
  const refused = await server.callTool('repair_comfyui_connection', { fixTarget: 'launcher', previewOnly: false })
  assert.equal(refused.isError, true)
  assert.equal(calls.launcherUpdates.length, 0)
})

test('an unknown fixTarget is refused instead of silently ignored', async () => {
  const { server, calls } = makeServer({ extraArgs: '--port 8190' })
  const result = await server.callTool('repair_comfyui_connection', { fixTarget: 'comfyui', previewOnly: false })
  assert.equal(result.isError, true)
  assert.equal(calls.set.length, 0)
  assert.equal(calls.launcherUpdates.length, 0)
})
