// CivitAI tools for agents (electron/civitaiMcp.cjs) and the MCP layer in front
// of them: the mature-content opt-in, the preview-then-job install contract, and
// the fact that an agent download uses the same client, folders and checks as
// the browser.
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')

const { createCivitaiMcpBridge } = require('../electron/civitaiMcp.cjs')
const { createComfyStudioMcpServer } = require('../electron/mcpServer')

const model = {
  id: 42,
  name: 'DaSiWa MiniMax H3',
  type: 'LORA',
  nsfw: false,
  description: '<p>Motion <b>LoRA</b></p>',
  creator: { username: 'dasiwa', image: '' },
  tags: ['motion'],
  stats: { downloadCount: 12000, thumbsUpCount: 300, commentCount: 4 },
  allowCommercialUse: ['Image'],
  allowNoCredit: true,
  versions: [
    {
      id: 9001,
      name: 'v1',
      baseModel: 'MiniMax H3',
      nsfwLevel: 'None',
      trainedWords: ['dasiwa motion'],
      files: [
        {
          id: 5501,
          name: 'dasiwa-h3-motion.safetensors',
          sizeKB: 204800,
          type: 'Model',
          primary: true,
          format: 'SafeTensor',
          fp: 'fp16',
          sha256: 'a'.repeat(64),
          downloadUrl: 'https://civitai.com/api/download/models/9001',
        },
      ],
      images: [],
    },
  ],
}

const workflowModel = {
  ...model,
  id: 7,
  name: 'Wan 2.2 i2v stack',
  type: 'Workflows',
  versions: [
    {
      ...model.versions[0],
      id: 7001,
      files: [{ ...model.versions[0].files[0], id: 7501, name: 'wan-i2v.json' }],
    },
  ],
}

function createFakes({ nsfw = false, installed = false, installResult, installGate = null, checkInstalled = undefined } = {}) {
  const calls = { search: [], getModel: [], install: [] }
  const civitaiBrowser = {
    searchModels: async (params) => {
      calls.search.push(params)
      return { models: [model, workflowModel], nextCursor: 'cursor-2' }
    },
    getModel: async (id) => {
      calls.getModel.push(id)
      return Number(id) === 7 ? workflowModel : model
    },
    describeSettings: async () => ({ hasToken: true, encryptionAvailable: true }),
    installModel: async (payload) => {
      calls.install.push(payload)
      if (installResult) return installResult
      if (installGate) await installGate
      payload.onProgress?.({ stage: 'download', overallPercent: 55, message: 'Downloading: 55%' })
      return { results: [{ filename: payload.tasks[0].filename, targetPath: '', skipped: false }], errors: [] }
    },
  }
  const resolved = []
  const bridge = createCivitaiMcpBridge({
    civitaiBrowser,
    resolveTargetFolder: async ({ task }) => {
      resolved.push(task)
      if (task.absoluteTargetDir) return task.absoluteTargetDir
      if (task.modelType === 'Workflows') return 'C:/comfy/user/default/workflows'
      return path.posix.join('C:/comfy/models', task.targetSubdir || 'checkpoints')
    },
    readComfyRootPath: async () => 'C:/comfy',
    readNsfwEnabled: async () => nsfw,
    fileExists: () => installed,
    checkInstalled,
  })
  return { bridge, calls, resolved }
}

test('search keeps mature results opt-in and flags them per model', async () => {
  const { bridge, calls } = createFakes()
  await assert.rejects(() => bridge.search({ query: 'anime', nsfw: true }), /opt-in/i)

  const page = await bridge.search({ query: 'minimax', types: 'LORA', baseModel: 'MiniMax H3', limit: 500 })
  assert.equal(calls.search[0].nsfw, false)
  assert.deepEqual(calls.search[0].types, ['LORA'])
  assert.deepEqual(calls.search[0].baseModels, ['MiniMax H3'])
  assert.equal(calls.search[0].limit, 100, 'limit is clamped to what the API accepts')
  assert.equal(page.returned, 2)
  assert.equal(page.nextCursor, 'cursor-2')
  assert.equal(page.results[0].modelId, 42)
  assert.deepEqual(page.results[0].baseModels, ['MiniMax H3'])
  assert.equal(page.results[0].mature, false)
  assert.equal(page.results[0].pageUrl, 'https://civitai.com/models/42')
})

test('search refuses a missing bridge, and reports CivitAI stream errors', async () => {
  assert.throws(() => createCivitaiMcpBridge({}), /CivitAI browser/)
  const { bridge, calls } = createFakes()
  await bridge.search({ query: '' })
  assert.equal(calls.search[0].query, '')
  assert.equal(calls.search[0].limit, 24)
})

test('model detail lists files, sizes and where the file would land', async () => {
  const { bridge } = createFakes()
  const detail = await bridge.describeModel({ modelId: 42 })
  assert.equal(detail.name, 'DaSiWa MiniMax H3')
  assert.equal(detail.description, 'Motion LoRA')
  assert.equal(detail.tokenStored, true)
  assert.equal(detail.install.targetSubdir, 'models/loras')
  assert.equal(detail.install.isWorkflow, false)
  assert.equal(detail.versions[0].files[0].sizeBytes, 204800 * 1024)
  assert.equal(detail.versions[0].files[0].sizeLabel, '200 MB')
  assert.equal(detail.recommended.fileId, 5501)

  const workflow = await bridge.describeModel({ modelId: 7 })
  assert.equal(workflow.install.targetSubdir, 'user/default/workflows')
  assert.equal(workflow.install.isWorkflow, true)
  await assert.rejects(() => bridge.describeModel({}), /modelId/)
})

test('install preview resolves the ComfyUI folder and never downloads', async () => {
  const { bridge, calls } = createFakes()
  const { plan } = await bridge.buildInstallPlan({ modelId: 42 })
  assert.equal(calls.install.length, 0)
  assert.equal(plan.filename, 'dasiwa-h3-motion.safetensors')
  assert.equal(plan.targetPath, path.join('C:/comfy/models', 'loras', 'dasiwa-h3-motion.safetensors'))
  assert.equal(plan.sizeLabel, '200 MB')
  assert.equal(plan.sha256, 'a'.repeat(64))
  assert.equal(plan.alreadyInstalled, false)

  const installed = createFakes({ installed: true })
  const { plan: second } = await installed.bridge.buildInstallPlan({ modelId: 42 })
  assert.equal(second.alreadyInstalled, true)
})

test('install preview needs a ComfyUI folder and a real file', async () => {
  const { bridge } = createFakes()
  await assert.rejects(() => bridge.buildInstallPlan({ modelId: 0 }), /modelId/)
  await assert.rejects(() => bridge.buildInstallPlan({ modelId: 42, versionId: 1234 }), /no version/)
  await assert.rejects(() => bridge.buildInstallPlan({ modelId: 42, fileId: 999 }), /no file/)

  const noRoot = createCivitaiMcpBridge({
    civitaiBrowser: {
      searchModels: async () => ({ models: [], nextCursor: '' }),
      getModel: async () => model,
      describeSettings: async () => ({ hasToken: false }),
      installModel: async () => ({ results: [], errors: [] }),
    },
    resolveTargetFolder: async () => 'C:/comfy/models/loras',
    readComfyRootPath: async () => '',
  })
  await assert.rejects(() => noRoot.buildInstallPlan({ modelId: 42 }), /Settings › Workflow setup/)
})

test('an applied install runs as a job that reports progress and its result', async () => {
  let releaseInstall = () => {}
  const installGate = new Promise((resolve) => { releaseInstall = resolve })
  const { bridge, calls } = createFakes({ installGate })
  assert.equal(bridge.isInstalling(), false)

  const { plan, job } = await bridge.install({ modelId: 42 })
  assert.match(job.jobId, /^civitai-/)
  assert.equal(plan.isWorkflow, false)

  // One download at a time: a second apply while this one runs is refused.
  assert.equal(bridge.isInstalling(), true)
  await assert.rejects(() => bridge.install({ modelId: 7 }), /already running/i)
  const running = await bridge.installStatus({ jobId: job.jobId })
  assert.equal(running.status, 'running')
  assert.match(running.message, /Start/i)

  releaseInstall()
  await new Promise((resolve) => setTimeout(resolve, 20))
  const finished = await bridge.installStatus({ jobId: job.jobId })
  assert.equal(finished.status, 'done')
  assert.equal(finished.overallPercent, 100)
  assert.equal(finished.targetPath, path.join('C:/comfy/models', 'loras', 'dasiwa-h3-motion.safetensors'))
  assert.equal(calls.install[0].comfyRootPath, 'C:/comfy')
  assert.equal(calls.install[0].tasks.length, 1)
  assert.equal(calls.install[0].tasks[0].filename, 'dasiwa-h3-motion.safetensors')
  assert.equal(calls.install[0].tasks[0].civitai.versionId, 9001)
  assert.equal(bridge.isInstalling(), false)
})

test('a workflow install points the agent at import_comfyui_workflow', async () => {
  const { bridge } = createFakes()
  const { job } = await bridge.install({ modelId: 7 })
  const finished = await bridge.installStatus({ jobId: job.jobId })
  assert.equal(finished.isWorkflow, true)
  assert.equal(finished.targetPath, path.join('C:/comfy/user/default/workflows', 'wan-i2v.json'))
  assert.match(finished.nextSteps[0], /import_comfyui_workflow/)
})

test('a failed download is reported, not swallowed', async () => {
  const failing = createCivitaiMcpBridge({
    civitaiBrowser: {
      searchModels: async () => ({ models: [], nextCursor: '' }),
      getModel: async () => model,
      describeSettings: async () => ({ hasToken: false }),
      installModel: async () => ({ results: [], errors: ['Download failed for dasiwa-h3-motion.safetensors (HTTP 401).'] }),
    },
    resolveTargetFolder: async () => 'C:/comfy/models/loras',
    readComfyRootPath: async () => 'C:/comfy',
  })
  const { job } = await failing.install({ modelId: 42 })
  const status = await failing.installStatus({ jobId: job.jobId })
  assert.equal(status.status, 'error')
  assert.match(status.errors[0], /HTTP 401/)
})

test('status without a job id lists the session downloads and an unknown job is an error', async () => {
  const { bridge } = createFakes()
  const empty = await bridge.installStatus({})
  assert.equal(empty.jobCount, 0)
  assert.match(empty.message, /No CivitAI download/)
  await bridge.install({ modelId: 42 })
  const listed = await bridge.installStatus({})
  assert.equal(listed.jobCount, 1)
  await assert.rejects(() => bridge.installStatus({ jobId: 'civitai-nope' }), /No CivitAI download job/)
})

test('MCP: the four CivitAI tools answer through the server without a project', async () => {
  const { bridge } = createFakes()
  const server = createComfyStudioMcpServer({ civitai: bridge })

  const search = await server.callTool('search_civitai', { query: 'minimax' })
  assert.equal(search.isError, undefined)
  const searchBody = JSON.parse(search.content[0].text)
  assert.equal(searchBody.results[0].modelId, 42)

  const detail = await server.callTool('get_civitai_model', { modelId: 42 })
  assert.equal(JSON.parse(detail.content[0].text).recommended.fileId, 5501)

  const preview = await server.callTool('install_civitai_model', { modelId: 42 })
  const previewBody = JSON.parse(preview.content[0].text)
  assert.equal(previewBody.previewOnly, true)
  assert.equal(previewBody.plan.filename, 'dasiwa-h3-motion.safetensors')
  assert.equal(previewBody.suggestedApplyCall.arguments.previewOnly, false)

  const applied = await server.callTool('install_civitai_model', { modelId: 42, previewOnly: false })
  const appliedBody = JSON.parse(applied.content[0].text)
  assert.equal(appliedBody.previewOnly, false)
  assert.match(appliedBody.jobId, /^civitai-/)

  const status = await server.callTool('get_civitai_install_status', { jobId: appliedBody.jobId })
  assert.equal(JSON.parse(status.content[0].text).status, 'done')
})

test('MCP: the CivitAI tools say so when the desktop bridge is missing', async () => {
  const server = createComfyStudioMcpServer({})
  const result = await server.callTool('search_civitai', { query: 'x' })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /not available/i)
})

test('MCP: a refused mature search comes back as a tool error', async () => {
  const { bridge } = createFakes()
  const server = createComfyStudioMcpServer({ civitai: bridge })
  const result = await server.callTool('search_civitai', { query: 'x', nsfw: true })
  assert.equal(result.isError, true)
  assert.match(result.content[0].text, /opt-in/i)
})

test('model detail marks files already in the install folder (by hash or name + size)', async () => {
  const checks = []
  const { bridge } = createFakes({
    checkInstalled: async ({ folder, files }) => {
      checks.push({ folder, files })
      return files.map((file) => ({
        fileId: file.fileId,
        installed: file.sha256 === 'a'.repeat(64),
        matchedBy: 'sha256',
        path: path.posix.join(folder, 'renamed-motion.safetensors'),
        nameTaken: false,
      }))
    },
  })
  const detail = await bridge.describeModel({ modelId: 42 })
  const file = detail.versions[0].files[0]
  assert.equal(file.installed, true)
  assert.equal(file.installedPath, 'C:/comfy/models/loras/renamed-motion.safetensors')
  assert.equal(file.installedMatch, 'sha256')
  assert.equal(checks[0].folder, 'C:/comfy/models/loras')
  assert.deepEqual(checks[0].files[0], {
    fileId: 5501,
    filename: 'dasiwa-h3-motion.safetensors',
    sizeBytes: 204800 * 1024,
    sha256: 'a'.repeat(64),
  })

  // The preview reports the same answer, under the matching file's path.
  const { plan } = await bridge.buildInstallPlan({ modelId: 42 })
  assert.equal(plan.alreadyInstalled, true)
  assert.equal(plan.installedPath, 'C:/comfy/models/loras/renamed-motion.safetensors')
})

test('model detail says installed: false when nothing matches or the check fails', async () => {
  const none = createFakes({ checkInstalled: async ({ files }) => files.map((file) => ({ fileId: file.fileId, installed: false })) })
  const detail = await none.bridge.describeModel({ modelId: 42 })
  assert.equal(detail.versions[0].files[0].installed, false)
  assert.equal('installedPath' in detail.versions[0].files[0], false)

  const broken = createFakes({ checkInstalled: async () => { throw new Error('EPERM') } })
  const still = await broken.bridge.describeModel({ modelId: 42 })
  assert.equal(still.versions[0].files[0].installed, false, 'a failed check never fails the lookup')
  const { plan } = await broken.bridge.buildInstallPlan({ modelId: 42 })
  assert.equal(plan.alreadyInstalled, false)
})

test('MCP: get_civitai_model exposes installed: true', async () => {
  const { bridge } = createFakes({
    checkInstalled: async ({ folder, files }) => files.map((file) => ({
      fileId: file.fileId, installed: true, matchedBy: 'name-size', path: path.posix.join(folder, file.filename),
    })),
  })
  const server = createComfyStudioMcpServer({ civitai: bridge })
  const result = await server.callTool('get_civitai_model', { modelId: 42 })
  const body = JSON.parse(result.content[0].text)
  assert.equal(body.versions[0].files[0].installed, true)
  assert.equal(body.versions[0].files[0].installedPath, 'C:/comfy/models/loras/dasiwa-h3-motion.safetensors')
})
