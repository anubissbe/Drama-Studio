// Settings › Projects & Storage › Sync folder: what the panel tells the person
// after a send or get, and that it survives the reopen of the open project.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describeSyncResult } from '../src/utils/projectSyncMessages.mjs'
import useProjectSyncPanelStore from '../src/stores/projectSyncPanelStore.mjs'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')

test('send > Keep both names the copy that was added', () => {
  // electron/projectSync.cjs sendProject returns this for keep-both.
  const text = describeSyncResult({ action: 'sent', status: 'conflict', copy: { name: 'From Tpl Media (from BlackWidow)', path: 'C:/P/x' } })
  assert.match(text, /Kept both/)
  assert.match(text, /From Tpl Media \(from BlackWidow\)/)
  assert.match(text, /sent/)
})

test('get > Keep both names the copy too, and plain results keep their text', () => {
  assert.equal(describeSyncResult({ action: 'kept-both', copy: { name: 'T (from DESK)' } }), 'Kept both: their version was added as "T (from DESK)".')
  assert.equal(describeSyncResult({ action: 'sent', status: 'local-newer' }), 'Sent to the sync folder.')
  assert.equal(describeSyncResult({ action: 'replaced', name: 'T' }), 'Updated "T". Your previous version is kept as a backup.')
  assert.equal(describeSyncResult({ action: 'imported', name: 'T' }), 'Got "T". Open it from the project list.')
  assert.equal(describeSyncResult(null), '')
})

test('describeSyncResult passes keys and values to t', () => {
  const calls = []
  describeSyncResult({ action: 'sent', copy: { name: 'C' } }, (key, values, fallback) => { calls.push({ key, values }); return fallback })
  assert.deepEqual(calls, [{ key: 'projectSync.sentKeptBoth', values: { copy: 'C' } }])
})

test('a result set after the project reopened reaches the remounted panel', () => {
  const store = useProjectSyncPanelStore
  store.setState({ busy: '', message: null, conflict: null })
  // Get on the open project: busy, then the project closes (panel unmounts)...
  store.getState().setBusy('From Tpl Media-abc')
  store.getState().releasePanel()
  // ...main replaces it, the project reopens (a new panel mounts), then the result arrives.
  store.getState().setMessage({ text: describeSyncResult({ action: 'replaced', name: 'From Tpl Media' }) })
  store.getState().setBusy('')
  assert.equal(store.getState().message.text, 'Updated "From Tpl Media". Your previous version is kept as a backup.')
  // Closing Settings afterwards forgets it.
  store.getState().releasePanel()
  assert.equal(store.getState().message, null)
})

test('the panel keeps busy, message and conflict in the store, not in component state', async () => {
  const source = await fs.readFile(path.join(ROOT, 'src/components/settings/ProjectSyncSettings.jsx'), 'utf8')
  for (const name of ['busy', 'message', 'conflict']) {
    assert.ok(!new RegExp(`\\[${name}, set\\w+\\] = useState`).test(source), `${name} must not be component state`)
    assert.match(source, new RegExp(`const ${name} = useProjectSyncPanelStore`))
  }
  assert.match(source, /describeSyncResult\(result, t\)/)
  assert.match(source, /releasePanel\(\)/)
})

test('the Welcome screen opens the sync folder settings without a project', async () => {
  const welcome = await fs.readFile(path.join(ROOT, 'src/components/WelcomeScreen.jsx'), 'utf8')
  const header = welcome.slice(welcome.indexOf('const headerContent'), welcome.indexOf('data-tour="welcome-open-project"'))
  assert.ok(header.length > 0, 'the Welcome header is where the button belongs')
  const button = header.slice(header.indexOf('data-testid="welcome-sync-folder"'))
  assert.ok(header.includes('data-testid="welcome-sync-folder"'), 'a Sync folder button in the Welcome header')
  assert.match(button, /setSettingsInitialSection\('storage'\)/)
  assert.match(button, /setSettingsOpen\(true\)/)
  const settings = await fs.readFile(path.join(ROOT, 'src/components/SettingsModal.jsx'), 'utf8')
  assert.match(settings, /id: 'storage',\s*\n\s*title: 'Projects & Storage'/)
  assert.ok(settings.includes('<ProjectSyncSettings />'))
})
