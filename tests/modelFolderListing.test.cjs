'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')
const { listModelFolderFiles } = require('../electron/modelFolderListing.cjs')

function makeTree(root, files) {
  for (const file of files) {
    const full = path.join(root, file)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, '')
  }
}

test('lists model files across aliases, subfolders and extra model paths', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-model-listing-'))
  const extra = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-model-extra-'))
  try {
    const models = path.join(root, 'models')
    makeTree(models, [
      'diffusion_models/wan_high.safetensors',
      'diffusion_models/WAN/wan_custom.safetensors',
      'unet/legacy_unet.gguf',
      'loras/style.safetensors',
      'loras/readme.txt',
      'loras/.hidden/secret.safetensors',
      'loras/a/b/c/too_deep.safetensors',
      'text_encoders/umt5.safetensors',
      'vae/should_not_list.safetensors',
    ])
    makeTree(extra, ['shared_lora.safetensors', 'style.safetensors'])

    const listings = await listModelFolderFiles({
      modelsPath: models,
      subdirs: ['diffusion_models', 'loras', 'vae', '../..', 'loras'],
      extraPathsByKey: new Map([['loras', [extra]]]),
      readdir: fs.promises.readdir,
    })

    assert.deepEqual(Object.keys(listings).sort(), ['diffusion_models', 'loras'])
    assert.deepEqual([...listings.diffusion_models].sort(), [
      'legacy_unet.gguf',
      path.join('WAN', 'wan_custom.safetensors'),
      'wan_high.safetensors',
    ].sort())
    // Duplicate names across folders appear once; non-model, hidden and too-deep files are skipped.
    assert.deepEqual(listings.loras, ['shared_lora.safetensors', 'style.safetensors'])
    for (const names of Object.values(listings)) {
      for (const name of names) assert.ok(!path.isAbsolute(name), name)
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
    fs.rmSync(extra, { recursive: true, force: true })
  }
})

test('missing folders and missing inputs give empty results', async () => {
  const listings = await listModelFolderFiles({
    modelsPath: path.join(os.tmpdir(), 'ds-does-not-exist-' + Date.now()),
    subdirs: ['checkpoints'],
    readdir: fs.promises.readdir,
  })
  assert.deepEqual(listings, { checkpoints: [] })
  assert.deepEqual(await listModelFolderFiles({}), {})
})
