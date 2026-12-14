'use strict'

// Assistant / MCP tools for "AI Sites" browser jobs (Your browser route):
//   list_ai_sites          read-only: the sites, what each can make, and
//                          whether a browser with the Companion is connected.
//   open_ai_site_job       preview first (default): shows exactly what would be
//                          sent; previewOnly=false makes the job and opens the
//                          site, through the same link.createJob the AI Sites
//                          dialog's companionLink:createJob IPC uses.
//   get_browser_captures   read-only: captures waiting in the inbox and the
//                          ones already in the project's "AI Sites" folder.
//
// Drama Studio never presses Generate on the site; the person does. This is
// the browser route, so it needs no ComfyUI (and no ensureComfyFor guard).
// Kept free of Electron so node tests can drive it with a fake link.

const { JOB_SITES, MAX_REFERENCES, findJobSite } = require('./jobs.cjs')
const { RELEASE_EXTENSION_IDS } = require('./registration.cjs')
const { CompanionLinkError } = require('./handoffs.cjs')

// Same listing as src/config/projectInfo.js COMPANION_STORE_URL (a test keeps them equal).
const COMPANION_STORE_URL = `https://chromewebstore.google.com/detail/${RELEASE_EXTENSION_IDS[0]}`
const AI_SITES_FOLDER = 'AI Sites'
const MAX_CAPTURE_LIMIT = 100

/** Mirrors companionSetupState in src/utils/companionSetup.mjs (a test keeps them equal). */
function companionState(status) {
  if (!status?.supported) return 'unavailable'
  if (!status.listening || !status.registered) return 'link-not-ready'
  if (!Array.isArray(status.paired) || status.paired.length === 0) return 'install'
  return 'ready'
}

const COMPANION_MESSAGES = Object.freeze({
  unavailable: 'AI Sites needs Drama Studio on Windows with Drama Studio Companion in Chrome or Edge.',
  'link-not-ready': 'Drama Studio is still getting the browser link ready. Open Settings › Browser to check it, then try again.',
  install: `No browser with Drama Studio Companion is connected yet. Install Drama Studio Companion from the Chrome Web Store (${COMPANION_STORE_URL}), open it once and allow the browser when Drama Studio asks.`,
  ready: '',
})

// The pipe is taken by another Drama Studio window (linkServer.cjs reports
// EADDRINUSE): waiting cannot help, so say so (as browserLinkStatus.mjs does).
const LINK_IN_USE_MESSAGE = 'Another Drama Studio window has the browser link. Close that window, or send the job from it, then try again here.'

function linkInUse(status) {
  return Boolean(status?.supported) && !status.listening && status.serverError === 'EADDRINUSE'
}

function describeCompanion(status) {
  const state = companionState(status)
  const paired = Array.isArray(status?.paired) ? status.paired : []
  const inUse = state === 'link-not-ready' && linkInUse(status)
  return {
    state,
    ...(inUse ? { reason: 'link-in-use' } : {}),
    ready: state === 'ready',
    connectedBrowsers: paired.map((entry) => entry?.browser || 'Browser'),
    installUrl: state === 'ready' ? undefined : COMPANION_STORE_URL,
    message: inUse ? LINK_IN_USE_MESSAGE : COMPANION_MESSAGES[state] || undefined,
  }
}

function readStatus(link) {
  try {
    return link?.status?.() || null
  } catch {
    return null
  }
}

const text = (value) => (typeof value === 'string' ? value : '')

/** Asset ids → reference files, from the MCP project snapshot. Throws a person-facing error. */
function resolveReferences(ids, assets) {
  if (ids === undefined || ids === null) return []
  if (!Array.isArray(ids)) throw new CompanionLinkError('referenceAssetIds must be a list of project asset ids.')
  if (ids.length > MAX_REFERENCES) throw new CompanionLinkError(`Send ${MAX_REFERENCES} reference files at most.`)
  const byId = new Map((Array.isArray(assets) ? assets : []).map((asset) => [asset?.id, asset]))
  const seen = new Set()
  const references = []
  for (const id of ids) {
    if (typeof id !== 'string' || !id) throw new CompanionLinkError('referenceAssetIds must be a list of project asset ids.')
    if (seen.has(id)) continue
    seen.add(id)
    const asset = byId.get(id)
    if (!asset) throw new CompanionLinkError(`There is no asset "${id}" in the open project. Use get_assets to find picture and clip ids.`)
    if (asset.type !== 'image' && asset.type !== 'video') throw new CompanionLinkError(`"${asset.name || id}" is not a picture or a clip; only those can be sent as references.`)
    if (!asset.absolutePath) throw new CompanionLinkError(`"${asset.name || id}" has no file on disk to send.`)
    references.push({ assetId: id, path: asset.absolutePath, name: String(asset.name || '') })
  }
  return references
}

/**
 * The createJob request for these tool arguments, built the way
 * AiSitesDialog.jsx builds it. Throws a person-facing error.
 */
function buildJobRequest(args = {}, assets = []) {
  const siteId = text(args.siteId).trim()
  const site = findJobSite(siteId)
  if (!site) throw new CompanionLinkError(`Pick one of the listed sites (${JOB_SITES.map((item) => item.id).join(', ')}). Use list_ai_sites to see them.`)
  const kind = text(args.kind).trim() || site.kinds[0]
  if (!site.kinds.includes(kind)) throw new CompanionLinkError(`${site.label} cannot make "${kind}". It makes: ${site.kinds.join(', ')}.`)
  const prompt = text(args.prompt)
  const references = resolveReferences(args.referenceAssetIds, assets)
  let params = {}
  if (kind === 'audio') {
    if (references.length) throw new CompanionLinkError(`${site.label} does not take reference files.`)
    // An explicit songMode wins; lyrics alone mean custom (as the AI Sites dialog reads a request).
    const custom = args.songMode === 'custom' || (args.songMode !== 'simple' && Boolean(text(args.lyrics).trim()))
    if (custom) {
      const instrumental = args.instrumental === true
      params = { custom: true, instrumental, lyrics: instrumental ? '' : text(args.lyrics), title: text(args.title).trim() }
    }
  } else {
    if (args.aspect !== undefined && args.aspect !== null && args.aspect !== '') params.aspect = args.aspect
    if (kind === 'video' && args.durationSeconds !== undefined && args.durationSeconds !== null && args.durationSeconds !== '') {
      params.durationSeconds = args.durationSeconds
    }
  }
  return { site, request: { siteId: site.id, kind, prompt, params, references: references.map(({ path, name }) => ({ path, name })) }, references }
}

function createBrowserJobsMcpBridge({ getLink }) {
  const link = () => (typeof getLink === 'function' ? getLink() : null)

  return {
    listSites() {
      const status = readStatus(link())
      return {
        sites: JOB_SITES.map(({ id, label, url, kinds, group }) => ({ id, label, url, kinds: [...kinds], group })),
        companion: describeCompanion(status),
        howItWorks: 'open_ai_site_job opens the site in the user\'s own browser with the prompt, settings and references filled in by Drama Studio Companion. The user checks it and presses Generate there; Drama Studio never presses it. Results the user sends back with "Send to Drama Studio" land in the project\'s AI Sites folder (see get_browser_captures).',
        kinds: { image: 'picture', video: 'clip', audio: 'song (Suno; songMode custom takes lyrics, title, instrumental)' },
        maxReferences: MAX_REFERENCES,
      }
    },

    /** Preview (default) or open. `assets` is the MCP snapshot's asset list. */
    async openJob(args = {}, { assets = [] } = {}) {
      const current = link()
      if (!current) throw new CompanionLinkError('The browser link is not available. Restart Drama Studio and try again.')
      const previewOnly = args.previewOnly !== false
      const { site, request, references } = buildJobRequest(args, assets)
      // Every check createJob makes (site, kind, prompt, settings, files) without making a job.
      const checked = current.previewJob(request)
      const willSend = {
        site: { id: site.id, label: site.label, url: site.url },
        kind: checked.kind,
        prompt: checked.prompt,
        params: checked.params,
        references: checked.references.map((reference, index) => ({ assetId: references[index]?.assetId, ...reference })),
      }
      const companion = describeCompanion(readStatus(current))
      const applyArguments = { ...args, previewOnly: false }
      if (!companion.ready) {
        return {
          success: false,
          previewOnly,
          needsCompanion: true,
          action: 'open_ai_site_job',
          message: companion.message,
          installUrl: COMPANION_STORE_URL,
          companion,
          willSend,
        }
      }
      if (previewOnly) {
        return {
          previewOnly: true,
          action: 'open_ai_site_job',
          message: `Ready to open ${site.label} in the user's browser with this filled in. Nothing is generated until the user presses Generate on the site; it may use their credits there.`,
          willSend,
          companion,
          suggestedApplyCall: { tool: 'open_ai_site_job', arguments: applyArguments },
        }
      }
      const created = await current.createJob(request)
      return {
        success: true,
        previewOnly: false,
        action: 'open_ai_site_job',
        message: `${created.label} is opening in the user's browser with everything filled in. The user checks it and presses Generate there, then sends the result back with "Send to Drama Studio"; it lands in AI Sites.`,
        jobId: created.jobId,
        siteId: created.siteId,
        label: created.label,
        linkExpiresAt: created.expiresAt,
        willSend,
        pollWith: { tool: 'get_browser_captures', arguments: {} },
      }
    },

    /** Inbox captures waiting for a project, and captures already in the project. */
    getCaptures(args = {}, { assets = [], folders = [], hasProject = false } = {}) {
      const limit = Math.max(1, Math.min(MAX_CAPTURE_LIMIT, Number.isInteger(args.limit) ? args.limit : 20))
      const siteFilter = text(args.siteId).trim().toLowerCase()
      let inbox = []
      try {
        inbox = link()?.listInbox?.()?.captures || []
      } catch {
        inbox = []
      }
      const waiting = inbox
        .filter((record) => !siteFilter || String(record.site || '').toLowerCase() === siteFilter)
        .map((record) => ({
          captureId: record.captureId,
          site: record.site || '',
          name: record.name || '',
          prompt: record.prompt || '',
          mime: record.mime || '',
          bytes: record.bytes || 0,
          jobId: record.jobId || null,
          capturedAt: record.capturedAt || null,
        }))
        .sort((a, b) => String(b.capturedAt).localeCompare(String(a.capturedAt)))
        .slice(0, limit)

      // Folders under "AI Sites" (any depth), and the site folder each asset is in.
      const folderById = new Map((Array.isArray(folders) ? folders : []).map((folder) => [folder?.id, folder]))
      const chainOf = (folderId) => {
        const names = []
        let id = folderId
        for (let guard = 0; id && guard < 32; guard += 1) {
          const folder = folderById.get(id)
          if (!folder) break
          names.unshift(String(folder.name || ''))
          id = folder.parentId || null
        }
        return names
      }
      const inProject = (Array.isArray(assets) ? assets : [])
        .map((asset) => {
          const chain = chainOf(asset?.folderId)
          const inFolder = chain[0]?.trim().toLowerCase() === AI_SITES_FOLDER.toLowerCase()
          const capture = asset?.browserCapture || null
          if (!inFolder && !capture) return null
          return {
            assetId: asset.id,
            name: asset.name || '',
            type: asset.type || '',
            site: capture?.site || '',
            folder: chain.join(' › ') || null,
            prompt: asset.prompt || capture?.prompt || '',
            jobId: capture?.jobId || null,
            capturedAt: capture?.capturedAt || asset.createdAt || asset.imported || null,
          }
        })
        .filter(Boolean)
        .filter((item) => !siteFilter || item.site.toLowerCase() === siteFilter || String(item.folder || '').toLowerCase().includes(siteFilter))
        .sort((a, b) => String(b.capturedAt || '').localeCompare(String(a.capturedAt || '')))
        .slice(0, limit)

      return {
        waitingInInbox: waiting,
        inProject,
        note: waiting.length && !hasProject
          ? 'Captures in the inbox are added to the project\'s AI Sites folder when a project is open.'
          : 'Captures land in the project\'s AI Sites folder, one subfolder per site. Use add_asset_to_timeline to place one in the edit.',
      }
    },
  }
}

module.exports = {
  COMPANION_STORE_URL,
  buildJobRequest,
  companionState,
  createBrowserJobsMcpBridge,
  describeCompanion,
}
