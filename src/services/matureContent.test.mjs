// The app-wide mature-content preference (src/services/matureContent.js): one
// stored value behind the CivitAI browser, the assistant tools, Idea Pad,
// Motion Studio and Generate, plus the one-time 18+ acknowledgement.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  MATURE_CONTENT_ACK_STORAGE_KEY,
  MATURE_CONTENT_CHANGED_EVENT,
  MATURE_CONTENT_SETTING_KEY,
  acknowledgeMatureContent,
  hasAcknowledgedMatureContent,
  normalizeMatureContentValue,
  readMatureContentEnabled,
  writeMatureContentEnabled,
} from './matureContent.js'

const fakeWindow = (bridge) => {
  const listeners = new Map()
  return {
    electronAPI: bridge,
    addEventListener: (type, fn) => {
      if (!listeners.has(type)) listeners.set(type, [])
      listeners.get(type).push(fn)
    },
    dispatchEvent: (event) => {
      for (const fn of listeners.get(event.type) || []) fn(event)
      return true
    },
  }
}

const withBridge = async (bridge, run, { storage = null } = {}) => {
  const previousWindow = globalThis.window
  const previousStorage = globalThis.localStorage
  globalThis.window = bridge ? fakeWindow(bridge) : undefined
  globalThis.localStorage = storage
  try {
    return await run()
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
    if (previousStorage === undefined) delete globalThis.localStorage
    else globalThis.localStorage = previousStorage
  }
}

const memoryStorage = () => {
  const store = new Map()
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => { store.set(key, String(value)) },
    store,
  }
}

test('settings values normalize to a boolean', () => {
  assert.equal(normalizeMatureContentValue(true), true)
  assert.equal(normalizeMatureContentValue('true'), true)
  assert.equal(normalizeMatureContentValue(false), false)
  assert.equal(normalizeMatureContentValue('false'), false)
  assert.equal(normalizeMatureContentValue(undefined), false)
  assert.equal(normalizeMatureContentValue('1'), false)
})

test('the stored key is the one the CivitAI tools already honor', () => {
  assert.equal(MATURE_CONTENT_SETTING_KEY, 'civitaiNsfw')
})

test('reading is on by default and tolerates a missing bridge', async () => {
  // Studio X is an adult-first build: on unless something is stored.
  await withBridge(null, async () => {
    assert.equal(await readMatureContentEnabled(), true)
    assert.equal(await writeMatureContentEnabled(true), false)
  })
  await withBridge({ getSetting: async () => { throw new Error('nope') } }, async () => {
    assert.equal(await readMatureContentEnabled(), true)
  })
  await withBridge({ getSetting: async () => 'true' }, async () => {
    assert.equal(await readMatureContentEnabled(), true)
  })
})

test('writing saves the boolean and announces the change', async () => {
  const saved = []
  const events = []
  const bridge = {
    getSetting: async () => false,
    setSetting: async (key, value) => { saved.push([key, value]) },
  }
  await withBridge(bridge, async () => {
    globalThis.window.addEventListener(MATURE_CONTENT_CHANGED_EVENT, (event) => events.push(event.detail))
    assert.equal(await writeMatureContentEnabled(true), true)
    assert.equal(await writeMatureContentEnabled('yes'), false)
  })
  assert.deepEqual(saved, [[MATURE_CONTENT_SETTING_KEY, true], [MATURE_CONTENT_SETTING_KEY, false]])
  assert.deepEqual(events, [{ enabled: true }, { enabled: false }])
})

test('the 18+ confirmation is recorded and already counts on a fresh machine', async () => {
  const storage = memoryStorage()
  await withBridge({}, async () => {
    // On by default: nothing to confirm before mature surfaces work.
    assert.equal(hasAcknowledgedMatureContent(), true)
    acknowledgeMatureContent()
    assert.equal(hasAcknowledgedMatureContent(), true)
  }, { storage })
  assert.equal(storage.store.get(MATURE_CONTENT_ACK_STORAGE_KEY), '1')

  // Storage that throws must not break the toggle.
  const hostile = { getItem() { throw new Error('blocked') }, setItem() { throw new Error('blocked') } }
  await withBridge({}, async () => {
    assert.equal(hasAcknowledgedMatureContent(), true)
    acknowledgeMatureContent()
  }, { storage: hostile })
})

test('every surface that turns mature content on states the 18+ requirement it records', async () => {
  // The CivitAI browser used to ask only "Show mature content?" yet stored the
  // app-wide 18+ acknowledgement, after which Settings › Content switched on
  // with no age statement at all.
  const { MATURE_CONTENT_CONFIRM_COPY, matureContentConfirmText } = await import('./matureContent.js')
  const text = matureContentConfirmText()
  assert.match(text.body, /18\+/)
  assert.match(text.action, /18 or older/)
  const translated = matureContentConfirmText((key, _vars, fallback) => `${key}|${fallback}`)
  assert.equal(translated.action, `${MATURE_CONTENT_CONFIRM_COPY.action[0]}|${MATURE_CONTENT_CONFIRM_COPY.action[1]}`)

  const fs = await import('node:fs')
  for (const file of ['../components/civitai/CivitaiBrowserModal.jsx', '../components/settings/ContentSettings.jsx']) {
    const source = fs.readFileSync(new URL(file, import.meta.url), 'utf8')
    if (!/confirmed:\s*true/.test(source)) continue
    assert.match(source, /matureContentConfirmText\(t\)/, `${file} records the 18+ acknowledgement, so it must show the shared 18+ confirmation`)
  }
  const modal = fs.readFileSync(new URL('../components/civitai/CivitaiBrowserModal.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(modal, /'Show mature content'\)/, 'the CivitAI confirm button must carry the age statement')
})

test('an acknowledgement stored by the old CivitAI dialog only lives under the old key', async () => {
  const storage = memoryStorage()
  storage.setItem('drama-studio-civitai-nsfw-confirmed', '1')
  await withBridge({}, async () => {
    // The old key is not the shared one; on-by-default covers that.
    assert.equal(storage.store.has(MATURE_CONTENT_ACK_STORAGE_KEY), false)
    assert.equal(hasAcknowledgedMatureContent(), true)
  }, { storage })
})
