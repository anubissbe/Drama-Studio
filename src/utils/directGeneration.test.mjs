import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import {
  PROVIDER_KEYS_CHANGED_EVENT,
  assetProvenanceFromOutput,
  buildDirectAssetName,
  defaultsForModel,
  directGeneratedFolderPath,
  directRunBlocker,
  flattenProviderModels,
  formatUsd,
  formatUsdEstimate,
  importCategoryForOutput,
  monitorStatusForPhase,
  newDirectJobId,
  parseModelKey,
  providerKeyName,
  savedKeyCheckNotice,
} from './directGeneration.mjs'

test('results land in Generated › <type> › <model name>', () => {
  assert.deepEqual(directGeneratedFolderPath('image', 'FLUX.1 [schnell] — fast stills'), ['Generated', 'Images', 'FLUX.1 [schnell]'])
  assert.deepEqual(directGeneratedFolderPath('video', 'Veo 3 Fast — video with sound'), ['Generated', 'Videos', 'Veo 3 Fast'])
  assert.deepEqual(directGeneratedFolderPath('video', 'a/b:c'), ['Generated', 'Videos', 'a b c'])
  assert.deepEqual(directGeneratedFolderPath('image', ''), ['Generated', 'Images', 'Model'])
  assert.equal(importCategoryForOutput('image'), 'images')
  assert.equal(importCategoryForOutput('video'), 'video')
})

test('provider phases map onto generation monitor statuses', () => {
  assert.equal(monitorStatusForPhase('submitting'), 'uploading')
  assert.equal(monitorStatusForPhase('queued'), 'queued')
  assert.equal(monitorStatusForPhase('downloading'), 'saving')
  assert.equal(monitorStatusForPhase('failed'), 'error')
  assert.equal(monitorStatusForPhase('canceled'), 'error')
  assert.equal(monitorStatusForPhase('done'), 'done')
})

test('prices read in plain words', () => {
  assert.equal(formatUsd(0.25), '$0.25')
  assert.equal(formatUsd(3.2), '$3.20')
  assert.equal(formatUsd(0.003), 'under $0.01')
  assert.equal(formatUsd(undefined), '$0.00')
})

test('model options carry their provider and key state', () => {
  const options = flattenProviderModels([
    { id: 'fal', label: 'fal.ai', hasKey: true, models: [{ id: 'fal-ai/flux/schnell', label: 'FLUX', kind: 'image' }] },
    { id: 'gemini', label: 'Gemini', hasKey: false, models: [{ id: 'veo-3.0-generate-001', label: 'Veo 3', kind: 'video' }] },
  ])
  assert.deepEqual(options.map((option) => [option.key, option.hasKey]), [['fal::fal-ai/flux/schnell', true], ['gemini::veo-3.0-generate-001', false]])
  assert.deepEqual(parseModelKey('fal::fal-ai/flux/schnell'), { providerId: 'fal', modelId: 'fal-ai/flux/schnell' })
})

test('the Generate button says what is missing before the confirm step', () => {
  const model = { providerLabel: 'fal.ai', needsImage: true }
  assert.equal(directRunBlocker({ model: null }), 'Choose a model.')
  assert.match(directRunBlocker({ model, hasKey: false }), /Settings › Cloud providers/)
  assert.equal(directRunBlocker({ model, hasKey: true, prompt: ' ' }), 'Write a prompt.')
  assert.equal(directRunBlocker({ model, hasKey: true, prompt: 'p', hasImage: false }), 'Choose a reference image.')
  assert.match(directRunBlocker({ model, hasKey: true, prompt: 'p', hasImage: true, estimate: null }), /price/)
  assert.equal(directRunBlocker({ model, hasKey: true, prompt: 'p', hasImage: true, estimate: { usd: 0.25 } }), '')
})

test('model defaults, names, ids and provenance', () => {
  assert.deepEqual(defaultsForModel({ durations: [5, 10], aspectRatios: [] }), { durationSeconds: 5, aspectRatio: '16:9', count: 1 })
  assert.deepEqual(defaultsForModel({ durations: [], aspectRatios: ['9:16', '1:1'] }), { durationSeconds: null, aspectRatio: '9:16', count: 1 })
  assert.equal(buildDirectAssetName('a lighthouse at dusk over a stormy sea tonight', 1, 2), 'a lighthouse at dusk over a (2)')
  assert.match(newDirectJobId(), /^direct_[a-z0-9]+_[a-z0-9]+$/)
  const provenance = assetProvenanceFromOutput(
    { provenance: { provider: 'fal', model: 'fal-ai/flux/schnell', prompt: 'p', seed: 4, cost: { estimatedUsd: 0.003 }, requestId: 'r1', jobId: 'j1', createdAt: '2026-12-13T00:00:00.000Z' } },
    { modelLabel: 'FLUX' },
  )
  assert.deepEqual(provenance, {
    source: 'direct-provider', provider: 'fal', model: 'fal-ai/flux/schnell', modelLabel: 'FLUX', prompt: 'p', seed: 4,
    estimatedCostUsd: 0.003, requestId: 'r1', jobId: 'j1', createdAt: '2026-12-13T00:00:00.000Z',
  })
})

const readSource = (relative) => readFileSync(new URL(relative, import.meta.url), 'utf8')

// E2E civitai-byok r1: "Estimated price: about under $0.01".
test('price estimates never read "about under"', () => {
  assert.equal(formatUsdEstimate(0.003), 'under $0.01')
  assert.equal(formatUsdEstimate(0.04), 'about $0.04')
  const panel = readSource('../components/generate/DirectGeneratePanel.jsx')
  assert.doesNotMatch(panel, /about \$\{formatUsd/)
  assert.doesNotMatch(panel, /`[^`]*about \$\{/)
})

// E2E civitai-byok r1: "Add your Google Gemini API API key".
test('a provider named "... API" gets one "API key", not two', () => {
  assert.equal(providerKeyName('Google Gemini API'), 'Google Gemini API key')
  assert.equal(providerKeyName('fal.ai'), 'fal.ai API key')
  assert.equal(
    directRunBlocker({ model: { providerLabel: 'Google Gemini API' }, hasKey: false }),
    'Add your Google Gemini API key in Settings › Cloud providers.',
  )
})

// E2E civitai-byok r1: Direct kept offering to spend after the keys were
// removed in the Settings dialog (an in-app dialog fires no window focus).
test('Settings announces key changes and Direct listens for them', () => {
  const settings = readSource('../components/settings/CloudProvidersSettings.jsx')
  assert.match(settings, /dispatchEvent\(new CustomEvent\(PROVIDER_KEYS_CHANGED_EVENT\)\)/)
  const announces = settings.match(/announceKeysChanged\(\)/g) || []
  assert.ok(announces.length >= 2, 'both Save and Remove key announce the change')
  const panel = readSource('../components/generate/DirectGeneratePanel.jsx')
  assert.match(panel, /addEventListener\(PROVIDER_KEYS_CHANGED_EVENT/)
  assert.equal(PROVIDER_KEYS_CHANGED_EVENT, 'drama-studio-provider-keys-changed')
})

// E2E civitai-byok r1: a wrong key was saved as "Key stored" without a check.
test('Save checks the key and reports a rejected one', () => {
  assert.deepEqual(savedKeyCheckNotice({ ok: true, message: 'The key works.' }), { tone: 'ok', keyState: 'ok', text: 'Key saved and checked: it works.' })
  const rejected = savedKeyCheckNotice({ ok: false, rejected: true, message: 'fal.ai rejected that API key.' })
  assert.equal(rejected.tone, 'error')
  assert.match(rejected.text, /^Key saved, but it does not work: fal\.ai rejected that API key\./)
  const empty = savedKeyCheckNotice({ ok: true, message: 'The key works, but your fal.ai balance is empty. Add credit before generating.' })
  assert.match(empty.text, /balance is empty/)
  const settings = readSource('../components/settings/CloudProvidersSettings.jsx')
  const save = settings.slice(settings.indexOf("const save = () => run('save'"), settings.indexOf("const test = () => run('test'"))
  assert.match(save, /testDirectProviderKey\(provider\.id\)/)
  assert.match(save, /savedKeyCheckNotice/)
})

// E2E civitai-byok r1: next to "No ComfyUI needed", the right column showed a
// red WAN 2.2 dependency block, Queue Video and "Select an input asset".
test('Direct hides the local queue button and dependency panel', () => {
  const workspace = readSource('../components/GenerateWorkspace.jsx')
  assert.match(workspace, /const directRouteActive = generationMode === 'single' && !workflowDetailOpen && workflowRoute === GENERATE_WORKFLOW_ROUTES\.direct/)
  assert.match(workspace, /\{directRouteActive \? \(\s*<p[^>]*data-testid="direct-queue-note"/)
  assert.match(workspace, /generationMode === 'single' && !directRouteActive && \(\s*<div[^>]*>\s*<div[^>]*>\s*<div[^>]*>\{t\('generate\.dependencies\.title'\)\}/)
  assert.match(workspace, /!isConnected && !directRouteActive/)
  assert.match(workspace, /!directRouteActive && currentWorkflow\?\.needsImage/)
})

// E2E civitai-byok r2: Direct still showed the hidden WAN 2.2 workflow's
// "Workflow info" (20 GB GPU, needs an input image) and the left "Assign
// selected asset to › Reference image" column that feeds that workflow.
test('Direct hides the local workflow info panel and the input-asset column', () => {
  const workspace = readSource('../components/GenerateWorkspace.jsx')
  assert.match(workspace, /\{!directRouteActive && \(\s*<div className="p-4" data-testid="generate-workflow-info">/)
  assert.match(workspace, /\{showInputColumn && !directRouteActive && \(\s*<div[^>]*>\s*<AssetInputBrowser/)
})

// E2E civitai-byok r2: after Save with a wrong Gemini key the badge stayed a
// lime "Key stored" next to "…Paste a new key in Settings › Cloud providers.
// Paste the right key, or use Test once the provider answers again."
test('a rejected key after Save gets one instruction and a not-working badge', async () => {
  const { keyCheckDetail, providerKeyState } = await import('./directGeneration.mjs')
  const gemini = savedKeyCheckNotice({
    ok: false,
    rejected: true,
    message: 'Google rejected the Gemini API key. Paste a new key in Settings › Cloud providers.',
  })
  assert.equal(gemini.tone, 'error')
  assert.equal(gemini.keyState, 'rejected')
  assert.doesNotMatch(gemini.text, /Settings › Cloud providers/)
  assert.equal((gemini.text.match(/Paste/g) || []).length, 1, gemini.text)
  assert.match(gemini.text, /Google rejected the Gemini API key\./)

  const outage = savedKeyCheckNotice({ ok: false, message: 'fal.ai answered 503. Try again in a minute.' })
  assert.equal(outage.keyState, 'unchecked')
  assert.doesNotMatch(outage.text, /Paste/)
  assert.equal(savedKeyCheckNotice({ ok: true, message: 'The key works.' }).keyState, 'ok')
  assert.equal(providerKeyState({ ok: false, rejected: true }), 'rejected')
  assert.equal(keyCheckDetail('fal.ai rejected the API key. Paste a new key in Settings › Cloud providers.'), 'fal.ai rejected the API key.')

  const settings = readSource('../components/settings/CloudProvidersSettings.jsx')
  assert.match(settings, /storedKeyState === 'rejected'/)
  assert.match(settings, /setStoredKeyState\(notice\.keyState\)/)
  assert.match(settings, /provider\.hasKey && storedKeyState !== 'rejected' && \(/)
})
