import assert from 'node:assert/strict'
import test from 'node:test'
import { pickAlignmentRoot, sameFolder, skippedInstallMessage } from './comfyRootAlignment.mjs'

test('folder comparison follows the platform: case and separators on Windows, exact paths elsewhere', () => {
  assert.equal(sameFolder('C:\\Users\\a\\ComfyUI\\', 'c:/users/A/comfyui'), true)
  assert.equal(sameFolder('C:\\Users\\a\\ComfyUI', 'C:\\Users\\a\\ComfyUI2'), false)
  assert.equal(sameFolder('/opt/ComfyUI', '/opt/comfyui'), false)
  assert.equal(sameFolder('', ''), false)
  assert.equal(sameFolder(null, undefined), false)
})

test('alignment prefers the running server, then Comfy Desktop, and never the folder that failed', () => {
  const installs = [
    { root: 'C:\\Users\\a\\ComfyUI', source: 'comfy-desktop' },
    { root: 'D:\\ComfyUI', source: 'running' },
    { root: 'E:\\Scanned\\ComfyUI', source: 'scan' },
  ]
  assert.deepEqual(pickAlignmentRoot(installs, 'C:\\Users\\a\\ComfyUI'), { root: 'D:\\ComfyUI', source: 'running' })
  assert.deepEqual(pickAlignmentRoot(installs, 'D:\\ComfyUI'), { root: 'C:\\Users\\a\\ComfyUI', source: 'comfy-desktop' })
  assert.equal(pickAlignmentRoot([{ root: 'E:\\Scanned\\ComfyUI', source: 'scan' }], ''), null, 'an unconfirmed scan hit is never used')
  assert.equal(pickAlignmentRoot([{ root: 'C:\\Users\\a\\ComfyUI', source: 'running' }], 'C:\\Users\\a\\ComfyUI'), null)
  assert.equal(pickAlignmentRoot(null, ''), null)
})

test('a skipped install explains itself instead of looking like a success', () => {
  const skipped = [{ filename: 'Qwen-Edit-2509-Multiple-angles.safetensors', targetPath: 'C:\\ComfyUI\\models\\loras\\x.safetensors' }]
  const switched = skippedInstallMessage({ skippedModels: skipped, currentRoot: 'C:\\ComfyUI', alternativeRoot: 'C:\\Shared' })
  assert.match(switched, /Qwen-Edit-2509-Multiple-angles\.safetensors/)
  assert.match(switched, /C:\\Shared/)
  assert.match(switched, /Installing there/)
  const stuck = skippedInstallMessage({ skippedModels: skipped, currentRoot: 'C:\\ComfyUI' })
  assert.match(stuck, /does not see it/)
  assert.match(stuck, /C:\\ComfyUI/)
  assert.equal(skippedInstallMessage({}), '')
  assert.equal(skippedInstallMessage({ skippedModels: [{ filename: '  ' }] }), '')
  assert.match(skippedInstallMessage({ skippedModels: [skipped[0], { filename: 'b.safetensors' }] }), /2 files/)
})
