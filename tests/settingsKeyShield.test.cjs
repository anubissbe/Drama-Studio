'use strict'
// Extract only the real settings IPC handlers from electron/main.js and run
// them against an in-memory settings object. No Electron app starts.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

function loadHandlers(initial) {
  const main = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8')
  const start = main.indexOf('const isMainOnlySettingKey')
  const end = main.indexOf("ipcMain.handle('settings:delete'", start)
  const close = main.indexOf('\n})', end) + 3
  assert.ok(start > 0 && end > start && close > end)
  // The sliced handlers run in a bare context: hand them the key constants the
  // module imports elsewhere, or a main-only key would silently never match.
  const civitaiKey = require('../electron/civitaiBrowser.cjs').CIVITAI_SETTING_KEY
  const comfyCloudKey = require('../electron/comfyCloud.cjs').COMFY_CLOUD_SETTING_KEY
  const providerKeysKey = require('../electron/providerGateway.cjs').PROVIDER_KEYS_SETTING_KEY
  const { COMFY_ORG_SETTING_KEY, LEGACY_COMFY_ORG_SETTING_KEY } = require('../electron/comfyOrgKey.cjs')
  let settings = { ...initial }
  const handlers = {}
  vm.runInNewContext(main.slice(start, close), {
    ipcMain: { handle: (name, fn) => { handlers[name] = fn } },
    readSettingsRaw: async () => ({ ...settings }),
    writeSettingsRaw: async (mutator) => { settings = mutator({ ...settings }); return settings },
    refreshSettingsDependentCaches: async () => {},
    CIVITAI_SETTING_KEY: civitaiKey,
    COMFY_CLOUD_SETTING_KEY: comfyCloudKey,
    PROVIDER_KEYS_SETTING_KEY: providerKeysKey,
    COMFY_ORG_SETTING_KEY,
    LEGACY_COMFY_ORG_SETTING_KEY,
    Object,
  })
  return { handlers, current: () => settings }
}

test('generic settings IPC never returns, replaces or deletes assistant API keys', async () => {
  const { handlers, current } = loadHandlers({ theme: 'dark', 'chatApiKey.anthropic': 'sk-secret', sfxLibrary: { catalogUrl: 'https://x' } })
  const all = await handlers['settings:get']({}, undefined)
  assert.deepEqual(Object.keys(all).sort(), ['sfxLibrary', 'theme'])
  assert.equal(await handlers['settings:get']({}, 'chatApiKey.anthropic'), null)
  assert.equal(await handlers['settings:get']({}, 'theme'), 'dark')
  assert.equal((await handlers['settings:set']({}, 'chatApiKey.anthropic', 'sk-evil')).success, false)
  assert.equal((await handlers['settings:delete']({}, 'chatApiKey.anthropic')).success, false)
  assert.equal(current()['chatApiKey.anthropic'], 'sk-secret')
  assert.equal((await handlers['settings:set']({}, 'theme', 'light')).success, true)
  assert.equal(current().theme, 'light')
})

test('generic settings IPC never exposes or replaces the sound-effects R2 keys', async () => {
  const { handlers, current } = loadHandlers({ theme: 'dark', sfxR2: { accessKeyId: 'AKID', secretEnc: 'ZW5j' }, sfxLibrary: { source: 'r2-pack' } })
  assert.deepEqual(Object.keys(await handlers['settings:get']({}, undefined)).sort(), ['sfxLibrary', 'theme'])
  assert.equal(await handlers['settings:get']({}, 'sfxR2'), null)
  assert.equal((await handlers['settings:set']({}, 'sfxR2', { secretEnc: 'evil' })).success, false)
  assert.equal((await handlers['settings:delete']({}, 'sfxR2')).success, false)
  assert.equal(current().sfxR2.secretEnc, 'ZW5j')
})

test('generic settings IPC never exposes or replaces the Comfy Cloud key', async () => {
  const { handlers, current } = loadHandlers({ theme: 'dark', comfyCloud: { keyEnc: 'ZW5j' } })
  assert.deepEqual(Object.keys(await handlers['settings:get']({}, undefined)).sort(), ['theme'])
  assert.equal(await handlers['settings:get']({}, 'comfyCloud'), null)
  assert.equal((await handlers['settings:set']({}, 'comfyCloud', { keyEnc: 'evil' })).success, false)
  assert.equal((await handlers['settings:delete']({}, 'comfyCloud')).success, false)
  assert.deepEqual(current().comfyCloud, { keyEnc: 'ZW5j' })
})

test('generic settings IPC never exposes or replaces the CivitAI token', async () => {
  const { handlers, current } = loadHandlers({ theme: 'dark', civitai: { tokenEnc: 'ZW5j' }, civitaiNsfw: true })
  assert.deepEqual(Object.keys(await handlers['settings:get']({}, undefined)).sort(), ['civitaiNsfw', 'theme'])
  assert.equal(await handlers['settings:get']({}, 'civitai'), null)
  assert.equal((await handlers['settings:set']({}, 'civitai', { tokenEnc: 'evil' })).success, false)
  assert.equal((await handlers['settings:delete']({}, 'civitai')).success, false)
  assert.equal(current().civitai.tokenEnc, 'ZW5j')
})

test('generic settings IPC never exposes or replaces the direct cloud-provider keys', async () => {
  const { handlers, current } = loadHandlers({ theme: 'dark', providerKeys: { fal: { keyEnc: 'ZW5j' } } })
  assert.deepEqual(Object.keys(await handlers['settings:get']({}, undefined)).sort(), ['theme'])
  assert.equal(await handlers['settings:get']({}, 'providerKeys'), null)
  assert.equal((await handlers['settings:set']({}, 'providerKeys', { fal: { keyEnc: 'evil' } })).success, false)
  assert.equal((await handlers['settings:delete']({}, 'providerKeys')).success, false)
  assert.equal(current().providerKeys.fal.keyEnc, 'ZW5j')
})

test('generic settings IPC never exposes or replaces the Comfy.org partner key', async () => {
  const { handlers, current } = loadHandlers({ theme: 'dark', comfyOrg: { keyEnc: 'ZW5j' }, comfyApiKeyComfyOrg: 'comfyui-plain' })
  assert.deepEqual(Object.keys(await handlers['settings:get']({}, undefined)).sort(), ['theme'])
  assert.equal(await handlers['settings:get']({}, 'comfyOrg'), null)
  // The legacy plain value (before its migration) is shielded too.
  assert.equal(await handlers['settings:get']({}, 'comfyApiKeyComfyOrg'), null)
  assert.equal((await handlers['settings:set']({}, 'comfyOrg', { keyEnc: 'evil' })).success, false)
  assert.equal((await handlers['settings:set']({}, 'comfyApiKeyComfyOrg', 'comfyui-evil')).success, false)
  assert.equal((await handlers['settings:delete']({}, 'comfyOrg')).success, false)
  assert.equal((await handlers['settings:delete']({}, 'comfyApiKeyComfyOrg')).success, false)
  assert.deepEqual(current().comfyOrg, { keyEnc: 'ZW5j' })
  assert.equal(current().comfyApiKeyComfyOrg, 'comfyui-plain')
})
