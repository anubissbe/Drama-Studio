// Workflow Setup cards and Generate's WORKFLOW INFO: no raw workflow ids as
// titles, and the Qwen3 TTS info shows its hardware tier, not music fields.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const require = createRequire(import.meta.url)
const result = await build({
  stdin: {
    contents: [
      "export { getWorkflowDisplayLabel, getWorkflowHardwareInfo, getWorkflowTierMeta, workflowUsesMusicSettings } from './src/config/generateWorkspaceConfig.js'",
      "export { enrichWorkflowDependencyResult } from './src/services/workflowSetupManager.js'",
    ].join('\n'),
    resolveDir: fileURLToPath(new URL('..', import.meta.url)),
    loader: 'js',
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
  plugins: [{ name: 'stubs', setup(b) {
    b.onResolve({ filter: /^\.\/comfyui$|^\.\/localComfyConnection$|^\.\/comfyWorkflowGraph$/ }, (args) => ({ path: args.path, namespace: 'stub' }))
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export const comfyui = {}; export default comfyui; export const getLocalComfyConnectionSync = () => ({}); export const buildComfyGraphFromApiWorkflow = () => ({})', loader: 'js' }))
  } }],
})
const mod = { exports: {} }
Function('require', 'module', 'exports', result.outputFiles[0].text)(require, mod, mod.exports)
const config = mod.exports

test('Workflow Setup cards use the workflow name, not its id', () => {
  const expected = {
    'qwen3-tts': 'Text to Speech (Qwen3 TTS)',
    'music-gen': 'Music Generation',
    'minimax-h3-r2v': 'Reference + Audio to Video (MiniMax H3)',
    'seedance2-mini-t2v': 'Text to Video (Seedance 2.0 Mini)',
  }
  for (const [id, label] of Object.entries(expected)) {
    assert.equal(config.getWorkflowDisplayLabel(id), label, id)
    assert.equal(config.enrichWorkflowDependencyResult({ workflowId: id, missingNodes: [], missingModels: [] }).workflowLabel, label, id)
  }
  assert.notEqual(config.getWorkflowDisplayLabel('multi-angles'), 'multi-angles')
  assert.equal(config.getWorkflowDisplayLabel('not-a-workflow'), 'not-a-workflow')
})

test('Qwen3 TTS has a hardware tier and no music settings in WORKFLOW INFO', () => {
  assert.equal(config.getWorkflowHardwareInfo('qwen3-tts')?.minimumVramGb, 8)
  assert.ok(config.getWorkflowTierMeta('qwen3-tts')?.label)
  assert.equal(config.workflowUsesMusicSettings('qwen3-tts'), false)
  assert.equal(config.workflowUsesMusicSettings('music-gen'), true)
})
