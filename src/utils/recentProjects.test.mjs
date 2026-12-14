import assert from 'node:assert/strict'
import test from 'node:test'

import {
  describeUnavailableProjectFolder,
  findListedProjectForRecent,
  patchRecentProject,
  upsertRecentProject,
} from './recentProjects.js'

const original = { name: 'EC Round1', path: 'C:\\Projects\\EC Round1' }
const copy = { name: 'EC Round1', path: 'C:\\Projects\\EC Round1 moved' }

test('opening a copied project keeps the same-named original in Recents', () => {
  const list = upsertRecentProject([original], copy)
  assert.deepEqual(list.map((p) => p.path), [copy.path, original.path])
})

test('reopening the same folder moves it to the top without duplicating it', () => {
  const list = upsertRecentProject([copy, original], { ...original, path: 'c:/projects/EC Round1/' })
  assert.equal(list.length, 2)
  assert.equal(list[1].path, copy.path)
})

test('web-mode entries without a path still dedupe by name', () => {
  const list = upsertRecentProject([{ name: 'A' }, { name: 'B' }], { name: 'A', modified: 'x' })
  assert.deepEqual(list.map((p) => p.name), ['A', 'B'])
  assert.equal(list[0].modified, 'x')
})

test('saving one project only updates its own recent entry', () => {
  const list = patchRecentProject([original, copy], copy, { thumbnail: 't.jpg' })
  assert.equal(list[0].thumbnail, undefined)
  assert.equal(list[1].thumbnail, 't.jpg')
})

test('a copy is not re-pointed at a same-named project in the projects folder', () => {
  assert.equal(findListedProjectForRecent([original], copy), null)
  assert.equal(findListedProjectForRecent([original], { name: 'EC Round1' }), original)
})

test('a missing project folder says it cannot be found instead of permission denied', () => {
  const message = describeUnavailableProjectFolder('C:\\Projects\\Gone', { exists: false })
  assert.match(message, /not found/)
  assert.doesNotMatch(message, /Permission denied/)
})

test('the project store keys every Recents update by folder, not by name', async () => {
  const { readFileSync } = await import('node:fs')
  const source = readFileSync(new URL('../stores/projectStore.js', import.meta.url), 'utf8')
  assert.doesNotMatch(source, /recentProjects\.filter\(\(?p\)? => p\.name !==/)
  assert.doesNotMatch(source, /p\.name === updatedProject\.name/)
  assert.doesNotMatch(source, /'Permission denied or project folder not accessible'\)\s*\}\s*\n\s*\/\/ Load project data/)
  assert.match(source, /upsertRecentProject\(state\.recentProjects, recentProject\)/)
})
