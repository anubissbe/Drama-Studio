// ComfyUI's own workflow folder (src/services/comfyUiWorkflows.js): which files
// count, which JSON formats can be imported, and what the listing says when the
// folder or the ComfyUI path is missing. Runs without the desktop app by
// stubbing the preload bridge.
import test from 'node:test'
import assert from 'node:assert/strict'

import {
  getComfyWorkflowsDir,
  isComfyWorkflowFileName,
  listComfyUiWorkflows,
  looksLikeApiWorkflow,
  looksLikeUiWorkflow,
  readComfyUiWorkflow,
  workflowTitleFromFileName,
} from './comfyWorkflowFolder.mjs'

const uiWorkflow = { last_node_id: 3, nodes: [{ id: 1, type: 'KSampler' }], links: [] }
const apiWorkflow = { 1: { class_type: 'KSampler', inputs: {} }, 2: { class_type: 'SaveImage' } }

const withBridge = async (bridge, run) => {
  const previous = globalThis.window
  globalThis.window = bridge ? { electronAPI: bridge } : undefined
  try {
    return await run()
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  }
}

test('only .json files in the folder count as workflows', () => {
  assert.equal(isComfyWorkflowFileName('wan-i2v.json'), true)
  assert.equal(isComfyWorkflowFileName('WAN-I2V.JSON'), true)
  assert.equal(isComfyWorkflowFileName('notes.txt'), false)
  assert.equal(isComfyWorkflowFileName(''), false)
})

test('a file name becomes a readable workflow title', () => {
  assert.equal(workflowTitleFromFileName('wan_2_2_i2v_v3.json'), 'wan 2 2 i2v v3')
  assert.equal(workflowTitleFromFileName('ltx-t2v.json'), 'ltx-t2v')
  assert.equal(workflowTitleFromFileName('.json'), 'ComfyUI workflow')
})

test('UI and API workflow formats are told apart', () => {
  assert.equal(looksLikeUiWorkflow(uiWorkflow), true)
  assert.equal(looksLikeUiWorkflow(apiWorkflow), false)
  assert.equal(looksLikeUiWorkflow(null), false)
  assert.equal(looksLikeApiWorkflow(apiWorkflow), true)
  assert.equal(looksLikeApiWorkflow(uiWorkflow), false)
  assert.equal(looksLikeApiWorkflow({ note: 'x' }), false)
})

test('there is no folder to list without a ComfyUI path', async () => {
  await withBridge({ getSetting: async () => '', pathJoin: async (...parts) => parts.join('/') }, async () => {
    assert.equal(await getComfyWorkflowsDir(), '')
    const listing = await listComfyUiWorkflows()
    assert.deepEqual(listing, { dir: '', available: false, items: [], error: '' })
  })
})

test('the listing joins the ComfyUI root, keeps json files and sorts newest first', async () => {
  const listing = {
    success: true,
    items: [
      { name: 'old.json', path: 'C:/ComfyUI/user/default/workflows/old.json', isFile: true, size: 2048, modified: '2026-01-01T10:00:00.000Z' },
      { name: 'new_flow.json', path: 'C:/ComfyUI/user/default/workflows/new_flow.json', isFile: true, size: 4096, modified: '2026-02-01T10:00:00.000Z' },
      { name: 'readme.txt', path: 'C:/ComfyUI/user/default/workflows/readme.txt', isFile: true, size: 10, modified: '2026-03-01T10:00:00.000Z' },
      { name: 'sub', path: 'C:/ComfyUI/user/default/workflows/sub', isFile: false, isDirectory: true },
    ],
  }
  const joins = []
  const bridge = {
    getSetting: async (key) => (key === 'comfyRootPath' ? 'C:/ComfyUI' : ''),
    pathJoin: async (...parts) => { joins.push(parts); return parts.join('/') },
    listDirectory: async (dir, options) => {
      assert.equal(dir, 'C:/ComfyUI/user/default/workflows')
      assert.deepEqual(options, { includeStats: true })
      return listing
    },
  }
  await withBridge(bridge, async () => {
    const result = await listComfyUiWorkflows()
    assert.deepEqual(joins[0], ['C:/ComfyUI', 'user', 'default', 'workflows'])
    assert.equal(result.available, true)
    assert.deepEqual(result.items.map((item) => item.name), ['new_flow.json', 'old.json'])
    assert.equal(result.items[0].title, 'new flow')
    assert.equal(result.items[0].sizeBytes, 4096)
  })
})

test('a missing folder reads as unavailable, not as a crash', async () => {
  const bridge = {
    getSetting: async () => 'C:/ComfyUI',
    pathJoin: async (...parts) => parts.join('/'),
    listDirectory: async () => ({ success: false, error: 'ENOENT', items: [] }),
  }
  await withBridge(bridge, async () => {
    const result = await listComfyUiWorkflows()
    assert.equal(result.available, false)
    assert.equal(result.error, 'ENOENT')
    assert.deepEqual(result.items, [])
  })
})

test('reading a file accepts UI workflows and explains the other formats', async () => {
  const bridgeFor = (content) => ({
    readFile: async () => ({ success: true, data: content }),
  })

  await withBridge(bridgeFor(JSON.stringify(uiWorkflow)), async () => {
    const read = await readComfyUiWorkflow('C:/w/ui.json')
    assert.deepEqual(read.uiWorkflow, uiWorkflow)
  })

  await withBridge(bridgeFor(JSON.stringify(apiWorkflow)), async () => {
    await assert.rejects(() => readComfyUiWorkflow('C:/w/api.json'), /API-format workflow/)
  })

  await withBridge(bridgeFor('not json'), async () => {
    await assert.rejects(() => readComfyUiWorkflow('C:/w/bad.json'), /not valid JSON/)
  })

  await withBridge(bridgeFor(JSON.stringify({ hello: 'world' })), async () => {
    await assert.rejects(() => readComfyUiWorkflow('C:/w/other.json'), /no ComfyUI nodes/)
  })

  await withBridge({ readFile: async () => ({ success: false, error: 'EACCES' }) }, async () => {
    await assert.rejects(() => readComfyUiWorkflow('C:/w/locked.json'), /EACCES/)
  })

  await withBridge({}, async () => {
    await assert.rejects(() => readComfyUiWorkflow('C:/w/ui.json'), /desktop build/)
  })
})
