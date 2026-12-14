// Assistant / MCP tools for AI Sites browser jobs (electron/companionLink/mcpBrowserJobs.cjs):
// list_ai_sites, open_ai_site_job (preview first) and get_browser_captures.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createJobStore, JOB_SITES } = require('../electron/companionLink/jobs.cjs')
const { COMPANION_STORE_URL, companionState, createBrowserJobsMcpBridge } = require('../electron/companionLink/mcpBrowserJobs.cjs')
const { createComfyStudioMcpServer } = require('../electron/mcpServer')

const READY_STATUS = { supported: true, listening: true, registered: true, paired: [{ id: 'p1', browser: 'Chrome' }] }

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-mcp-browser-jobs-'))
const imagePath = path.join(tempDir, 'still.png')
const clipPath = path.join(tempDir, 'clip.mp4')
fs.writeFileSync(imagePath, Buffer.alloc(64, 1))
fs.writeFileSync(clipPath, Buffer.alloc(128, 2))
test.after(() => fs.rmSync(tempDir, { recursive: true, force: true }))

const ASSETS = [
  { id: 'img-1', name: 'Hero still.png', type: 'image', absolutePath: imagePath, folderId: null },
  { id: 'vid-1', name: 'Plate.mp4', type: 'video', absolutePath: clipPath, folderId: null },
  { id: 'aud-1', name: 'Song.wav', type: 'audio', absolutePath: path.join(tempDir, 'song.wav'), folderId: null },
]

/** A link like electron/companionLink/index.cjs, over a real job store, opening nothing. */
function fakeLink({ status = READY_STATUS, inbox = [] } = {}) {
  const jobs = createJobStore()
  const opened = []
  const calls = { createJob: 0 }
  return {
    jobs,
    opened,
    calls,
    status: () => status,
    previewJob: (request) => jobs.preview(request),
    async createJob(request) {
      calls.createJob += 1
      const created = jobs.create(request)
      opened.push(created.url)
      return { jobId: created.jobId, siteId: created.siteId, label: JOB_SITES.find((site) => site.id === created.siteId).label, expiresAt: created.expiresAt }
    },
    listInbox: () => ({ captures: inbox }),
  }
}

function server(link, snapshot = null) {
  const mcp = createComfyStudioMcpServer({ browserJobs: createBrowserJobsMcpBridge({ getLink: () => link }) })
  if (snapshot) mcp.updateSnapshot(snapshot)
  return mcp
}
const projectSnapshot = (extra = {}) => ({ project: { name: 'Test' }, assets: ASSETS, folders: [], ...extra })
const call = async (mcp, name, args) => {
  const result = await mcp.callTool(name, args)
  const text = result.content.map((part) => part.text).join('\n')
  let data = null
  try { data = JSON.parse(text) } catch { data = null }
  return { result, text, data, isError: result.isError === true }
}

test('the three tools are listed with previewOnly on the write tool', () => {
  const mcp = server(fakeLink())
  const names = mcp.tools.map((tool) => tool.name)
  for (const name of ['list_ai_sites', 'open_ai_site_job', 'get_browser_captures']) assert.ok(names.includes(name), name)
  const open = mcp.tools.find((tool) => tool.name === 'open_ai_site_job')
  assert.ok(open.inputSchema.properties.previewOnly)
  assert.equal(open.inputSchema.properties.referenceAssetIds.maxItems, 8)
})

test('list_ai_sites: every job site with kinds, group and Companion state; works with no project', async () => {
  const { data, isError } = await call(server(fakeLink()), 'list_ai_sites', {})
  assert.equal(isError, false)
  assert.deepEqual(data.sites.map((site) => site.id), JOB_SITES.map((site) => site.id))
  const suno = data.sites.find((site) => site.id === 'suno')
  assert.deepEqual(suno.kinds, ['audio'])
  assert.equal(suno.group, 'music')
  assert.equal(data.companion.ready, true)
  assert.deepEqual(data.companion.connectedBrowsers, ['Chrome'])
  assert.equal(data.companion.installUrl, undefined)
})

test('list_ai_sites without a connected browser gives the install link', async () => {
  const { data } = await call(server(fakeLink({ status: { ...READY_STATUS, paired: [] } })), 'list_ai_sites', {})
  assert.equal(data.companion.state, 'install')
  assert.equal(data.companion.installUrl, COMPANION_STORE_URL)
  assert.match(data.companion.message, /Chrome Web Store/)
})

test('open_ai_site_job previews by default: shows what is sent, makes no job, token or tab', async () => {
  const link = fakeLink()
  const { data, isError } = await call(server(link, projectSnapshot()), 'open_ai_site_job', {
    siteId: 'kling', prompt: 'A lighthouse at dusk, slow push in', kind: 'video', aspect: '9:16', durationSeconds: 5, referenceAssetIds: ['img-1', 'vid-1'],
  })
  assert.equal(isError, false)
  assert.equal(data.previewOnly, true)
  assert.equal(link.calls.createJob, 0)
  assert.equal(link.jobs.size(), 0)
  assert.deepEqual(link.opened, [])
  assert.equal(data.willSend.site.id, 'kling')
  assert.equal(data.willSend.site.url.includes('#dsjob='), false)
  assert.deepEqual(data.willSend.params, { aspect: '9:16', durationSeconds: 5 })
  assert.deepEqual(data.willSend.references.map((item) => [item.assetId, item.mime, item.bytes]), [['img-1', 'image/png', 64], ['vid-1', 'video/mp4', 128]])
  assert.equal(data.suggestedApplyCall.tool, 'open_ai_site_job')
  assert.equal(data.suggestedApplyCall.arguments.previewOnly, false)
})

test('open_ai_site_job with previewOnly=false makes one job and opens the site', async () => {
  const link = fakeLink()
  const { data, isError } = await call(server(link, projectSnapshot()), 'open_ai_site_job', {
    siteId: 'midjourney', prompt: 'Neon alley, rain', kind: 'image', referenceAssetIds: ['img-1'], previewOnly: false,
  })
  assert.equal(isError, false)
  assert.equal(data.success, true)
  assert.equal(link.calls.createJob, 1)
  assert.equal(link.jobs.size(), 1)
  assert.equal(link.opened.length, 1)
  assert.match(link.opened[0], /^https:\/\/www\.midjourney\.com\/imagine#dsjob=/)
  const [job] = link.jobs.list()
  assert.equal(job.jobId, data.jobId)
  assert.equal(job.references.length, 1)
  assert.equal(job.state, 'queued')
})

test('more than 8 references are refused before anything is made', async () => {
  const link = fakeLink()
  const ids = Array.from({ length: 9 }, () => 'img-1')
  for (const previewOnly of [true, false]) {
    const { isError, text } = await call(server(link, projectSnapshot()), 'open_ai_site_job', { siteId: 'kling', prompt: 'x', referenceAssetIds: ids, previewOnly })
    assert.equal(isError, true)
    assert.match(text, /8 reference files at most/)
  }
  assert.equal(link.calls.createJob, 0)
  assert.equal(link.jobs.size(), 0)
})

test('an unknown site, a kind the site cannot make, and unknown or non-media assets are refused', async () => {
  const link = fakeLink()
  const mcp = server(link, projectSnapshot())
  let out = await call(mcp, 'open_ai_site_job', { siteId: 'not-a-site', prompt: 'x', previewOnly: false })
  assert.equal(out.isError, true)
  assert.match(out.text, /list_ai_sites/)
  out = await call(mcp, 'open_ai_site_job', { siteId: 'pika', prompt: 'x', kind: 'image' })
  assert.equal(out.isError, true)
  out = await call(mcp, 'open_ai_site_job', { siteId: 'kling', prompt: 'x', referenceAssetIds: ['missing'] })
  assert.equal(out.isError, true)
  assert.match(out.text, /get_assets/)
  out = await call(mcp, 'open_ai_site_job', { siteId: 'kling', prompt: 'x', referenceAssetIds: ['aud-1'] })
  assert.equal(out.isError, true)
  out = await call(mcp, 'open_ai_site_job', { siteId: 'kling', prompt: '   ' })
  assert.equal(out.isError, true)
  assert.match(out.text, /no prompt/)
  out = await call(mcp, 'open_ai_site_job', { siteId: 'kling', prompt: 'x', aspect: '2:1' })
  assert.equal(out.isError, true)
  assert.equal(link.calls.createJob, 0)
  assert.equal(link.jobs.size(), 0)
})

test('Suno songs: custom mode carries lyrics, title and instrumental; references are refused', async () => {
  const link = fakeLink()
  const mcp = server(link, projectSnapshot())
  let out = await call(mcp, 'open_ai_site_job', { siteId: 'suno', prompt: 'lo-fi synthwave, 90 bpm', songMode: 'custom', lyrics: '[Verse]\nHello', title: 'Night Drive' })
  assert.equal(out.isError, false)
  assert.equal(out.data.willSend.kind, 'audio')
  assert.deepEqual(out.data.willSend.params, { custom: true, lyrics: '[Verse]\nHello', title: 'Night Drive' })
  out = await call(mcp, 'open_ai_site_job', { siteId: 'suno', prompt: 'ambient', songMode: 'custom', lyrics: 'ignored', instrumental: true })
  assert.deepEqual(out.data.willSend.params, { custom: true, instrumental: true })
  out = await call(mcp, 'open_ai_site_job', { siteId: 'suno', prompt: 'a happy song' })
  assert.deepEqual(out.data.willSend.params, {})
  out = await call(mcp, 'open_ai_site_job', { siteId: 'suno', prompt: 'a happy song', songMode: 'simple', lyrics: 'stray lyrics' })
  assert.deepEqual(out.data.willSend.params, {})
  out = await call(mcp, 'open_ai_site_job', { siteId: 'suno', prompt: 'x', referenceAssetIds: ['img-1'] })
  assert.equal(out.isError, true)
  assert.equal(link.jobs.size(), 0)
})

test('no connected Companion: a clear install result with the store link, and no job even when applying', async () => {
  for (const status of [{ ...READY_STATUS, paired: [] }, { supported: true, listening: false, registered: false, paired: [] }, { supported: false }]) {
    const link = fakeLink({ status })
    const { data, isError } = await call(server(link, projectSnapshot()), 'open_ai_site_job', { siteId: 'kling', prompt: 'x', previewOnly: false })
    assert.equal(isError, false)
    assert.equal(data.success, false)
    assert.equal(data.needsCompanion, true)
    assert.equal(data.installUrl, COMPANION_STORE_URL)
    assert.ok(data.message)
    assert.equal(link.calls.createJob, 0)
    assert.equal(link.jobs.size(), 0)
  }
})

test('get_browser_captures: inbox captures and AI Sites assets, newest first', async () => {
  const inbox = [
    { captureId: 'cap1', site: 'midjourney', name: 'mj', prompt: 'p1', mime: 'image/png', bytes: 10, capturedAt: '2026-12-01T10:00:00Z', origin: 'chrome-extension://x/', sha256: 'a', filePath: 'C:/secret/inbox/cap1.png' },
    { captureId: 'cap2', site: 'kling', name: 'k', prompt: 'p2', mime: 'video/mp4', bytes: 20, capturedAt: '2026-12-02T10:00:00Z' },
  ]
  const folders = [
    { id: 'f-root', name: 'AI Sites', parentId: null },
    { id: 'f-mj', name: 'Midjourney', parentId: 'f-root' },
    { id: 'f-other', name: 'Renders', parentId: null },
  ]
  const assets = [
    { id: 'a1', name: 'mj.png', type: 'image', folderId: 'f-mj', prompt: 'castle', createdAt: '2026-12-03T00:00:00Z', browserCapture: { site: 'midjourney', jobId: 'j1', capturedAt: '2026-12-03T00:00:00Z' } },
    { id: 'a2', name: 'moved.mp4', type: 'video', folderId: 'f-other', createdAt: '2026-12-04T00:00:00Z', browserCapture: { site: 'kling', capturedAt: '2026-12-04T00:00:00Z' } },
    { id: 'a3', name: 'render.png', type: 'image', folderId: 'f-other', createdAt: '2026-12-05T00:00:00Z' },
  ]
  const mcp = server(fakeLink({ inbox }), projectSnapshot({ assets, folders }))
  const { data, isError } = await call(mcp, 'get_browser_captures', {})
  assert.equal(isError, false)
  assert.deepEqual(data.waitingInInbox.map((item) => item.captureId), ['cap2', 'cap1'])
  assert.equal('origin' in data.waitingInInbox[1], false)
  assert.equal('filePath' in data.waitingInInbox[1], false)
  assert.deepEqual(data.inProject.map((item) => item.assetId), ['a2', 'a1'])
  assert.equal(data.inProject[1].folder, 'AI Sites › Midjourney')
  const filtered = await call(mcp, 'get_browser_captures', { siteId: 'midjourney', limit: 5 })
  assert.deepEqual(filtered.data.waitingInInbox.map((item) => item.captureId), ['cap1'])
  assert.deepEqual(filtered.data.inProject.map((item) => item.assetId), ['a1'])
})

test('get_browser_captures works with no project open', async () => {
  const { data, isError } = await call(server(fakeLink({ inbox: [{ captureId: 'c', site: 'suno', capturedAt: '2026-12-01T00:00:00Z' }] })), 'get_browser_captures', {})
  assert.equal(isError, false)
  assert.equal(data.waitingInInbox.length, 1)
  assert.deepEqual(data.inProject, [])
})

test('the job store preview runs the same checks as create and makes nothing', () => {
  const jobs = createJobStore()
  const preview = jobs.preview({ siteId: 'runway', kind: 'video', prompt: 'p', params: { aspect: '1:1' }, references: [{ path: imagePath, name: 'still' }] })
  assert.equal(jobs.size(), 0)
  assert.deepEqual(preview.references, [{ name: 'still', mime: 'image/png', bytes: 64 }])
  assert.throws(() => jobs.preview({ siteId: 'runway', kind: 'video', prompt: 'p', references: [{ path: path.join(tempDir, 'nope.png') }] }), /could not be found/)
})

test('without the bridge the tools say so instead of failing', async () => {
  const mcp = createComfyStudioMcpServer({})
  const { isError, text } = await call(mcp, 'list_ai_sites', {})
  assert.equal(isError, true)
  assert.match(text, /not available/)
})

test('Companion state and store link match the renderer copies', async () => {
  const { companionSetupState } = await import('../src/utils/companionSetup.mjs')
  const cases = [null, { supported: false }, { supported: true }, { supported: true, listening: true, registered: true, paired: [] }, READY_STATUS]
  for (const status of cases) assert.equal(companionState(status), companionSetupState(status))
  const projectInfo = fs.readFileSync(path.join(__dirname, '..', 'src', 'config', 'projectInfo.js'), 'utf8')
  const id = projectInfo.match(/COMPANION_EXTENSION_ID = '([a-p]{32})'/)?.[1]
  assert.equal(COMPANION_STORE_URL, `https://chromewebstore.google.com/detail/${id}`)
})

test('the in-app Assistant offers the tools (preview-gated) on cloud models', async () => {
  const { EXTENDED_TOOL_NAMES } = await import('../src/services/chatAgent.js')
  for (const name of ['list_ai_sites', 'open_ai_site_job', 'get_browser_captures']) assert.ok(EXTENDED_TOOL_NAMES.includes(name), name)
})

test('another Drama Studio window owns the link pipe: the message names that, not "still getting ready"', async () => {
  const status = { supported: true, listening: false, serverError: 'EADDRINUSE', registered: false, registrationReason: 'link-not-listening', paired: [] }
  const link = fakeLink({ status })
  const listed = await call(server(link), 'list_ai_sites', {})
  assert.equal(listed.data.companion.state, 'link-not-ready')
  assert.equal(listed.data.companion.reason, 'link-in-use')
  assert.match(listed.data.companion.message, /Another Drama Studio window has the browser link/)
  assert.doesNotMatch(listed.data.companion.message, /still getting/)
  const opened = await call(server(link, projectSnapshot()), 'open_ai_site_job', { siteId: 'google-flow', prompt: 'A lighthouse at dawn', kind: 'video', previewOnly: false })
  assert.equal(opened.data.success, false)
  assert.match(opened.data.message, /Another Drama Studio window/)
  assert.equal(link.calls.createJob, 0)
  // A link that is simply not up yet keeps the old wording.
  const starting = await call(server(fakeLink({ status: { supported: true, listening: true, registered: false, paired: [] } })), 'list_ai_sites', {})
  assert.equal(starting.data.companion.reason, undefined)
  assert.match(starting.data.companion.message, /still getting the browser link ready/)
})
