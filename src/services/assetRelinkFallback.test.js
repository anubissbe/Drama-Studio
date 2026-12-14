import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildMovedAssetPathCandidates,
  deriveProjectRelativeAbsolutePath,
  getProjectRelativeAssetPath,
  getRecordedAbsolutePath,
  isAbsoluteRecordedPath,
  rebaseFileIntoDirectory,
  resolveMovedAssetPath,
  resolveProjectCopyAssetPath,
} from './assetRelinkFallback.js'

test('getProjectRelativeAssetPath creates portable paths across platforms', () => {
  assert.equal(
    getProjectRelativeAssetPath(
      '/Users/jaime/Projects/My Film/assets/video/shot.mp4',
      '/Users/jaime/Projects/My Film'
    ),
    'assets/video/shot.mp4'
  )
  assert.equal(
    getProjectRelativeAssetPath(
      'C:\\Projects\\My Film\\assets\\video\\shot.mp4',
      'c:\\projects\\my film'
    ),
    'assets/video/shot.mp4'
  )
  assert.equal(
    getProjectRelativeAssetPath('/Users/jaime/Other/shot.mp4', '/Users/jaime/Projects/My Film'),
    ''
  )
})

test('isAbsoluteRecordedPath recognizes windows, UNC, and posix roots', () => {
  assert.equal(isAbsoluteRecordedPath('C:\\Users\\old\\clip.mp4'), true)
  assert.equal(isAbsoluteRecordedPath('c:/Users/old/clip.mp4'), true)
  assert.equal(isAbsoluteRecordedPath('\\\\server\\share\\clip.mp4'), true)
  assert.equal(isAbsoluteRecordedPath('/Users/old/clip.mp4'), true)
  assert.equal(isAbsoluteRecordedPath('assets/videos/clip.mp4'), false)
  assert.equal(isAbsoluteRecordedPath('./assets/clip.mp4'), false)
  assert.equal(isAbsoluteRecordedPath('C:no-separator.mp4'), false)
  assert.equal(isAbsoluteRecordedPath(''), false)
  assert.equal(isAbsoluteRecordedPath(null), false)
})

test('getRecordedAbsolutePath prefers absolutePath and skips URLs and relative paths', () => {
  assert.equal(
    getRecordedAbsolutePath({ absolutePath: 'D:\\old\\assets\\a.mp4', path: 'E:\\other\\a.mp4' }),
    'D:\\old\\assets\\a.mp4'
  )
  assert.equal(
    getRecordedAbsolutePath({ path: '/Users/old/project/assets/a.mp4' }),
    '/Users/old/project/assets/a.mp4'
  )
  assert.equal(
    getRecordedAbsolutePath({ absolutePath: 'file:///D:/old/a.mp4', settings: { sourcePath: 'D:\\old\\a.mp4' } }),
    'D:\\old\\a.mp4'
  )
  assert.equal(getRecordedAbsolutePath({ path: 'assets/videos/a.mp4' }), '')
  assert.equal(getRecordedAbsolutePath({ url: 'https://example.com/a.mp4' }), '')
  assert.equal(getRecordedAbsolutePath({}), '')
})

test('windows-to-windows move maps the assets suffix under the new project root', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: 'D:\\Old Machine\\PROJECTS\\My Project\\assets\\videos\\shot-001.mp4' },
    'C:\\Users\\papa\\Desktop\\PROJECTS\\My Project'
  )
  assert.deepEqual(candidates, [
    'C:\\Users\\papa\\Desktop\\PROJECTS\\My Project\\assets\\videos\\shot-001.mp4',
  ])
})

test('mac-to-windows move joins with the project root separator style', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: '/Users/old/Movies/My Project/assets/videos/shot.mp4' },
    'C:\\Users\\papa\\Desktop\\My Project'
  )
  assert.deepEqual(candidates, [
    'C:\\Users\\papa\\Desktop\\My Project\\assets\\videos\\shot.mp4',
  ])
})

test('forward-slash project roots produce forward-slash candidates', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: 'D:\\old\\proj\\assets\\audio\\song.wav' },
    'C:/Users/papa/proj'
  )
  assert.deepEqual(candidates, ['C:/Users/papa/proj/assets/audio/song.wav'])
})

test('multiple assets segments try the longest suffix first', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: '/old/assets/packs/assets/clip.mp4' },
    'C:/proj'
  )
  assert.deepEqual(candidates, [
    'C:/proj/assets/packs/assets/clip.mp4',
    'C:/proj/assets/clip.mp4',
  ])
})

test('relative recorded paths resolve directly against the project root', () => {
  const candidates = buildMovedAssetPathCandidates(
    { path: 'assets/videos/clip.mp4' },
    'C:\\Users\\papa\\proj\\'
  )
  assert.deepEqual(candidates, ['C:\\Users\\papa\\proj\\assets\\videos\\clip.mp4'])
})

test('identical recorded paths collapse to one candidate', () => {
  const candidates = buildMovedAssetPathCandidates(
    {
      absolutePath: 'D:\\old\\proj\\assets\\clip.mp4',
      path: 'D:/old/proj/assets/clip.mp4',
      settings: { sourcePath: 'D:\\old\\proj\\assets\\clip.mp4' },
    },
    'C:\\new\\proj'
  )
  assert.deepEqual(candidates, ['C:\\new\\proj\\assets\\clip.mp4'])
})

test('candidates equal to a recorded path are skipped', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: 'C:\\proj\\assets\\clip.mp4' },
    'C:\\proj'
  )
  assert.deepEqual(candidates, [])
})

test('assets segment match is case-insensitive but casing is preserved', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: 'D:\\old\\proj\\Assets\\Videos\\Clip.MP4' },
    'C:\\new\\proj'
  )
  assert.deepEqual(candidates, ['C:\\new\\proj\\Assets\\Videos\\Clip.MP4'])
})

test('absolute paths without an assets segment yield no candidates', () => {
  const candidates = buildMovedAssetPathCandidates(
    { absolutePath: 'D:\\old\\footage\\clip.mp4' },
    'C:\\new\\proj'
  )
  assert.deepEqual(candidates, [])
})

test('missing project path yields no candidates', () => {
  assert.deepEqual(
    buildMovedAssetPathCandidates({ absolutePath: 'D:\\old\\assets\\clip.mp4' }, ''),
    []
  )
})

test('resolveMovedAssetPath returns null when the recorded path still exists', async () => {
  const checked = []
  const result = await resolveMovedAssetPath(
    { absolutePath: 'C:\\proj\\assets\\clip.mp4' },
    'C:\\proj',
    async (p) => {
      checked.push(p)
      return true
    }
  )
  assert.equal(result, null)
  assert.deepEqual(checked, ['C:\\proj\\assets\\clip.mp4'])
})

test('resolveMovedAssetPath finds the moved file under the new project root', async () => {
  const alive = new Set(['C:\\new\\proj\\assets\\videos\\shot.mp4'])
  const result = await resolveMovedAssetPath(
    { absolutePath: 'D:\\old\\proj\\assets\\videos\\shot.mp4' },
    'C:\\new\\proj',
    async (p) => alive.has(p)
  )
  assert.deepEqual(result, {
    fromPath: 'D:\\old\\proj\\assets\\videos\\shot.mp4',
    toPath: 'C:\\new\\proj\\assets\\videos\\shot.mp4',
  })
})

test('resolveMovedAssetPath returns null when nothing matches', async () => {
  const result = await resolveMovedAssetPath(
    { absolutePath: 'D:\\old\\proj\\assets\\videos\\shot.mp4' },
    'C:\\new\\proj',
    async () => false
  )
  assert.equal(result, null)
})

test('resolveMovedAssetPath ignores assets with only relative paths', async () => {
  let called = 0
  const result = await resolveMovedAssetPath(
    { path: 'assets/videos/shot.mp4' },
    'C:\\new\\proj',
    async () => {
      called += 1
      return false
    }
  )
  assert.equal(result, null)
  assert.equal(called, 0)
})

test('resolveMovedAssetPath tolerates a missing exists function', async () => {
  const result = await resolveMovedAssetPath(
    { absolutePath: 'D:\\old\\assets\\shot.mp4' },
    'C:\\new\\proj',
    null
  )
  assert.equal(result, null)
})

test('deriveProjectRelativeAbsolutePath resolves archived project-relative paths', () => {
  assert.equal(
    deriveProjectRelativeAbsolutePath({ path: 'Media/External/take #1 100%.mp4' }, 'D:\\Unzipped\\My Film\\'),
    'D:\\Unzipped\\My Film\\Media\\External\\take #1 100%.mp4'
  )
  assert.equal(
    deriveProjectRelativeAbsolutePath({ path: 'assets/video/a.mp4' }, '/home/me/My Film'),
    '/home/me/My Film/assets/video/a.mp4'
  )
  // Only when nothing absolute is recorded, and never outside the project.
  assert.equal(deriveProjectRelativeAbsolutePath({ path: 'assets/a.mp4', absolutePath: '/x/a.mp4' }, '/p'), '')
  assert.equal(deriveProjectRelativeAbsolutePath({ path: '/abs/a.mp4' }, '/p'), '')
  assert.equal(deriveProjectRelativeAbsolutePath({ path: 'C:\\abs\\a.mp4' }, '/p'), '')
  assert.equal(deriveProjectRelativeAbsolutePath({ path: '../outside.mp4' }, '/p'), '')
  assert.equal(deriveProjectRelativeAbsolutePath({ path: 'https://example.com/a.mp4' }, '/p'), '')
  assert.equal(deriveProjectRelativeAbsolutePath({ path: 'assets/a.mp4' }, ''), '')
  assert.equal(deriveProjectRelativeAbsolutePath({}, '/p'), '')
})

test('a copied project resolves its own media even while the original still exists', async () => {
  const original = 'C:\\Projects\\EC Round1'
  const copy = 'C:\\Projects\\EC Round1 moved'
  const asset = {
    id: 'a1',
    path: 'assets/video/talking.mp4',
    absolutePath: `${original}\\assets\\video\\talking.mp4`,
  }
  const onDisk = new Set([
    `${original}\\assets\\video\\talking.mp4`,
    `${copy}\\assets\\video\\talking.mp4`,
  ].map((p) => p.toLowerCase()))
  const exists = async (p) => onDisk.has(p.toLowerCase())

  // The dead-path fallback leaves it alone because the original is alive...
  assert.equal(await resolveMovedAssetPath(asset, copy, exists), null)
  // ...so the copy must be re-homed explicitly.
  assert.deepEqual(await resolveProjectCopyAssetPath(asset, copy, exists), {
    fromPath: asset.absolutePath,
    toPath: `${copy}\\assets\\video\\talking.mp4`,
  })
  // Opening the original keeps its own path.
  assert.equal(await resolveProjectCopyAssetPath(asset, original, exists), null)
})

test('project copy re-homing does not guess for linked or missing files', async () => {
  const exists = async () => true
  // Linked external file: relative path and absolute path disagree.
  assert.equal(await resolveProjectCopyAssetPath({
    path: 'assets/video/a.mp4',
    absolutePath: 'D:/Footage/a.mp4',
  }, '/p/copy', exists), null)
  // Absolute `path` only: nothing project-relative to resolve.
  assert.equal(await resolveProjectCopyAssetPath({
    path: '/p/orig/assets/a.mp4',
    absolutePath: '/p/orig/assets/a.mp4',
  }, '/p/copy', exists), null)
  // The copy does not have the file.
  assert.equal(await resolveProjectCopyAssetPath({
    path: 'assets/a.mp4',
    absolutePath: '/p/orig/assets/a.mp4',
  }, '/p/copy', async () => false), null)
  assert.equal(await resolveProjectCopyAssetPath({
    path: '../escape.mp4',
    absolutePath: '/p/escape.mp4',
  }, '/p/copy', exists), null)
})

test('sprite index paths are rebased into the open project thumbnails folder', () => {
  assert.equal(
    rebaseFileIntoDirectory('C:\\P\\EC Round1\\thumbnails\\a1_sprite.jpg', 'C:\\P\\EC Round1 moved\\thumbnails'),
    'C:\\P\\EC Round1 moved\\thumbnails\\a1_sprite.jpg'
  )
  assert.equal(rebaseFileIntoDirectory('', '/x'), '')
})
