// Project templates: save as template, new from template, rename, delete.
// Runs the real service over a temp folder through a fake desktop bridge.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { URL, fileURLToPath } from 'node:url'
import { buildSync } from 'esbuild'

const require = createRequire(import.meta.url)
const srcDir = fileURLToPath(new URL('../src/', import.meta.url))
const code = buildSync({
  stdin: {
    contents: [
      "export * from './services/projectTemplates.js'",
      "export * from './utils/projectTemplates.mjs'",
      "export { loadProject } from './services/fileSystem.js'",
    ].join('\n'),
    resolveDir: srcDir,
    loader: 'js',
  },
  bundle: true, write: false, format: 'cjs', platform: 'node', logLevel: 'silent',
}).outputFiles[0].text

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-templates-'))
const userData = path.join(tmp, 'userData')
const projectsDir = path.join(tmp, 'Projects')
fs.mkdirSync(userData, { recursive: true })
fs.mkdirSync(projectsDir, { recursive: true })
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }))

const ok = (extra = {}) => ({ success: true, ...extra })
const fail = (error) => ({ success: false, error: error.message })
globalThis.window = {
  addEventListener() {}, removeEventListener() {}, dispatchEvent() { return true },
  electronAPI: {
    isElectron: true,
    getAppPath: async (name) => (name === 'userData' ? userData : tmp),
    pathJoin: async (...parts) => path.join(...parts),
    pathBasename: async (value) => path.basename(value),
    pathDirname: async (value) => path.dirname(value),
    exists: async (value) => fs.existsSync(value),
    createDirectory: async (dir) => { fs.mkdirSync(dir, { recursive: true }); return ok() },
    readFile: async (file, options = {}) => {
      try { return ok({ data: fs.readFileSync(file, options.encoding || 'utf8') }) } catch (error) { return fail(error) }
    },
    writeFile: async (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, data); return ok() },
    copyFile: async (from, to) => {
      try { fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to); return ok() } catch (error) { return fail(error) }
    },
    copyDirectory: async (from, to) => {
      if (fs.existsSync(to)) return { success: false, error: 'Destination folder already exists.' }
      fs.cpSync(from, to, { recursive: true }); return ok()
    },
    deleteFile: async (file) => { fs.rmSync(file, { force: true }); return ok() },
    deleteDirectory: async (dir) => { fs.rmSync(dir, { recursive: true, force: true }); return ok() },
    listDirectory: async (dir) => {
      try {
        const items = fs.readdirSync(dir, { withFileTypes: true }).map((entry) => {
          const full = path.join(dir, entry.name)
          const stat = fs.statSync(full)
          return { name: entry.name, path: full, isDirectory: entry.isDirectory(), isFile: entry.isFile(), modified: stat.mtime.toISOString(), created: stat.birthtime.toISOString() }
        })
        return ok({ items })
      } catch (error) { return fail(error) }
    },
  },
}
const module = { exports: {} }
Function('require', 'module', 'exports', 'window', code)(require, module, module.exports, globalThis.window)
const T = module.exports

function makeProject(name = 'Wedding Teaser') {
  const dir = path.join(projectsDir, name)
  fs.mkdirSync(path.join(dir, 'assets', 'video'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'assets', 'audio'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'assets', 'video', 'bride.mp4'), 'VIDEO-BYTES')
  fs.writeFileSync(path.join(dir, 'assets', 'audio', 'song.mp3'), 'AUDIO-BYTES')
  fs.writeFileSync(path.join(dir, 'project.thumbnail.webp'), 'THUMB')
  const project = {
    name,
    version: '1.1',
    created: '2026-01-01T00:00:00.000Z',
    modified: '2026-01-02T00:00:00.000Z',
    settings: { width: 1080, height: 1920, fps: 30, aspectRatio: '1080:1920', captionVocabulary: 'Anna, Bram' },
    thumbnail: 'project.thumbnail.webp',
    currentTimelineId: 'timeline-111',
    timelines: [{
      id: 'timeline-111', name: 'Main', fps: 30,
      tracks: [{ id: 'video-1', type: 'video' }, { id: 'video-2', type: 'video' }, { id: 'audio-1', type: 'audio' }],
      clips: [
        { id: 'clip-1', type: 'video', trackId: 'video-1', assetId: 'asset_v', startTime: 0, duration: 4, url: 'comfystudio://C%3A%2Fx.mp4', cacheStatus: 'cached', cachePath: 'cache/clip-1.mp4' },
        { id: 'clip-2', type: 'text', trackId: 'video-2', startTime: 0, duration: 3, text: 'Save the date', style: { fontFamily: 'Inter' } },
        { id: 'clip-3', type: 'adjustment', trackId: 'video-2', startTime: 3, duration: 2, adjustments: { lut: { lutId: 'builtin-teal-orange', amount: 0.8 } } },
        { id: 'clip-4', type: 'audio', trackId: 'audio-1', assetId: 'asset_a', startTime: 0, duration: 4 },
        { id: 'clip-5', type: 'shape', trackId: 'video-2', startTime: 5, duration: 1 },
        { id: 'clip-6', type: 'compound', trackId: 'video-1', startTime: 6, duration: 2, compound: { version: 1, document: { clips: [
          { id: 'clip-1', type: 'video', assetId: 'asset_v', startTime: 0, duration: 2 },
          { id: 'clip-2', type: 'text', startTime: 0, duration: 2, text: 'Inner title' },
        ] } } },
      ],
      transitions: [
        { id: 't1', kind: 'edge', clipId: 'clip-1', edge: 'in' },
        { id: 't2', kind: 'edge', clipId: 'clip-2', edge: 'out' },
      ],
    }],
    assets: [
      { id: 'asset_v', name: 'bride.mp4', type: 'video', path: 'assets/video/bride.mp4', absolutePath: path.join(dir, 'assets', 'video', 'bride.mp4'), isImported: true, proxyPath: 'cache/proxy.mp4', sprite: { spritePath: 'cache/s.jpg' }, settings: { sourcePath: 'D:\\Private\\bride-original.mp4' } },
      { id: 'asset_a', name: 'song.mp3', type: 'audio', path: 'assets/audio/song.mp3', absolutePath: path.join(dir, 'assets', 'audio', 'song.mp3'), isImported: true },
      { id: 'asset_linked', name: 'linked.mov', type: 'video', absolutePath: 'E:\\Footage\\linked.mov', path: 'E:\\Footage\\linked.mov' },
    ],
    cast: { members: [{ id: 'cast_1', name: 'Anna', anchors: { front: 'asset_v', left: null } }] },
    ideaPad: { logline: 'Two people, one day.', cards: [{ id: 'c1', text: 'Opening at /home' }] },
    generateWorkspace: { lastPrompt: 'private prompt' },
  }
  fs.writeFileSync(path.join(dir, 'project.comfystudio'), JSON.stringify(project, null, 2))
  return { dir, project }
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))

test('saving without media strips media clips, media files and absolute paths', async () => {
  const { dir } = makeProject('No Media Source')
  const template = await T.saveProjectFolderAsTemplate(dir, { name: 'Vertical teaser', description: 'Title + LUT', appVersion: '0.9.1' })
  assert.equal(template.id, 'vertical-teaser')
  assert.equal(path.dirname(template.path), path.join(userData, 'project-templates'))

  const meta = readJson(path.join(template.path, 'template.json'))
  assert.equal(meta.name, 'Vertical teaser')
  assert.equal(meta.description, 'Title + LUT')
  assert.equal(meta.appVersion, '0.9.1')
  assert.ok(meta.created)
  assert.equal(meta.thumbnail, undefined, 'no thumbnail of personal footage')

  const saved = readJson(path.join(template.path, 'project.json'))
  const timeline = saved.timelines[0]
  assert.deepEqual(timeline.clips.map((clip) => clip.type), ['text', 'adjustment', 'shape', 'compound'])
  assert.deepEqual(timeline.clips.find((clip) => clip.type === 'compound').compound.document.clips.map((clip) => clip.type), ['text'])
  assert.deepEqual(timeline.transitions.map((transition) => transition.id), ['t2'])
  assert.equal(timeline.tracks.length, 3, 'tracks are kept')
  assert.deepEqual(timeline.clips.find((clip) => clip.type === 'adjustment').adjustments.lut, { lutId: 'builtin-teal-orange', amount: 0.8 })
  assert.deepEqual(saved.assets, [])
  assert.equal(saved.settings.width, 1080)
  assert.equal(saved.settings.captionVocabulary, 'Anna, Bram')
  assert.equal(saved.cast.members[0].anchors.front, null, 'cast keeps the member but not the dropped image')
  assert.equal(saved.ideaPad.logline, 'Two people, one day.')
  assert.equal(saved.generateWorkspace, null)
  assert.equal(saved.thumbnail, null)
  assert.deepEqual(T.findAbsolutePaths(saved), [])
  assert.ok(!JSON.stringify(saved).includes(tmp.replace(/\\/g, '\\\\')), 'no temp-folder path anywhere')
  assert.equal(fs.existsSync(path.join(template.path, 'assets')), false, 'no media copied')
})

test('saving with media copies project-owned files and keeps relative paths', async () => {
  const { dir } = makeProject('With Media Source')
  const template = await T.saveProjectFolderAsTemplate(dir, { name: 'Vertical teaser', includeMedia: true, appVersion: '0.9.1' })
  assert.equal(template.id, 'vertical-teaser-2', 'a second template with the same name gets its own folder')
  assert.equal(fs.readFileSync(path.join(template.path, 'assets', 'video', 'bride.mp4'), 'utf8'), 'VIDEO-BYTES')
  assert.equal(fs.readFileSync(path.join(template.path, 'assets', 'audio', 'song.mp3'), 'utf8'), 'AUDIO-BYTES')
  assert.equal(fs.existsSync(path.join(template.path, 'project.thumbnail.webp')), true)

  const saved = readJson(path.join(template.path, 'project.json'))
  assert.deepEqual(saved.assets.map((asset) => [asset.id, asset.path]), [['asset_v', 'assets/video/bride.mp4'], ['asset_a', 'assets/audio/song.mp3']])
  assert.equal(saved.assets[0].absolutePath, undefined)
  assert.equal(saved.assets[0].proxyPath, undefined)
  assert.equal(saved.assets[0].sprite, undefined)
  assert.equal(saved.assets[0].settings.sourcePath, undefined, 'outside path removed')
  const clips = saved.timelines[0].clips
  assert.deepEqual(clips.map((clip) => clip.id), ['clip-1', 'clip-2', 'clip-3', 'clip-4', 'clip-5', 'clip-6'])
  assert.equal(clips[0].url, undefined)
  assert.equal(clips[0].cacheStatus, 'none')
  assert.equal(clips[0].cachePath, null)
  assert.equal(saved.cast.members[0].anchors.front, 'asset_v')
  assert.deepEqual(T.findAbsolutePaths(saved), [])
  assert.equal(readJson(path.join(template.path, 'template.json')).thumbnail, 'project.thumbnail.webp')
})

test('new from template makes a fresh project and leaves the template alone', async () => {
  const [template] = (await T.listProjectTemplates()).filter((item) => item.id === 'vertical-teaser-2')
  assert.ok(template)
  const before = fs.readFileSync(path.join(template.path, 'project.json'), 'utf8')

  const created = await T.createProjectFromTemplate(template.id, projectsDir, 'Summer Teaser', { now: new Date('2026-12-13T10:00:00.000Z') })
  assert.equal(created.path, path.join(projectsDir, 'Summer Teaser'))
  assert.equal(fs.existsSync(path.join(created.path, 'project.json')), false)
  assert.equal(fs.existsSync(path.join(created.path, 'template.json')), false)
  for (const folder of ['renders', 'autosave', 'cache', path.join('assets', 'images')]) {
    assert.ok(fs.existsSync(path.join(created.path, folder)), folder)
  }
  assert.equal(fs.readFileSync(path.join(created.path, 'assets', 'video', 'bride.mp4'), 'utf8'), 'VIDEO-BYTES')

  const project = await T.loadProject(created.path)
  assert.equal(project.name, 'Summer Teaser')
  assert.equal(project.created, '2026-12-13T10:00:00.000Z')
  assert.ok(project.id)
  assert.notEqual(project.timelines[0].id, 'timeline-111')
  assert.equal(project.currentTimelineId, project.timelines[0].id)
  assert.deepEqual(project.createdFromTemplate, { id: 'vertical-teaser-2', name: 'Vertical teaser' })
  assert.equal(project.assets[0].path, 'assets/video/bride.mp4')
  assert.deepEqual(T.findAbsolutePaths(project), [])

  assert.equal(fs.readFileSync(path.join(template.path, 'project.json'), 'utf8'), before, 'template unchanged')

  const second = await T.createProjectFromTemplate(template.id, projectsDir, 'Winter Teaser')
  const secondProject = await T.loadProject(second.path)
  assert.notEqual(secondProject.id, project.id)
  assert.notEqual(secondProject.timelines[0].id, project.timelines[0].id)

  await assert.rejects(T.createProjectFromTemplate(template.id, projectsDir, 'Summer Teaser'), /already exists/)
  await assert.rejects(T.createProjectFromTemplate(template.id, projectsDir, 'Bad:Name'), /project name/)
  await assert.rejects(T.createProjectFromTemplate('../escape', projectsDir, 'Fine'), /could not be found/)
})

test('rename and delete', async () => {
  const renamed = await T.renameProjectTemplate('vertical-teaser', { name: '  Reel opener  ', description: 'Short' })
  assert.equal(renamed.name, 'Reel opener')
  const meta = readJson(path.join(userData, 'project-templates', 'vertical-teaser', 'template.json'))
  assert.equal(meta.name, 'Reel opener')
  assert.equal(meta.appVersion, '0.9.1', 'other fields kept')
  await assert.rejects(T.renameProjectTemplate('vertical-teaser', { name: '   ' }), /name/)

  assert.equal(await T.deleteProjectTemplate('vertical-teaser'), true)
  assert.equal(fs.existsSync(path.join(userData, 'project-templates', 'vertical-teaser')), false)
  const ids = (await T.listProjectTemplates()).map((item) => item.id)
  assert.ok(!ids.includes('vertical-teaser'))
  await assert.rejects(T.deleteProjectTemplate('..'), /could not be found/)
})

test('a template from an older app version (legacy fields, no template.json) still loads', async () => {
  const dir = path.join(userData, 'project-templates', 'old-promo')
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'project.json'), JSON.stringify({
    name: 'Old promo', version: '1.0', settings: { width: 1920, height: 1080, fps: 24 },
    timeline: { tracks: [{ id: 'video-1', type: 'video' }], clips: [{ id: 'clip-1', type: 'text', text: 'Hi' }] },
  }))
  const listed = (await T.listProjectTemplates()).find((item) => item.id === 'old-promo')
  assert.equal(listed.name, 'old-promo')
  assert.equal(listed.appVersion, '')

  fs.writeFileSync(path.join(dir, 'template.json'), JSON.stringify({ name: 'Old promo', appVersion: '0.3.2', futureField: { x: 1 } }))
  const relisted = (await T.listProjectTemplates()).find((item) => item.id === 'old-promo')
  assert.equal(relisted.name, 'Old promo')
  assert.equal(relisted.appVersion, '0.3.2')

  const created = await T.createProjectFromTemplate('old-promo', projectsDir, 'From old')
  const project = await T.loadProject(created.path)
  assert.equal(project.name, 'From old')
  assert.equal(project.timeline.clips[0].text, 'Hi', 'the legacy single timeline is kept for the normal open-time migration')
})

test('pure helpers: slugs, relative paths and instantiation', () => {
  assert.equal(T.slugifyTemplateName('Crème Brûlée Reel!'), 'creme-brulee-reel')
  assert.equal(T.slugifyTemplateName('日本語'), 'template')
  assert.equal(T.uniqueTemplateSlug('A', ['a', 'a-2']), 'a-3')
  assert.equal(T.isValidTemplateSlug('a/b'), false)
  assert.equal(T.toProjectRelativePath('C:\\P\\Demo\\assets\\a.mp4', 'C:/P/Demo'), 'assets/a.mp4')
  assert.equal(T.toProjectRelativePath('C:\\Other\\a.mp4', 'C:/P/Demo'), null)
  assert.equal(T.toProjectRelativePath('../a.mp4', 'C:/P/Demo'), null)
  assert.equal(T.toProjectRelativePath('https://x/a.mp4', 'C:/P/Demo'), null)
  const source = { name: 'T', timelines: [{ id: 'timeline-1' }, { id: 'timeline-2', parent: 'timeline-1' }], currentTimelineId: 'timeline-2' }
  const copy = T.instantiateTemplateProject(source, { name: 'New', makeId: (prefix, index) => `${prefix}-new-${index}` })
  assert.deepEqual(copy.timelines.map((timeline) => timeline.id), ['timeline-new-0', 'timeline-new-1'])
  assert.equal(copy.timelines[1].parent, 'timeline-new-0')
  assert.equal(copy.currentTimelineId, 'timeline-new-1')
  assert.equal(source.timelines[0].id, 'timeline-1', 'input not changed')
})

test('captions keep their style but not their transcript when media is left out', () => {
  const captionsClip = {
    id: 'clip-c', type: 'captions', trackId: 'captions-1', startTime: 0, duration: 4,
    transform: { positionY: 30 },
    captions: {
      preset: { id: 'bold-pop' },
      cues: [{ start: 0, end: 2, text: 'Private words' }],
      versions: { nl: { cues: [{ start: 0, end: 2, text: 'Privé woorden' }] } },
      activeVersion: 'original',
      workspace: { version: 1, presetId: 'bold-pop', textColor: '#fff', words: [{ word: 'Private', start: 0, end: 1 }], audioDuration: 4 },
    },
  }
  const project = { name: 'C', timelines: [{ id: 'timeline-1', clips: [captionsClip] }], assets: [] }

  const without = T.buildTemplateProject(project, { projectDir: 'C:/P/C' }).project.timelines[0].clips[0]
  assert.deepEqual(without.captions.cues, [])
  assert.equal(without.captions.versions, undefined)
  assert.deepEqual(without.captions.workspace.words, [])
  assert.equal(without.captions.workspace.presetId, 'bold-pop', 'style kept')
  assert.deepEqual(without.captions.preset, { id: 'bold-pop' })
  assert.equal(without.transform.positionY, 30)
  assert.ok(!JSON.stringify(without).includes('Priv'), 'no transcript text left')

  const withMedia = T.buildTemplateProject(project, { projectDir: 'C:/P/C', includeMedia: true }).project.timelines[0].clips[0]
  assert.equal(withMedia.captions.cues[0].text, 'Private words', 'with media the captions travel too')
})
