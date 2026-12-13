'use strict'

/**
 * CivitAI tools for agents (main process).
 *
 * The MCP server and the built-in assistant both reach CivitAI through here so
 * they search, preview and install exactly what the browser does: the same
 * token, the same folder mapping (extra_model_paths aware), the same rebuilt
 * download URL, SHA-256 check and Range resume. The only new promise is that a
 * download started by an agent is tracked as a job, because a multi-GB fetch
 * cannot answer inside one tool call.
 *
 * Nothing here bypasses a product rule:
 *  - mature results stay opt-in: `nsfw: true` is refused unless the user turned
 *    the NSFW toggle on in Settings, and every search result is flagged;
 *  - installs need a ComfyUI folder, and never overwrite an existing file;
 *  - an install returns a job id immediately; get_civitai_install_status polls.
 *
 * Pure helpers live in src/utils/civitaiModels.mjs and are shared with the UI.
 */

const crypto = require('crypto')
const path = require('path')

const DEFAULT_SEARCH_LIMIT = 24
const MAX_SEARCH_LIMIT = 100
const JOB_HISTORY_LIMIT = 10
const DESCRIPTION_LIMIT = 900
const NSFW_OFF_MESSAGE =
  'Mature CivitAI results are opt-in. Turn on the NSFW toggle in the CivitAI browser (Generate › My Workflows › Browse CivitAI, or Settings › CivitAI) and ask again.'

let sharedHelpers = null
const loadHelpers = () => {
  if (!sharedHelpers) sharedHelpers = import('../src/utils/civitaiModels.mjs')
  return sharedHelpers
}

const asList = (value) => {
  if (value === undefined || value === null || value === '') return []
  const list = Array.isArray(value) ? value : String(value).split(',')
  return list.map((entry) => String(entry || '').trim()).filter(Boolean)
}

const asPositiveInt = (value) => {
  const parsed = Number(value)
  return Number.isInteger(parsed) && parsed > 0 ? parsed : 0
}

const clampLimit = (value, fallback, min, max) => {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

const truncate = (value, limit) => {
  const text = String(value || '')
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}

/**
 * @param {object} deps
 * @param {object} deps.civitaiBrowser createCivitaiBrowser() instance
 * @param {(input: { comfyRootPath: string, task: object }) => Promise<string>} deps.resolveTargetFolder
 * @param {() => Promise<string>} deps.readComfyRootPath configured ComfyUI root
 * @param {() => Promise<boolean>} deps.readNsfwEnabled the user's NSFW opt-in
 * @param {(targetPath: string) => boolean} deps.fileExists
 * @param {(input: { folder: string, files: object[] }) => Promise<object[]>} [deps.checkInstalled]
 *   per-file "already in that folder" answers (same SHA-256, or same name + size)
 * @param {() => number} [deps.now]
 * @param {() => string} [deps.makeId]
 */
function createCivitaiMcpBridge({
  civitaiBrowser = null,
  resolveTargetFolder = null,
  readComfyRootPath = async () => '',
  readNsfwEnabled = async () => false,
  fileExists = () => false,
  checkInstalled = null,
  now = () => Date.now(),
  makeId = () => crypto.randomUUID(),
} = {}) {
  if (!civitaiBrowser) throw new Error('createCivitaiMcpBridge needs the CivitAI browser.')
  if (typeof resolveTargetFolder !== 'function') throw new Error('createCivitaiMcpBridge needs resolveTargetFolder.')

  const jobs = new Map()
  let runningJobId = ''

  const pruneJobs = () => {
    if (jobs.size <= JOB_HISTORY_LIMIT) return
    const finished = [...jobs.values()]
      .filter((job) => job.jobId !== runningJobId)
      .sort((a, b) => a.startedAtMs - b.startedAtMs)
    for (const job of finished) {
      if (jobs.size <= JOB_HISTORY_LIMIT) break
      jobs.delete(job.jobId)
    }
  }

  /**
   * Which files of `model` are already in the folder an install would use.
   * Map of fileId → answer; empty when no ComfyUI folder is set or the check
   * fails — "installed" is a convenience, never a reason to fail a lookup.
   */
  const installedFilesOf = async (model, files, helpers) => {
    const answers = new Map()
    if (typeof checkInstalled !== 'function' || !files.length) return answers
    try {
      const comfyRootPath = String((await readComfyRootPath()) || '').trim()
      if (!comfyRootPath) return answers
      const folder = await resolveTargetFolder({
        comfyRootPath,
        task: { modelType: model.type, targetSubdir: helpers.civitaiTargetSubdir(model.type), absoluteTargetDir: '' },
      })
      if (!folder) return answers
      const results = await checkInstalled({
        folder,
        files: files.map((file) => ({
          fileId: file.id,
          filename: file.name,
          sizeBytes: helpers.civitaiSizeBytes(file.sizeKB),
          sha256: file.sha256,
        })),
      })
      for (const result of Array.isArray(results) ? results : []) {
        if (result?.fileId) answers.set(result.fileId, result)
      }
    } catch {
      // Leave every file unmarked.
    }
    return answers
  }

  const summariseModel = (model, { nsfwEnabled, helpers }) => {
    const baseModels = []
    for (const version of model.versions || []) {
      if (version.baseModel && !baseModels.includes(version.baseModel)) baseModels.push(version.baseModel)
    }
    return {
      modelId: model.id,
      name: model.name,
      type: model.type,
      creator: model.creator?.username || '',
      baseModels,
      mature: helpers.shouldFlagCivitaiCard(model, { nsfwEnabled }),
      nsfwLevel: helpers.civitaiNsfwLevel(model),
      downloads: model.stats?.downloadCount || 0,
      thumbsUp: model.stats?.thumbsUpCount || 0,
      versions: (model.versions || []).map((version) => ({
        versionId: version.id,
        name: version.name,
        baseModel: version.baseModel,
        fileCount: (version.files || []).length,
      })),
      pageUrl: `${helpers.CIVITAI_WEB_ORIGIN}/models/${model.id}`,
    }
  }

  /** Search models, LoRAs, checkpoints, upscalers and ComfyUI workflows. */
  const search = async (params = {}) => {
    const helpers = await loadHelpers()
    const nsfwEnabled = (await readNsfwEnabled()) === true
    const wantsMature = params.nsfw === true
    if (wantsMature && !nsfwEnabled) throw new Error(NSFW_OFF_MESSAGE)

    const types = asList(params.types ?? params.type)
    const baseModels = asList(params.baseModels ?? params.baseModel)
    const limit = clampLimit(params.limit ?? params.perPage, DEFAULT_SEARCH_LIMIT, 1, MAX_SEARCH_LIMIT)
    const query = String(params.query || params.search || '').trim()

    const page = await civitaiBrowser.searchModels({
      query,
      types,
      baseModels,
      sort: params.sort,
      period: params.period,
      nsfw: wantsMature,
      cursor: params.cursor,
      page: params.page,
      limit,
    })
    const results = (page.models || []).map((model) => summariseModel(model, { nsfwEnabled, helpers }))
    return {
      query,
      types,
      baseModels,
      nsfw: wantsMature,
      returned: results.length,
      nextCursor: page.nextCursor || '',
      results,
      note: results.length
        ? 'Pass modelId to get_civitai_model for versions, files and the install target.'
        : 'No models matched. CivitAI type and base-model names are case-sensitive; try broader filters.',
    }
  }

  /** Versions, files, sizes and the folder an install would use. */
  const describeModel = async (params = {}) => {
    const helpers = await loadHelpers()
    const modelId = asPositiveInt(params.modelId ?? params.modelID ?? params.id)
    if (!modelId) throw new Error('Provide a modelId from search_civitai.')
    const model = await civitaiBrowser.getModel(modelId)
    if (!model?.id) throw new Error(`CivitAI has no model ${modelId}.`)
    const nsfwEnabled = (await readNsfwEnabled()) === true
    const version = helpers.civitaiVersionOf(model, params.versionId)
    const targetSubdir = helpers.civitaiTargetSubdir(model.type)
    const isWorkflow = helpers.isCivitaiWorkflowType(model.type)
    const settings = await civitaiBrowser.describeSettings().catch(() => ({}))
    const installed = await installedFilesOf(
      model,
      (model.versions || []).flatMap((entry) => entry.files || []),
      helpers,
    )

    return {
      ...summariseModel(model, { nsfwEnabled, helpers }),
      description: truncate(helpers.civitaiHtmlToText(model.description), DESCRIPTION_LIMIT),
      tags: model.tags || [],
      allowCommercialUse: model.allowCommercialUse || [],
      allowNoCredit: model.allowNoCredit === true,
      tokenStored: settings?.hasToken === true,
      versions: (model.versions || []).map((entry) => ({
        versionId: entry.id,
        name: entry.name,
        baseModel: entry.baseModel,
        nsfwLevel: entry.nsfwLevel,
        trainedWords: entry.trainedWords || [],
        files: (entry.files || []).map((file) => ({
          fileId: file.id,
          name: file.name,
          sizeBytes: helpers.civitaiSizeBytes(file.sizeKB),
          sizeLabel: helpers.formatCivitaiSize(helpers.civitaiSizeBytes(file.sizeKB)),
          format: file.format,
          precision: file.fp,
          primary: file.primary === true,
          sha256: file.sha256,
          virusScan: file.virusScan,
          installed: installed.get(file.id)?.installed === true,
          ...(installed.get(file.id)?.installed
            ? { installedPath: installed.get(file.id).path, installedMatch: installed.get(file.id).matchedBy }
            : {}),
        })),
      })),
      recommended: version
        ? {
          versionId: version.id,
          versionName: version.name,
          fileId: (helpers.primaryCivitaiFile(version) || {}).id || 0,
          filename: (helpers.primaryCivitaiFile(version) || {}).name || '',
        }
        : null,
      install: {
        targetSubdir: isWorkflow ? helpers.CIVITAI_WORKFLOWS_SUBDIR : (targetSubdir ? `models/${targetSubdir}` : 'models root'),
        isWorkflow,
        note: isWorkflow
          ? 'A workflow file: after installing, import it with import_comfyui_workflow using its targetPath.'
          : 'ComfyUI workflows reference this file by name; check the size before downloading.',
      },
    }
  }

  /** Everything an install would do, resolved without downloading a byte. */
  const buildInstallPlan = async (params = {}) => {
    const helpers = await loadHelpers()
    const modelId = asPositiveInt(params.modelId ?? params.modelID ?? params.id)
    if (!modelId) throw new Error('Provide a modelId from search_civitai.')

    const model = await civitaiBrowser.getModel(modelId)
    if (!model?.id) throw new Error(`CivitAI has no model ${modelId}.`)
    const version = helpers.civitaiVersionOf(model, params.versionId)
    if (!version?.id) throw new Error('That CivitAI model has no downloadable version.')
    const versionId = asPositiveInt(params.versionId)
    if (versionId && version.id !== versionId) throw new Error(`CivitAI model ${modelId} has no version ${versionId}.`)

    const wantedFileId = asPositiveInt(params.fileId)
    const file = wantedFileId
      ? (version.files || []).find((entry) => entry.id === wantedFileId)
      : helpers.primaryCivitaiFile(version)
    if (wantedFileId && !file) throw new Error(`Version ${version.id} has no file ${wantedFileId}.`)
    if (!file?.id) throw new Error('That CivitAI version has no downloadable file.')

    const absoluteTargetDir = String(params.absoluteTargetDir || '').trim()
    const targetSubdir = String(params.targetSubdir || '').trim() || helpers.civitaiTargetSubdir(model.type)
    const task = helpers.buildCivitaiInstallTask({
      model,
      version,
      file,
      targetSubdir,
      absoluteTargetDir,
    })

    const comfyRootPath = String((await readComfyRootPath()) || '').trim()
    if (!comfyRootPath && !absoluteTargetDir) {
      throw new Error('Choose your ComfyUI folder in Drama Studio Settings › Workflow setup first.')
    }

    const folder = await resolveTargetFolder({ comfyRootPath, task })
    if (!folder) throw new Error('Could not work out where to save this CivitAI file.')
    const targetPath = path.join(folder, task.filename)
    const isWorkflow = helpers.isCivitaiWorkflowType(model.type)
    const settings = await civitaiBrowser.describeSettings().catch(() => ({}))
    const installedCheck = absoluteTargetDir
      ? null
      : (await installedFilesOf(model, [file], helpers)).get(file.id) || null
    const installedByMatch = installedCheck?.installed === true

    const plan = {
      modelId: model.id,
      modelName: model.name,
      modelType: model.type,
      mature: model.nsfw === true,
      versionId: version.id,
      versionName: version.name,
      baseModel: version.baseModel,
      fileId: file.id,
      filename: task.filename,
      sizeBytes: task.sizeBytes,
      sizeLabel: helpers.formatCivitaiSize(task.sizeBytes),
      sha256: task.sha256,
      targetSubdir,
      targetPath,
      isWorkflow,
      alreadyInstalled: fileExists(targetPath) === true || installedByMatch,
      installedPath: installedByMatch ? installedCheck.path : (fileExists(targetPath) === true ? targetPath : ''),
      tokenStored: settings?.hasToken === true,
      pageUrl: `${helpers.CIVITAI_WEB_ORIGIN}/models/${model.id}`,
    }

    return { plan, execution: { task, comfyRootPath, plan } }
  }

  const jobSummary = (job, helpers) => ({
    jobId: job.jobId,
    status: job.status,
    stage: job.stage,
    overallPercent: job.overallPercent,
    message: job.message,
    modelId: job.modelId,
    modelName: job.modelName,
    filename: job.filename,
    targetPath: job.targetPath,
    sizeLabel: job.sizeLabel,
    isWorkflow: job.isWorkflow,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt || '',
    errors: job.errors,
    nextSteps: job.status === 'done' && job.isWorkflow
      ? [`Import and run the installed workflow: import_comfyui_workflow { "filePath": "${job.targetPath}" } — preview first, then install_workflow_setup for its dependencies.`]
      : [],
  })

  /** Start the download and return at once; the job reports the outcome. */
  const startInstall = ({ task, comfyRootPath, plan }) => {
    if (runningJobId) {
      throw new Error(`A CivitAI download is already running (${runningJobId}). Poll get_civitai_install_status and try again when it finishes.`)
    }
    const jobId = `civitai-${String(makeId()).replace(/[^A-Za-z0-9]/g, '').slice(0, 10)}`
    const job = {
      jobId,
      status: 'running',
      stage: 'install',
      overallPercent: 0,
      message: 'Starting CivitAI download…',
      modelId: plan.modelId,
      modelName: plan.modelName,
      filename: plan.filename,
      targetPath: plan.targetPath,
      sizeLabel: plan.sizeLabel,
      isWorkflow: plan.isWorkflow === true,
      startedAt: new Date(now()).toISOString(),
      startedAtMs: now(),
      finishedAt: '',
      errors: [],
    }
    jobs.set(jobId, job)
    runningJobId = jobId
    pruneJobs()

    void (async () => {
      try {
        const result = await civitaiBrowser.installModel({
          comfyRootPath,
          tasks: [task],
          onProgress: (event) => {
            if (!event) return
            if (event.stage) job.stage = event.stage
            if (event.message) job.message = event.message
            const percent = Number(event.overallPercent)
            if (Number.isFinite(percent)) job.overallPercent = Math.max(0, Math.min(100, Math.round(percent)))
          },
        })
        const errors = Array.isArray(result?.errors) ? result.errors : []
        const results = Array.isArray(result?.results) ? result.results : []
        job.errors = errors
        job.skipped = results[0]?.skipped === true
        if (errors.length) {
          job.status = results.length ? 'partial' : 'error'
          job.message = errors[0]
        } else if (job.skipped) {
          job.status = 'done'
          job.overallPercent = 100
          job.message = `${job.filename}: already in place, nothing downloaded.`
        } else {
          job.status = 'done'
          job.overallPercent = 100
          job.message = results[0]?.targetPath
            ? `${job.filename}: saved to ${results[0].targetPath}`
            : `${job.filename}: saved.`
        }
        if (results[0]?.targetPath) job.targetPath = results[0].targetPath
      } catch (error) {
        job.status = 'error'
        job.errors = [error?.message || String(error)]
        job.message = job.errors[0]
      } finally {
        job.finishedAt = new Date(now()).toISOString()
        if (runningJobId === jobId) runningJobId = ''
      }
    })()

    return job
  }

  /** Preview + start in one call, the way a MCP apply request arrives. */
  const install = async (params = {}) => {
    const { plan, execution } = await buildInstallPlan(params)
    const job = startInstall(execution)
    return { plan, job }
  }

  const installStatus = async (params = {}) => {
    const helpers = await loadHelpers()
    const jobId = String(params.jobId || '').trim()
    if (!jobId) {
      const list = [...jobs.values()]
        .sort((a, b) => b.startedAtMs - a.startedAtMs)
        .slice(0, JOB_HISTORY_LIMIT)
        .map((job) => jobSummary(job, helpers))
      return {
        jobCount: list.length,
        runningJobId,
        jobs: list,
        message: list.length ? undefined : 'No CivitAI download has been started in this app session.',
      }
    }
    const job = jobs.get(jobId)
    if (!job) throw new Error(`No CivitAI download job ${jobId} in this app session.`)
    return jobSummary(job, helpers)
  }

  return {
    buildInstallPlan,
    describeModel,
    install,
    installStatus,
    isInstalling: () => Boolean(runningJobId),
    search,
  }
}

module.exports = { createCivitaiMcpBridge }
