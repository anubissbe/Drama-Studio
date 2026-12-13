'use strict'

// Project archive (electron/projectArchive.cjs) over real temp folders:
// collect external media, rewrite the archived project file only, report
// missing media, cancel cleanly, and round-trip a .zip through yauzl.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { EventEmitter } = require('node:events')
const yauzl = require('yauzl')
const {
  planProjectArchive,
  registerProjectArchiveIpc,
  rewriteProjectForArchive,
  runProjectArchive,
  safeArchiveName,
  uniqueFileName,
} = require('../electron/projectArchive.cjs')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-project-archive-'))
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

let fixtureIndex = 0
function write(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
}

/** A project with in-project media, two external clips (one name clash), a missing file and caches. */
function makeFixture() {
  fixtureIndex += 1
  const base = path.join(tmp, `case-${fixtureIndex}`)
  const projectRoot = path.join(base, 'My Film')
  const outside = path.join(base, 'Footage')
  const otherOutside = path.join(base, 'Other', 'Footage')
  const dest = path.join(base, 'Archives')
  fs.mkdirSync(dest, { recursive: true })

  const inProject = path.join(projectRoot, 'assets', 'video', 'shot 1.mp4')
  const externalA = path.join(outside, 'take #1 100%.mp4')
  const externalB = path.join(otherOutside, 'take #1 100%.mp4') // same name, different file
  const externalImage = path.join(outside, 'poster.png')
  write(inProject, Buffer.alloc(2048, 1))
  write(externalA, Buffer.alloc(4096, 2))
  write(externalB, Buffer.alloc(1024, 3))
  write(externalImage, Buffer.alloc(512, 4))
  write(path.join(projectRoot, 'renders', 'final.mp4'), Buffer.alloc(300, 5))
  write(path.join(projectRoot, 'autosave', 'project-20260101-000000-000.comfystudio'), '{}')
  write(path.join(projectRoot, 'cache', 'proxy_asset_in.mp4'), Buffer.alloc(800, 6))
  write(path.join(projectRoot, 'thumbnails', 'asset_in_sprite.jpg'), Buffer.alloc(100, 7))

  const project = {
    name: 'My Film',
    version: '1.0',
    assets: [
      {
        id: 'asset_in', name: 'shot 1.mp4', type: 'video', isImported: true,
        path: 'assets/video/shot 1.mp4', absolutePath: inProject,
        proxyPath: 'cache/proxy_asset_in.mp4', proxyStatus: 'ready',
        sprite: { spritePath: path.join(projectRoot, 'thumbnails', 'asset_in_sprite.jpg') },
      },
      {
        id: 'asset_ext_a', name: 'take #1 100%.mp4', type: 'video', isImported: true,
        path: externalA, absolutePath: externalA, settings: { sourcePath: externalA, hasAlpha: false },
      },
      { id: 'asset_ext_b', name: 'take #1 100%.mp4', type: 'video', isImported: true, absolutePath: externalB },
      { id: 'asset_ext_a_again', name: 'same file', type: 'video', absolutePath: externalA },
      { id: 'asset_img', name: 'poster.png', type: 'image', url: `file:///${externalImage.replace(/\\/g, '/')}` },
      { id: 'asset_gone', name: 'lost.mov', type: 'video', isImported: true, absolutePath: path.join(outside, 'lost.mov') },
      { id: 'asset_remote', name: 'cloud.mp4', type: 'video', url: 'https://example.com/cloud.mp4' },
    ],
    timelines: [{ id: 'timeline-1', clips: [{ id: 'clip-1', assetId: 'asset_ext_a', renderPath: path.join(projectRoot, 'renders', 'final.mp4') }] }],
  }
  const projectFile = path.join(projectRoot, 'project.comfystudio')
  const projectText = JSON.stringify(project, null, 2)
  write(projectFile, projectText)
  return { base, projectRoot, projectFile, projectText, dest, inProject, externalA, externalB, externalImage }
}

function listFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else out.push(path.relative(root, full).split(path.sep).join('/'))
    }
  }
  walk(root)
  return out.sort()
}

function readZip(zipPath) {
  return new Promise((resolve, reject) => {
    yauzl.open(zipPath, { lazyEntries: true }, (openError, zip) => {
      if (openError) return reject(openError)
      const entries = new Map()
      zip.on('error', reject)
      zip.on('end', () => resolve(entries))
      zip.on('entry', (entry) => {
        if (entry.fileName.endsWith('/')) return zip.readEntry()
        zip.openReadStream(entry, (streamError, stream) => {
          if (streamError) return reject(streamError)
          const chunks = []
          stream.on('data', (chunk) => chunks.push(chunk))
          stream.on('error', reject)
          stream.on('end', () => {
            entries.set(entry.fileName, Buffer.concat(chunks))
            zip.readEntry()
          })
        })
      })
      zip.readEntry()
    })
  })
}

test('helpers: unique names get a suffix, archive names are filesystem-safe', () => {
  const taken = new Set()
  assert.equal(uniqueFileName('a.mp4', taken), 'a.mp4')
  assert.equal(uniqueFileName('A.mp4', taken), 'A_1.mp4')
  assert.equal(uniqueFileName('a.mp4', taken), 'a_2.mp4')
  assert.equal(uniqueFileName('noext', taken), 'noext')
  assert.equal(uniqueFileName('noext', taken), 'noext_1')
  assert.equal(safeArchiveName('My: Film?/2. '), 'My_ Film__2')
  assert.equal(safeArchiveName('...', 'Fallback'), 'Fallback')
})

test('plan: counts files, collects external media once, reports missing, skips caches', async () => {
  const fx = makeFixture()
  const plan = await planProjectArchive({ projectPath: fx.projectRoot })
  const rels = plan.files.map((file) => file.rel).sort()
  assert.deepEqual(rels, ['assets/video/shot 1.mp4', 'autosave/project-20260101-000000-000.comfystudio', 'renders/final.mp4'])
  assert.deepEqual(plan.external.map((entry) => entry.rel), [
    'Media/External/take #1 100%.mp4',
    'Media/External/take #1 100%_1.mp4',
    'Media/External/poster.png',
  ])
  assert.deepEqual(plan.external[0].assetIds, ['asset_ext_a', 'asset_ext_a_again'], 'the same file is collected once')
  assert.equal(plan.missing.length, 1)
  assert.equal(plan.missing[0].id, 'asset_gone')
  assert.equal(plan.totals.fileCount, 3 + 3 + 1)
  assert.ok(plan.totals.totalBytes >= 2048 + 300 + 4096 + 1024 + 512)

  const withCaches = await planProjectArchive({ projectPath: fx.projectRoot, includeCaches: true, collectExternal: false })
  assert.ok(withCaches.files.some((file) => file.rel === 'cache/proxy_asset_in.mp4'))
  assert.ok(withCaches.files.some((file) => file.rel === 'thumbnails/asset_in_sprite.jpg'))
  assert.equal(withCaches.external.length, 0)
  assert.equal(withCaches.notCollected.length, 4)
})

test('plan: refuses folders without a project and damaged project files', async () => {
  const empty = path.join(tmp, 'not-a-project')
  fs.mkdirSync(empty, { recursive: true })
  await assert.rejects(planProjectArchive({ projectPath: empty }), { code: 'NOT_A_PROJECT' })
  write(path.join(empty, 'project.comfystudio'), '{ nope')
  await assert.rejects(planProjectArchive({ projectPath: empty }), { code: 'INVALID_PROJECT' })
  await assert.rejects(planProjectArchive({ projectPath: 'relative/path' }), { code: 'BAD_PROJECT_PATH' })
})

test('folder archive: external media collected, paths rewritten, original untouched', async () => {
  const fx = makeFixture()
  const progress = []
  const plan = await planProjectArchive({ projectPath: fx.projectRoot })
  const result = await runProjectArchive(plan, { format: 'folder', destinationDir: fx.dest, onProgress: (event) => progress.push(event) })

  assert.equal(result.ok, true)
  assert.equal(result.outputPath, path.join(fx.dest, 'My Film'))
  assert.equal(result.collectedCount, 3)
  assert.equal(result.missingCount, 1)
  assert.equal(fs.readFileSync(fx.projectFile, 'utf8'), fx.projectText, 'the original project file is unchanged')
  assert.equal(fs.existsSync(`${result.outputPath}.part`), false)
  assert.equal(progress.at(-1).phase, 'done')
  assert.equal(progress.at(-1).processedBytes, progress.at(-1).totalBytes)

  assert.deepEqual(listFiles(result.outputPath), [
    'Media/External/poster.png',
    'Media/External/take #1 100%.mp4',
    'Media/External/take #1 100%_1.mp4',
    'assets/video/shot 1.mp4',
    'autosave/project-20260101-000000-000.comfystudio',
    'project.comfystudio',
    'renders/final.mp4',
  ])
  assert.deepEqual(fs.readFileSync(path.join(result.outputPath, 'Media', 'External', 'take #1 100%_1.mp4')), fs.readFileSync(fx.externalB))

  const archived = JSON.parse(fs.readFileSync(path.join(result.outputPath, 'project.comfystudio'), 'utf8'))
  const byId = Object.fromEntries(archived.assets.map((asset) => [asset.id, asset]))
  assert.equal(byId.asset_ext_a.path, 'Media/External/take #1 100%.mp4')
  assert.equal(byId.asset_ext_a.absolutePath, path.join(result.outputPath, 'Media', 'External', 'take #1 100%.mp4'))
  assert.equal(byId.asset_ext_a.settings.sourcePath, byId.asset_ext_a.absolutePath)
  assert.equal(byId.asset_ext_a.settings.hasAlpha, false)
  assert.equal(byId.asset_ext_b.path, 'Media/External/take #1 100%_1.mp4')
  assert.equal(byId.asset_ext_a_again.path, 'Media/External/take #1 100%.mp4')
  assert.equal(byId.asset_img.path, 'Media/External/poster.png')
  assert.equal(byId.asset_img.url, null, 'a file: URL to the old location is dropped')
  assert.equal(byId.asset_in.path, 'assets/video/shot 1.mp4')
  assert.equal(byId.asset_in.absolutePath, path.join(result.outputPath, 'assets', 'video', 'shot 1.mp4'))
  assert.equal(byId.asset_in.proxyPath, undefined, 'cache pointers are dropped when caches stay behind')
  assert.equal(byId.asset_in.sprite, undefined)
  assert.equal(byId.asset_gone.absolutePath, path.join(path.dirname(fx.externalA), 'lost.mov'), 'missing media is left as it was')
  assert.equal(byId.asset_remote.url, 'https://example.com/cloud.mp4')
  assert.equal(archived.timelines[0].clips[0].renderPath, path.join(result.outputPath, 'renders', 'final.mp4'), 'other project paths follow the archive')
  for (const asset of archived.assets.filter((item) => item.absolutePath && item.id !== 'asset_gone')) {
    assert.ok(fs.existsSync(asset.absolutePath), `${asset.id} resolves inside the archive`)
  }

  // A second archive of the same project gets its own name.
  const again = await runProjectArchive(await planProjectArchive({ projectPath: fx.projectRoot }), { format: 'folder', destinationDir: fx.dest })
  assert.equal(again.outputPath, path.join(fx.dest, 'My Film (2)'))
})

test('zip archive: round-trips through yauzl and opens with no relinking', async () => {
  const fx = makeFixture()
  const plan = await planProjectArchive({ projectPath: fx.projectRoot, includeCaches: true })
  const result = await runProjectArchive(plan, { format: 'zip', destinationDir: fx.dest })
  assert.equal(result.outputPath, path.join(fx.dest, 'My Film.zip'))
  assert.equal(fs.existsSync(`${result.outputPath}.part`), false)
  assert.equal(fs.readFileSync(fx.projectFile, 'utf8'), fx.projectText)

  const entries = await readZip(result.outputPath)
  assert.deepEqual([...entries.keys()].sort(), [
    'My Film/Media/External/poster.png',
    'My Film/Media/External/take #1 100%.mp4',
    'My Film/Media/External/take #1 100%_1.mp4',
    'My Film/assets/video/shot 1.mp4',
    'My Film/autosave/project-20260101-000000-000.comfystudio',
    'My Film/cache/proxy_asset_in.mp4',
    'My Film/project.comfystudio',
    'My Film/renders/final.mp4',
    'My Film/thumbnails/asset_in_sprite.jpg',
  ])
  assert.deepEqual(entries.get('My Film/Media/External/take #1 100%.mp4'), fs.readFileSync(fx.externalA))

  // Unzip somewhere else and open it the way the app does.
  const unzipRoot = path.join(fx.base, 'Unzipped')
  for (const [name, data] of entries) write(path.join(unzipRoot, ...name.split('/')), data)
  const openedRoot = path.join(unzipRoot, 'My Film')
  const archived = JSON.parse(fs.readFileSync(path.join(openedRoot, 'project.comfystudio'), 'utf8'))
  const { deriveProjectRelativeAbsolutePath, resolveMovedAssetPath } = await import('../src/services/assetRelinkFallback.js')
  const exists = async (candidate) => fs.existsSync(candidate)
  for (const asset of archived.assets) {
    if (['asset_gone', 'asset_remote'].includes(asset.id)) continue
    assert.equal(asset.absolutePath, undefined, `${asset.id}: a zip does not know where it will be unzipped`)
    assert.ok(!path.isAbsolute(asset.path), `${asset.id}: path is project-relative`)
    assert.equal(await resolveMovedAssetPath(asset, openedRoot, exists), null, `${asset.id}: nothing to relink`)
    const resolved = deriveProjectRelativeAbsolutePath(asset, openedRoot)
    assert.ok(fs.existsSync(resolved), `${asset.id}: ${resolved} exists after unzipping`)
  }
  const inProject = archived.assets.find((asset) => asset.id === 'asset_in')
  assert.equal(inProject.proxyPath, 'cache/proxy_asset_in.mp4', 'with caches included the cache pointers stay')
  assert.ok(fs.existsSync(path.join(openedRoot, inProject.proxyPath)))
})

test('a missing media file is reported and does not stop the archive', async () => {
  const fx = makeFixture()
  const plan = await planProjectArchive({ projectPath: fx.projectRoot })
  const result = await runProjectArchive(plan, { format: 'zip', destinationDir: fx.dest })
  assert.equal(result.ok, true)
  assert.deepEqual(result.missing.map((entry) => entry.id), ['asset_gone'])
  assert.ok(fs.statSync(result.outputPath).size > 0)
})

test('cancel leaves no partial output (folder and zip)', async () => {
  for (const format of ['folder', 'zip']) {
    const fx = makeFixture()
    // Enough data that the copy is still running when cancel lands.
    write(path.join(fx.projectRoot, 'assets', 'video', 'big.mp4'), Buffer.alloc(24 * 1024 * 1024, 9))
    const plan = await planProjectArchive({ projectPath: fx.projectRoot })
    const controller = new AbortController()
    let sawProgress = false
    const run = runProjectArchive(plan, {
      format,
      destinationDir: fx.dest,
      signal: controller.signal,
      onProgress: (event) => {
        if (event.processedBytes > 0 && !sawProgress) {
          sawProgress = true
          controller.abort()
        }
      },
    })
    await assert.rejects(run, { code: 'CANCELED' })
    assert.deepEqual(fs.readdirSync(fx.dest), [], `${format}: nothing is left in the destination`)
    assert.equal(fs.readFileSync(fx.projectFile, 'utf8'), fx.projectText)
  }

  const fx = makeFixture()
  const controller = new AbortController()
  controller.abort()
  await assert.rejects(runProjectArchive(await planProjectArchive({ projectPath: fx.projectRoot }), { format: 'zip', destinationDir: fx.dest, signal: controller.signal }), { code: 'CANCELED' })
  assert.deepEqual(fs.readdirSync(fx.dest), [])
})

test('destination must exist and sit outside the project', async () => {
  const fx = makeFixture()
  const plan = await planProjectArchive({ projectPath: fx.projectRoot })
  await assert.rejects(runProjectArchive(plan, { format: 'folder', destinationDir: path.join(fx.projectRoot, 'renders') }), { code: 'BAD_DESTINATION' })
  await assert.rejects(runProjectArchive(plan, { format: 'folder', destinationDir: fx.projectRoot }), { code: 'BAD_DESTINATION' })
  await assert.rejects(runProjectArchive(plan, { format: 'folder', destinationDir: path.join(fx.base, 'nope') }), { code: 'BAD_DESTINATION' })
  await assert.rejects(runProjectArchive(plan, { format: 'rar', destinationDir: fx.dest }), { code: 'BAD_FORMAT' })
})

test('rewrite works on a copy; the plan keeps the original document', async () => {
  const fx = makeFixture()
  const plan = await planProjectArchive({ projectPath: fx.projectRoot })
  const before = JSON.stringify(plan.project)
  rewriteProjectForArchive(plan, { archiveRoot: '' })
  rewriteProjectForArchive(plan, { archiveRoot: path.join(fx.dest, 'X') })
  assert.equal(JSON.stringify(plan.project), before)
})

function fakeIpcMain() {
  const handlers = new Map()
  return { handlers, handle: (channel, fn) => handlers.set(channel, fn) }
}

test('IPC: only the main window may archive; one job at a time; cancel reaches the job', async () => {
  const fx = makeFixture()
  write(path.join(fx.projectRoot, 'assets', 'video', 'big.mp4'), Buffer.alloc(16 * 1024 * 1024, 9))
  const ipc = fakeIpcMain()
  const mainContents = Object.assign(new EventEmitter(), { sent: [], isDestroyed: () => false, send(channel, payload) { this.sent.push([channel, payload]) } })
  registerProjectArchiveIpc({ ipcMain: ipc, getMainWindow: () => ({ webContents: mainContents }) })
  assert.deepEqual([...ipc.handlers.keys()].sort(), ['project:archive', 'project:archive:cancel', 'project:archive:preview'])

  const stranger = { sender: { send() {} } }
  assert.equal((await ipc.handlers.get('project:archive:preview')(stranger, fx.projectRoot)).code, 'NOT_ALLOWED')
  assert.equal((await ipc.handlers.get('project:archive')(stranger, { projectPath: fx.projectRoot })).code, 'NOT_ALLOWED')
  assert.equal((await ipc.handlers.get('project:archive:cancel')(stranger)).code, 'NOT_ALLOWED')

  const fromApp = { sender: mainContents }
  const preview = await ipc.handlers.get('project:archive:preview')(fromApp, fx.projectRoot, { collectExternal: true })
  assert.equal(preview.ok, true)
  assert.equal(preview.summary.externalCount, 3)
  assert.equal(preview.summary.missingCount, 1)
  assert.equal(preview.summary.project, undefined, 'the preview does not ship the project body')

  const running = ipc.handlers.get('project:archive')(fromApp, { projectPath: fx.projectRoot, destinationDir: fx.dest, format: 'zip' })
  const busy = await ipc.handlers.get('project:archive')(fromApp, { projectPath: fx.projectRoot, destinationDir: fx.dest, format: 'zip' })
  assert.equal(busy.code, 'BUSY')
  assert.deepEqual(await ipc.handlers.get('project:archive:cancel')(fromApp), { ok: true, canceled: true })
  const canceled = await running
  assert.equal(canceled.code, 'CANCELED')
  assert.deepEqual(fs.readdirSync(fx.dest), [])

  const done = await ipc.handlers.get('project:archive')(fromApp, { projectPath: fx.projectRoot, destinationDir: fx.dest, format: 'folder' })
  assert.equal(done.ok, true)
  assert.ok(mainContents.sent.some(([channel, payload]) => channel === 'project:archive:progress' && payload.phase === 'done'))
  assert.equal((await ipc.handlers.get('project:archive')(fromApp, { projectPath: fx.projectRoot, destinationDir: 'relative', format: 'folder' })).code, 'BAD_DESTINATION')
})
