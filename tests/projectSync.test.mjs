import test from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { EventEmitter } from 'node:events'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
const {
  classifySync,
  createProjectSync,
  listBackups,
  projectContentHash,
  registerProjectSyncIpc,
  remapProjectPaths,
  restoreBackup,
  SYNC_ROOT_DIRNAME,
} = require('../electron/projectSync.cjs')

const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'ds-project-sync-'))
const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'))

async function makeProject(parent, name, data = {}) {
  const dir = path.join(parent, name)
  await fs.mkdir(path.join(dir, 'assets', 'video'), { recursive: true })
  await fs.mkdir(path.join(dir, 'cache'), { recursive: true })
  await fs.mkdir(path.join(dir, 'autosave'), { recursive: true })
  await fs.writeFile(path.join(dir, 'assets', 'video', 'clip.mp4'), 'video-bytes')
  await fs.writeFile(path.join(dir, 'cache', 'big.bin'), 'cache-bytes')
  const project = {
    name,
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-01T10:00:00.000Z',
    assets: [{ id: 'a1', path: 'assets/video/clip.mp4', absolutePath: path.join(dir, 'assets', 'video', 'clip.mp4') }],
    timelines: [{ id: 't1', clips: [] }],
    ...data,
  }
  await fs.writeFile(path.join(dir, 'project.comfystudio'), JSON.stringify(project, null, 2))
  return dir
}

async function editProject(dir, change) {
  const file = path.join(dir, 'project.comfystudio')
  const data = await readJson(file)
  await fs.writeFile(file, JSON.stringify(change(data), null, 2))
}

async function twoMachines() {
  const root = await tempDir()
  const syncDir = path.join(root, 'OneDrive')
  await fs.mkdir(syncDir)
  const machines = {}
  for (const name of ['DESK', 'LAPTOP']) {
    const projectsDir = path.join(root, name, 'Projects')
    await fs.mkdir(projectsDir, { recursive: true })
    const sync = createProjectSync({ stateFile: path.join(root, name, 'sync-state.json'), machineName: name })
    await sync.setSyncFolder(syncDir)
    machines[name] = { projectsDir, sync }
  }
  return { root, syncDir, ...machines }
}

// --- classification --------------------------------------------------------

test('classifySync: which side changed since the last sync', () => {
  const a = { modified: '2026-01-01T10:00:00.000Z', contentHash: 'a' }
  const b = { modified: '2026-01-02T10:00:00.000Z', contentHash: 'b' }
  const c = { modified: '2026-01-03T10:00:00.000Z', contentHash: 'c' }
  assert.equal(classifySync({ local: a, remote: null }), 'local-only')
  assert.equal(classifySync({ local: null, remote: a }), 'remote-only')
  assert.equal(classifySync({ local: a, remote: { ...a, modified: 'x' } }), 'in-sync', 'same content')
  assert.equal(classifySync({ local: a, remote: b, last: a }), 'remote-newer')
  assert.equal(classifySync({ local: b, remote: a, last: a }), 'local-newer')
  assert.equal(classifySync({ local: b, remote: c, last: a }), 'conflict')
  assert.equal(classifySync({ local: a, remote: b, last: null }), 'conflict', 'never synced here: ask')
  // Without hashes, the modified time decides.
  assert.equal(classifySync({ local: { modified: 'm1' }, remote: { modified: 'm2' }, last: { modified: 'm1' } }), 'remote-newer')
})

test('the content hash ignores what every save rewrites', () => {
  const base = { name: 'P', modified: '1', thumbnail: 'x', timelines: [{ id: 't', modified: '1', clips: [1] }] }
  const resaved = { ...base, modified: '2', thumbnail: 'y', timelines: [{ id: 't', modified: '2', clips: [1] }] }
  const edited = { ...base, timelines: [{ id: 't', modified: '1', clips: [1, 2] }] }
  assert.equal(projectContentHash(base), projectContentHash(resaved))
  assert.notEqual(projectContentHash(base), projectContentHash(edited))
})

test('remapProjectPaths moves paths inside the old root only', () => {
  const data = { a: 'C:\\Old\\P\\assets\\x.mp4', b: 'D:\\Elsewhere\\y.mp4', c: ['C:/Old/P/renders/z.mp4'], d: 3 }
  const out = remapProjectPaths(data, 'C:\\Old\\P', 'E:\\New\\P')
  assert.equal(out.a, 'E:\\New\\P\\assets\\x.mp4')
  assert.equal(out.b, 'D:\\Elsewhere\\y.mp4')
  assert.equal(out.c[0], 'E:\\New\\P\\renders\\z.mp4')
  assert.equal(out.d, 3)
})

test('remapProjectPaths also moves file:// URLs (posters) inside the old root', () => {
  const data = {
    poster: { url: 'file:///C:/Old/My%20P/thumbnails/a_poster.jpg', posterPath: 'C:\\Old\\My P\\thumbnails\\a_poster.jpg' },
    other: 'file:///D:/Elsewhere/y%20z.jpg',
    hostForm: 'file://localhost/C:/Old/My%20P/x%23y.png?v=2',
    web: 'https://example.com/C:/Old/My%20P/a.jpg',
  }
  const out = remapProjectPaths(data, 'C:\\Old\\My P', 'E:\\New Place\\P')
  assert.equal(out.poster.url, 'file:///E:/New%20Place/P/thumbnails/a_poster.jpg')
  assert.equal(out.poster.posterPath, 'E:\\New Place\\P\\thumbnails\\a_poster.jpg')
  assert.equal(out.other, 'file:///D:/Elsewhere/y%20z.jpg', 'URLs outside the project stay')
  assert.equal(out.hostForm, 'file:///E:/New%20Place/P/x%23y.png?v=2')
  assert.equal(out.web, data.web)
  // POSIX roots too.
  assert.equal(remapProjectPaths('file:///home/a/My%20P/t.jpg', '/home/a/My P', '/home/b/P'), 'file:///home/b/P/t.jpg')
})

// --- backups ---------------------------------------------------------------

test('lists backups newest first with time and size, and restores a copy', async () => {
  const parent = await tempDir()
  const dir = await makeProject(parent, 'Short')
  const autosave = path.join(dir, 'autosave')
  await fs.writeFile(path.join(autosave, 'project-20260101-090000-000.comfystudio'), JSON.stringify({ name: 'Short', modified: '2026-01-01T09:00:00.000Z', projectId: 'id-1', v: 'old' }))
  await fs.writeFile(path.join(autosave, 'project-20260101-095000-000.comfystudio'), JSON.stringify({ name: 'Short', modified: '2026-01-01T09:50:00.000Z', v: 'newer' }))
  await fs.utimes(path.join(autosave, 'project-20260101-090000-000.comfystudio'), new Date('2026-01-01T09:00:00Z'), new Date('2026-01-01T09:00:00Z'))
  await fs.writeFile(path.join(autosave, 'notes.txt'), 'ignored')

  const backups = await listBackups(dir)
  assert.equal(backups.length, 2)
  assert.equal(backups[0].name, 'project-20260101-095000-000.comfystudio')
  assert.ok(backups[0].size > 0)
  assert.ok(Date.parse(backups[0].modified))

  const copy = await restoreBackup({ projectDir: dir, backupName: 'project-20260101-090000-000.comfystudio', mode: 'copy', now: new Date('2026-02-01T00:00:00Z') })
  assert.notEqual(copy.path, dir)
  assert.equal(path.dirname(copy.path), parent)
  const restored = await readJson(path.join(copy.path, 'project.comfystudio'))
  assert.equal(restored.v, 'old')
  assert.equal(restored.name, path.basename(copy.path))
  assert.equal(restored.projectId, undefined, 'a copy is a new project for sync')
  assert.equal(await fs.readFile(path.join(copy.path, 'assets', 'video', 'clip.mp4'), 'utf8'), 'video-bytes')
  const original = await readJson(path.join(dir, 'project.comfystudio'))
  assert.equal(original.name, 'Short', 'the original is untouched')
})

test('restoring over the project keeps the current file as a backup first', async () => {
  const parent = await tempDir()
  const dir = await makeProject(parent, 'Short', { v: 'current' })
  const backupName = 'project-20260101-090000-000.comfystudio'
  await fs.writeFile(path.join(dir, 'autosave', backupName), JSON.stringify({ name: 'Short', v: 'old' }))

  const result = await restoreBackup({ projectDir: dir, backupName, mode: 'replace', now: new Date('2026-02-01T12:00:00') })
  assert.equal((await readJson(path.join(dir, 'project.comfystudio'))).v, 'old')
  assert.ok(result.checkpoint)
  const checkpoint = await readJson(path.join(dir, 'autosave', result.checkpoint))
  assert.equal(checkpoint.v, 'current')
})

test('restore refuses names that are not backups', async () => {
  const parent = await tempDir()
  const dir = await makeProject(parent, 'Short')
  for (const backupName of ['../project.comfystudio', 'project.comfystudio', 'autosave/../../x.comfystudio']) {
    await assert.rejects(restoreBackup({ projectDir: dir, backupName, mode: 'replace' }), { code: 'BAD_INPUT' })
  }
})

// --- sync between two machines ---------------------------------------------

test('send on one machine, get on the other, then a newer send flows back', async () => {
  const { syncDir, DESK, LAPTOP } = await twoMachines()
  const deskDir = await makeProject(DESK.projectsDir, 'Trailer', { projectId: 'proj-1' })

  const sent = await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })
  assert.equal(sent.action, 'sent')
  const [syncFolder] = await fs.readdir(path.join(syncDir, SYNC_ROOT_DIRNAME))
  const manifest = await readJson(path.join(syncDir, SYNC_ROOT_DIRNAME, syncFolder, 'drama-sync.json'))
  assert.equal(manifest.projectId, 'proj-1')
  assert.equal(manifest.machine, 'DESK')
  assert.equal(manifest.modified, '2026-01-01T10:00:00.000Z')
  await assert.rejects(fs.access(path.join(syncDir, SYNC_ROOT_DIRNAME, syncFolder, 'project', 'cache')), 'cache is not sent')

  const listed = await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir })
  assert.equal(listed.length, 1)
  assert.equal(listed[0].status, 'remote-only')
  assert.equal(listed[0].machine, 'DESK')

  const got = await LAPTOP.sync.getProject({ folder: listed[0].folder, projectsDir: LAPTOP.projectsDir })
  assert.equal(got.action, 'imported')
  const laptopDir = got.path
  assert.equal(path.dirname(laptopDir), LAPTOP.projectsDir)
  const laptopProject = await readJson(path.join(laptopDir, 'project.comfystudio'))
  assert.equal(laptopProject.projectId, 'proj-1')
  assert.equal(laptopProject.assets[0].absolutePath, path.join(laptopDir, 'assets', 'video', 'clip.mp4'), 'paths point at the new folder')
  assert.equal(await fs.readFile(path.join(laptopDir, 'assets', 'video', 'clip.mp4'), 'utf8'), 'video-bytes')

  // A re-save without edits is not a change.
  await editProject(laptopDir, (data) => ({ ...data, modified: '2026-01-01T11:00:00.000Z' }))
  assert.equal((await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir }))[0].status, 'in-sync')

  // The laptop edits and sends; the desk only has to take it.
  await editProject(laptopDir, (data) => ({ ...data, modified: '2026-01-02T10:00:00.000Z', timelines: [{ id: 't1', clips: ['new'] }] }))
  assert.equal((await LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir })).action, 'sent')
  const deskView = await DESK.sync.listSyncFolder({ projectsDir: DESK.projectsDir })
  assert.equal(deskView[0].status, 'remote-newer')
  assert.equal(deskView[0].localPath, deskDir)

  const taken = await DESK.sync.getProject({ folder: deskView[0].folder, projectsDir: DESK.projectsDir })
  assert.equal(taken.action, 'replaced')
  assert.ok(taken.checkpoint, 'the replaced version is kept as a backup')
  const deskProject = await readJson(path.join(deskDir, 'project.comfystudio'))
  assert.deepEqual(deskProject.timelines[0].clips, ['new'])
  assert.equal(deskProject.assets[0].absolutePath, path.join(deskDir, 'assets', 'video', 'clip.mp4'))
  const checkpoint = await readJson(path.join(deskDir, 'autosave', taken.checkpoint))
  assert.deepEqual(checkpoint.timelines[0].clips, [])
})

test('a project got on another PC has its poster file:// URLs pointed at the new copy', async () => {
  const { DESK, LAPTOP } = await twoMachines()
  const deskDir = await makeProject(DESK.projectsDir, 'From Tpl Media', { projectId: 'proj-poster' })
  const posterPath = path.join(deskDir, 'thumbnails', 'a1_poster.jpg')
  await fs.mkdir(path.dirname(posterPath), { recursive: true })
  await fs.writeFile(posterPath, 'jpg')
  await editProject(deskDir, (data) => ({
    ...data,
    assets: data.assets.map((asset) => ({ ...asset, poster: { url: pathToFileURL(posterPath).href, posterPath } })),
  }))
  await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })
  const [entry] = await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir })
  const got = await LAPTOP.sync.getProject({ folder: entry.folder, projectsDir: LAPTOP.projectsDir })
  const laptopProject = await readJson(path.join(got.path, 'project.comfystudio'))
  const laptopPoster = path.join(got.path, 'thumbnails', 'a1_poster.jpg')
  assert.equal(laptopProject.assets[0].poster.posterPath, laptopPoster)
  assert.equal(laptopProject.assets[0].poster.url, pathToFileURL(laptopPoster).href)
  assert.equal(fileURLToPath(laptopProject.assets[0].poster.url), laptopPoster)
  assert.equal(await fs.readFile(fileURLToPath(laptopProject.assets[0].poster.url), 'utf8'), 'jpg')
  // The moved URL does not count as an edit.
  assert.equal((await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir }))[0].status, 'in-sync')
})

test('sending over a newer remote asks first instead of overwriting', async () => {
  const { DESK, LAPTOP } = await twoMachines()
  const deskDir = await makeProject(DESK.projectsDir, 'Trailer', { projectId: 'proj-2' })
  await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })
  const [entry] = await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir })
  const { path: laptopDir } = await LAPTOP.sync.getProject({ folder: entry.folder, projectsDir: LAPTOP.projectsDir })
  await editProject(laptopDir, (data) => ({ ...data, modified: '2026-01-05T00:00:00.000Z', v: 'laptop' }))
  await LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir })

  await assert.rejects(DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir }), (error) => {
    assert.equal(error.code, 'CONFLICT')
    assert.equal(error.status, 'remote-newer')
    return true
  })
})

test('both changed: conflict, then keep mine / take theirs / keep both', async () => {
  const { DESK, LAPTOP } = await twoMachines()
  const deskDir = await makeProject(DESK.projectsDir, 'Trailer', { projectId: 'proj-3' })
  await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })
  const [entry] = await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir })
  const { path: laptopDir } = await LAPTOP.sync.getProject({ folder: entry.folder, projectsDir: LAPTOP.projectsDir })

  await editProject(laptopDir, (data) => ({ ...data, modified: '2026-01-05T00:00:00.000Z', v: 'laptop' }))
  await LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir })
  await editProject(deskDir, (data) => ({ ...data, modified: '2026-01-06T00:00:00.000Z', v: 'desk' }))

  const [view] = await DESK.sync.listSyncFolder({ projectsDir: DESK.projectsDir })
  assert.equal(view.status, 'conflict')
  await assert.rejects(DESK.sync.getProject({ folder: view.folder, projectsDir: DESK.projectsDir }), { code: 'CONFLICT' })
  await assert.rejects(DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir }), { code: 'CONFLICT' })
  assert.equal((await readJson(path.join(deskDir, 'project.comfystudio'))).v, 'desk', 'nothing overwritten without an answer')

  // Keep both: their version arrives as a renamed copy with its own id.
  const both = await DESK.sync.getProject({ folder: view.folder, projectsDir: DESK.projectsDir, resolution: 'keep-both' })
  assert.equal(both.action, 'kept-both')
  assert.match(path.basename(both.copy.path), /Trailer \(from LAPTOP\)/)
  const copyData = await readJson(path.join(both.copy.path, 'project.comfystudio'))
  assert.equal(copyData.v, 'laptop')
  assert.notEqual(copyData.projectId, 'proj-3')
  assert.equal((await readJson(path.join(deskDir, 'project.comfystudio'))).v, 'desk')
  // ...and the conflict is settled: mine may now be sent.
  const [after] = await DESK.sync.listSyncFolder({ projectsDir: DESK.projectsDir })
  assert.equal(after.status, 'local-newer')
  assert.equal((await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })).action, 'sent')

  // Now the laptop edits again too: conflict on the laptop side; take theirs.
  await editProject(laptopDir, (data) => ({ ...data, modified: '2026-01-07T00:00:00.000Z', v: 'laptop-2' }))
  const [laptopView] = await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir })
  assert.equal(laptopView.status, 'conflict')
  const taken = await LAPTOP.sync.getProject({ folder: laptopView.folder, projectsDir: LAPTOP.projectsDir, resolution: 'take-theirs' })
  assert.equal(taken.action, 'replaced')
  assert.equal((await readJson(path.join(laptopDir, 'project.comfystudio'))).v, 'desk')

  // Keep mine from a send: the desk edits, the laptop edits, the laptop insists.
  await editProject(deskDir, (data) => ({ ...data, modified: '2026-01-08T00:00:00.000Z', v: 'desk-3' }))
  await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })
  await editProject(laptopDir, (data) => ({ ...data, modified: '2026-01-09T00:00:00.000Z', v: 'laptop-3' }))
  await assert.rejects(LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir }), { code: 'CONFLICT' })
  const mine = await LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir, resolution: 'keep-mine' })
  assert.equal(mine.action, 'sent')
  const [deskFinal] = await DESK.sync.listSyncFolder({ projectsDir: DESK.projectsDir })
  assert.equal(deskFinal.status, 'remote-newer')
})

test('a project without an id or a sync folder is refused clearly', async () => {
  const root = await tempDir()
  const sync = createProjectSync({ stateFile: path.join(root, 'state.json'), machineName: 'X' })
  const dir = await makeProject(root, 'NoId')
  await assert.rejects(sync.sendProject({ projectDir: dir }), { code: 'NO_PROJECT_ID' })
  await editProject(dir, (data) => ({ ...data, projectId: 'p' }))
  await assert.rejects(sync.sendProject({ projectDir: dir }), { code: 'NO_SYNC_FOLDER' })
  await assert.rejects(sync.listSyncFolder({}), { code: 'NO_SYNC_FOLDER' })
})

test('IPC answers only the main window and returns plain results', async () => {
  const ipcMain = new EventEmitter()
  const handlers = new Map()
  ipcMain.handle = (channel, fn) => handlers.set(channel, fn)
  const mainWebContents = {}
  const root = await tempDir()
  const sync = createProjectSync({ stateFile: path.join(root, 'state.json'), machineName: 'X' })
  registerProjectSyncIpc({ ipcMain, dialog: {}, getMainWindow: () => ({ webContents: mainWebContents }), sync })
  for (const channel of ['projectBackups:list', 'projectBackups:restore', 'projectSync:getFolder', 'projectSync:chooseFolder', 'projectSync:send', 'projectSync:list', 'projectSync:get']) {
    assert.ok(handlers.has(channel), channel)
  }
  const denied = await handlers.get('projectSync:getFolder')({ sender: {} })
  assert.equal(denied.code, 'NOT_ALLOWED')
  const empty = await handlers.get('projectBackups:list')({ sender: mainWebContents }, { projectDir: root })
  assert.deepEqual(empty, { ok: true, backups: [] })
  const failed = await handlers.get('projectSync:list')({ sender: mainWebContents }, {})
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'NO_SYNC_FOLDER')
  assert.equal(typeof failed.error, 'string')
})

test('send > take theirs replaces this project even outside the projects folder', async () => {
  const { root, DESK, LAPTOP } = await twoMachines()
  const deskDir = await makeProject(DESK.projectsDir, 'Promo', { projectId: 'proj-5' })
  await DESK.sync.sendProject({ projectDir: deskDir, projectsDir: DESK.projectsDir })
  // The laptop has its own copy elsewhere (copied by hand), never synced here.
  const elsewhere = path.join(root, 'LAPTOP', 'Elsewhere')
  await fs.mkdir(elsewhere, { recursive: true })
  const laptopDir = await makeProject(elsewhere, 'Promo', { projectId: 'proj-5', v: 'laptop' })

  await assert.rejects(LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir }), { code: 'CONFLICT' })
  const taken = await LAPTOP.sync.sendProject({ projectDir: laptopDir, projectsDir: LAPTOP.projectsDir, resolution: 'take-theirs' })
  assert.equal(taken.action, 'replaced')
  assert.equal(taken.path, laptopDir)
  assert.equal((await readJson(path.join(laptopDir, 'project.comfystudio'))).v, undefined)
  assert.deepEqual(await fs.readdir(LAPTOP.projectsDir), [], 'no second copy imported')
})

test('manifests with unusable project ids are ignored', async () => {
  const { syncDir, LAPTOP } = await twoMachines()
  const bad = path.join(syncDir, SYNC_ROOT_DIRNAME, 'evil')
  await fs.mkdir(path.join(bad, 'project'), { recursive: true })
  await fs.writeFile(path.join(bad, 'drama-sync.json'), JSON.stringify({ format: 1, projectId: '__proto__', name: 'x' }))
  assert.deepEqual(await LAPTOP.sync.listSyncFolder({ projectsDir: LAPTOP.projectsDir }), [])
})
