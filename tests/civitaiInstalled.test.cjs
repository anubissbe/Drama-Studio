// "Already installed" detection for CivitAI files (electron/civitaiInstalled.cjs):
// folder listing, lazy SHA-256 hashing of same-size files only, and the hash
// cache keyed by path + mtime + size. Fixture files live in a temp dir.
const test = require('node:test')
const assert = require('node:assert/strict')
const crypto = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')

const { createCivitaiInstalledChecker } = require('../electron/civitaiInstalled.cjs')

const tempDirs = []
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ds-civitai-installed-'))
  tempDirs.push(dir)
  return dir
}
test.after(() => {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true })
})

const sha256 = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex')

/** A checker whose hashing is counted, so tests can see what was hashed. */
const countingChecker = (options = {}) => {
  const hashed = []
  const checker = createCivitaiInstalledChecker({
    ...options,
    hashFile: async (filePath) => {
      hashed.push(path.basename(filePath))
      return sha256(fs.readFileSync(filePath))
    },
  })
  return { checker, hashed }
}

test('a renamed copy is found by SHA-256, and only same-size files are hashed', async () => {
  const dir = tempDir()
  const content = Buffer.from('lora-weights-'.repeat(200))
  fs.writeFileSync(path.join(dir, 'my-renamed-lora.safetensors'), content)
  fs.writeFileSync(path.join(dir, 'unrelated.safetensors'), Buffer.from('x'.repeat(10)))
  fs.writeFileSync(path.join(dir, 'half.safetensors.part'), content)
  const { checker, hashed } = countingChecker()

  const [answer] = await checker.checkFiles({
    folder: dir,
    files: [{ fileId: 5501, filename: 'dasiwa-h3-motion.safetensors', sizeBytes: content.length, sha256: sha256(content).toUpperCase() }],
  })
  assert.equal(answer.fileId, 5501)
  assert.equal(answer.installed, true)
  assert.equal(answer.matchedBy, 'sha256')
  assert.equal(answer.path, path.join(dir, 'my-renamed-lora.safetensors'))
  assert.deepEqual(hashed, ['my-renamed-lora.safetensors'], 'the small file and the .part download are never hashed')
})

test('same name and size of a big file answers without hashing anything', async () => {
  const dir = tempDir()
  const content = Buffer.from('checkpoint'.repeat(300))
  fs.writeFileSync(path.join(dir, 'model.safetensors'), content)
  // Stands in for a multi-GB checkpoint: over the hash limit.
  const { checker, hashed } = countingChecker({ nameSizeHashLimit: 100 })
  const [answer] = await checker.checkFiles({
    folder: dir,
    files: [{ fileId: 1, filename: 'model.safetensors', sizeBytes: content.length, sha256: 'f'.repeat(64) }],
  })
  assert.equal(answer.installed, true)
  assert.equal(answer.matchedBy, 'name-size')
  assert.deepEqual(hashed, [])
})

test('files in subfolders count, a different file is not installed, and a missing folder is empty', async () => {
  const dir = tempDir()
  const content = Buffer.from('nested-lora'.repeat(100))
  fs.mkdirSync(path.join(dir, 'wan', 'motion'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'wan', 'motion', 'copy.safetensors'), content)
  const { checker } = countingChecker()

  const [nested, other] = await checker.checkFiles({
    folder: dir,
    files: [
      { fileId: 1, filename: 'a.safetensors', sizeBytes: content.length, sha256: sha256(content) },
      { fileId: 2, filename: 'b.safetensors', sizeBytes: content.length, sha256: 'e'.repeat(64) },
    ],
  })
  assert.equal(nested.installed, true)
  assert.equal(nested.path, path.join(dir, 'wan', 'motion', 'copy.safetensors'))
  assert.equal(other.installed, false)
  assert.equal(other.path, '')

  const missing = await checker.checkFiles({ folder: path.join(dir, 'nope'), files: [{ fileId: 3, filename: 'x', sizeBytes: 1 }] })
  assert.deepEqual(missing, [{ fileId: 3, installed: false, matchedBy: '', path: '', nameTaken: false }])
})

test('the hash cache is keyed by path, mtime and size', async () => {
  const dir = tempDir()
  const filePath = path.join(dir, 'weights.bin')
  fs.writeFileSync(filePath, Buffer.from('first-version'))
  const { checker, hashed } = countingChecker()

  const stat1 = fs.statSync(filePath)
  const first = await checker.hashOf(filePath, stat1)
  const again = await checker.hashOf(filePath, stat1)
  assert.equal(first, sha256(Buffer.from('first-version')))
  assert.equal(again, first)
  assert.equal(hashed.length, 1, 'an unchanged file is hashed once')

  // Same size, new mtime: a changed file is hashed again.
  fs.writeFileSync(filePath, Buffer.from('second-versio'))
  const later = new Date(stat1.mtimeMs + 5000)
  fs.utimesSync(filePath, later, later)
  const stat2 = fs.statSync(filePath)
  const second = await checker.hashOf(filePath, stat2)
  assert.equal(second, sha256(Buffer.from('second-versio')))
  assert.equal(hashed.length, 2)
  assert.equal(checker.stats().hashRuns, 2)

  // Concurrent asks for one file share one hash run.
  const fresh = countingChecker()
  await Promise.all([fresh.checker.hashOf(filePath, stat2), fresh.checker.hashOf(filePath, stat2)])
  assert.equal(fresh.hashed.length, 1)
})

test('the cache stays bounded and a failed hash is not cached', async () => {
  const dir = tempDir()
  let calls = 0
  const checker = createCivitaiInstalledChecker({
    cacheLimit: 2,
    hashFile: async (filePath) => {
      calls += 1
      if (filePath.endsWith('bad')) throw new Error('EACCES')
      return 'a'.repeat(64)
    },
  })
  const stat = { mtimeMs: 1, size: 1 }
  await checker.hashOf(path.join(dir, 'one'), stat)
  await checker.hashOf(path.join(dir, 'two'), stat)
  await checker.hashOf(path.join(dir, 'three'), stat)
  assert.equal(checker.stats().cachedHashes, 2)

  await assert.rejects(() => checker.hashOf(path.join(dir, 'bad'), stat), /EACCES/)
  await new Promise((resolve) => setImmediate(resolve))
  await assert.rejects(() => checker.hashOf(path.join(dir, 'bad'), stat), /EACCES/)
  assert.equal(calls, 5, 'the failed file was tried again')
})

test('the real SHA-256 stream hashes fixture files', async () => {
  const dir = tempDir()
  const content = Buffer.from('streamed'.repeat(1000))
  fs.writeFileSync(path.join(dir, 'real.safetensors'), content)
  const checker = createCivitaiInstalledChecker()
  const [answer] = await checker.checkFiles({
    folder: dir,
    files: [{ fileId: 9, filename: 'other-name.safetensors', sizeBytes: content.length, sha256: sha256(content) }],
  })
  assert.equal(answer.installed, true)
  assert.equal(answer.matchedBy, 'sha256')
})

// E2E civitai-byok r1: a random file named easynegative.pt with EasyNegative's
// exact byte size counted as installed, and Install was disabled.
test('a small same-name, same-size file is hashed before it counts as installed', async () => {
  const dir = tempDir()
  const real = crypto.randomBytes(25323)
  const fake = crypto.randomBytes(25323)
  fs.writeFileSync(path.join(dir, 'easynegative.pt'), fake)
  const { checker, hashed } = countingChecker()
  const [answer] = await checker.checkFiles({
    folder: dir,
    files: [{ fileId: 9208, filename: 'easynegative.pt', sizeBytes: real.length, sha256: sha256(real) }],
  })
  assert.equal(answer.installed, false)
  assert.equal(answer.nameTaken, true)
  assert.deepEqual(hashed, ['easynegative.pt'])

  fs.writeFileSync(path.join(dir, 'easynegative.pt'), real)
  // Same size, possibly the same mtime tick: a new checker, so no cached hash.
  const [again] = await countingChecker().checker.checkFiles({
    folder: dir,
    files: [{ fileId: 9208, filename: 'easynegative.pt', sizeBytes: real.length, sha256: sha256(real) }],
  })
  assert.equal(again.installed, true)
  assert.equal(again.matchedBy, 'sha256')
})
