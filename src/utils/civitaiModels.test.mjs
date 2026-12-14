// CivitAI helpers (src/utils/civitaiModels.mjs): the API's case-sensitive
// enums, cursor pagination, error-body detection, the download-URL contract,
// and the install descriptor main re-validates.
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CIVITAI_FALLBACK_BASE_MODELS,
  CIVITAI_MAX_HASH_CANDIDATES,
  CIVITAI_NAME_SIZE_HASH_LIMIT_BYTES,
  civitaiSizesMatch,
  matchCivitaiInstalledFile,
  normalizeCivitaiSha256,
  buildCivitaiInstallTask,
  buildCivitaiModelsQuery,
  civitaiCommercialUse,
  civitaiCoverImage,
  civitaiDownloadUrl,
  civitaiEnumOptions,
  civitaiHtmlToText,
  civitaiModelsUrl,
  civitaiNsfwLevel,
  civitaiSizeBytes,
  civitaiTargetSubdir,
  civitaiVersionOf,
  formatCivitaiSize,
  isAllowedCivitaiUrl,
  normalizeCivitaiModel,
  normalizeCivitaiModelPage,
  normalizeCivitaiType,
  parseCivitaiDownloadUrl,
  primaryCivitaiFile,
  readCivitaiError,
  safeCivitaiFilename,
  shouldFlagCivitaiCard,
} from './civitaiModels.mjs'

test('model types are normalized to the API casing and unknown values dropped', () => {
  assert.equal(normalizeCivitaiType('LoRA'), 'LORA')
  assert.equal(normalizeCivitaiType('lora'), 'LORA')
  assert.equal(normalizeCivitaiType('checkpoint'), 'Checkpoint')
  assert.equal(normalizeCivitaiType('ComfyWorkflows'), 'ComfyWorkflows')
  assert.equal(normalizeCivitaiType('LoRA '), 'LORA')
  assert.equal(normalizeCivitaiType('Top Rated'), '')
  assert.equal(normalizeCivitaiType(''), '')
  assert.equal(normalizeCivitaiType(null), '')
})

test('the models query sends uppercase repeated types and no unverified sort', () => {
  const params = new URLSearchParams(buildCivitaiModelsQuery({
    types: ['lora', 'DoRA', 'not-a-type'],
    baseModels: ['SDXL 1.0', ''],
    sort: 'Most Downloaded',
    period: 'Month',
    limit: 12,
  }))
  assert.deepEqual(params.getAll('types'), ['LORA', 'DoRA'])
  assert.deepEqual(params.getAll('baseModels'), ['SDXL 1.0'])
  assert.equal(params.get('sort'), 'Most Downloaded')
  assert.equal(params.get('period'), 'Month')
  assert.equal(params.get('limit'), '12')
  assert.equal(params.get('primaryFileOnly'), 'true')
})

test('an unverified sort or period never reaches the API (they answer 400)', () => {
  const params = new URLSearchParams(buildCivitaiModelsQuery({ sort: 'Top Rated', period: 'Decade' }))
  assert.equal(params.get('sort'), 'Highest Rated')
  assert.equal(params.get('period'), null)
})

test('search uses cursor pagination, browsing may use page numbers', () => {
  const search = new URLSearchParams(buildCivitaiModelsQuery({ query: 'anime', page: 3, cursor: 'abc123' }))
  assert.equal(search.get('query'), 'anime')
  assert.equal(search.get('cursor'), 'abc123')
  assert.equal(search.get('page'), null)

  const browse = new URLSearchParams(buildCivitaiModelsQuery({ page: 3 }))
  assert.equal(browse.get('page'), '3')

  const firstSearch = new URLSearchParams(buildCivitaiModelsQuery({ query: 'anime', page: 3 }))
  assert.equal(firstSearch.get('page'), null)
})

test('limit is clamped and the NSFW filter is only sent when asked for', () => {
  assert.equal(new URLSearchParams(buildCivitaiModelsQuery({ limit: 5000 })).get('limit'), '100')
  assert.equal(new URLSearchParams(buildCivitaiModelsQuery({ limit: 0 })).get('limit'), '24')
  assert.equal(new URLSearchParams(buildCivitaiModelsQuery({})).get('nsfw'), null)
  assert.equal(new URLSearchParams(buildCivitaiModelsQuery({ nsfw: true })).get('nsfw'), 'true')
  assert.equal(new URLSearchParams(buildCivitaiModelsQuery({ nsfw: 'yes' })).get('nsfw'), null)
})

test('the models URL keeps the verified endpoints', () => {
  assert.match(civitaiModelsUrl({ types: ['LORA'] }), /^https:\/\/civitai\.com\/api\/v1\/models\?types=LORA&/)
})

test('error bodies are detected instead of rendering as an empty page', () => {
  const zod = readCivitaiError({ error: { name: 'ZodError', message: 'Invalid sort value', issues: [{ message: 'Bad sort' }] } }, 400)
  assert.deepEqual(zod, { name: 'ZodError', message: 'Bad sort' })

  const plain = readCivitaiError({ error: { name: 'ZodError', message: 'Invalid sort value' } }, 400)
  assert.deepEqual(plain, { name: 'ZodError', message: 'Invalid sort value' })

  // Zod dumps its whole schema on a bad enum; the UI gets the error name and a short line.
  const dump = readCivitaiError({ error: { name: 'ZodError', message: `[\n  ${'"values": ["Hot", "Highest Rated", "Most Downloaded", "Most Liked", "Most Discussed", "Most Collected", "Most Images", "Newest", "Oldest", "Recently Added"],'.repeat(2)}\n]` } }, 400)
  assert.deepEqual(dump, { name: 'ZodError', message: 'CivitAI refused the request (HTTP 400).' })

  const issuesOnly = readCivitaiError({ error: { name: 'ZodError', issues: [{ message: 'types: invalid' }] } }, 400)
  assert.deepEqual(issuesOnly, { name: 'ZodError', message: 'types: invalid' })

  assert.deepEqual(readCivitaiError({ error: 'nope' }, 400), { name: 'Error', message: 'nope' })
  assert.equal(readCivitaiError({ items: [] }, 200), null)
  assert.equal(readCivitaiError(null, 404)?.name, 'HTTP 404')
})

test('the download URL always names the version id and the file id', () => {
  assert.equal(civitaiDownloadUrl(2883731, 2763986), 'https://civitai.com/api/download/models/2883731?fileId=2763986')
  assert.equal(civitaiDownloadUrl('2883731'), 'https://civitai.com/api/download/models/2883731')
  assert.throws(() => civitaiDownloadUrl(0, 12), /version id/)
  assert.throws(() => civitaiDownloadUrl('abc', 12), /version id/)
})

test('download URLs round-trip and only civitai.com is accepted', () => {
  assert.deepEqual(parseCivitaiDownloadUrl('https://civitai.com/api/download/models/2883731?fileId=2763986'), {
    versionId: 2883731,
    fileId: 2763986,
  })
  assert.equal(parseCivitaiDownloadUrl('https://civitai.com/api/v1/models/827184'), null)
  assert.equal(parseCivitaiDownloadUrl('https://evil.example/api/download/models/1'), null)
  assert.equal(parseCivitaiDownloadUrl('http://civitai.com/api/download/models/1'), null)
  assert.equal(parseCivitaiDownloadUrl('nonsense'), null)
})

test('the request allowlist is civitai.com, plus cover images when asked', () => {
  assert.equal(isAllowedCivitaiUrl('https://civitai.com/api/v1/models'), true)
  assert.equal(isAllowedCivitaiUrl('https://image.civitai.com/x/y.jpg'), false)
  assert.equal(isAllowedCivitaiUrl('https://image.civitai.com/x/y.jpg', { allowImageHost: true }), true)
  assert.equal(isAllowedCivitaiUrl('https://civitai.com.evil.example/api'), false)
  assert.equal(isAllowedCivitaiUrl('http://civitai.com/api/v1/models'), false)
  assert.equal(isAllowedCivitaiUrl(''), false)
})

test('a list page normalizes to models plus the next cursor', () => {
  const page = normalizeCivitaiModelPage({
    items: [{
      id: 827184,
      name: 'Detail Slider XL',
      type: 'LORA',
      nsfw: false,
      creator: { username: 'someone', image: null },
      tags: ['detail', ''],
      stats: { downloadCount: 1200, thumbsUpCount: 90 },
      allowCommercialUse: ['Image'],
      modelVersions: [{
        id: 2883731,
        name: 'v2',
        baseModel: 'SDXL 1.0',
        nsfwLevel: 'None',
        files: [{
          id: 2763986, name: 'detail.safetensors', sizeKB: 144179.2, type: 'Model', primary: true,
          metadata: { format: 'SafeTensor', fp: 'fp16', isRequired: true },
          hashes: { SHA256: 'ABCDEF' }, downloadUrl: 'https://civitai.com/api/download/models/2883731',
        }],
        images: [{ url: 'https://image.civitai.com/a.jpg', nsfwLevel: 'None', width: 512, height: 768 }],
      }],
    }],
    metadata: { nextCursor: 'cursor-2' },
  })
  assert.equal(page.nextCursor, 'cursor-2')
  assert.equal(page.models.length, 1)
  const model = page.models[0]
  assert.equal(model.type, 'LORA')
  assert.equal(model.versions[0].files[0].sha256, 'abcdef')
  assert.equal(model.versions[0].files[0].format, 'SafeTensor')
  assert.deepEqual(model.tags, ['detail'])
  assert.equal(civitaiCoverImage(model), 'https://image.civitai.com/a.jpg')
})

test('an error body throws with CivitAI\'s own error name', () => {
  assert.throws(
    () => normalizeCivitaiModelPage({ error: { name: 'ZodError', message: 'Invalid sort value' } }),
    (error) => error.message === 'Invalid sort value' && error.code === 'ZodError',
  )
})

test('versions, primary file and NSFW level resolve for the detail panel', () => {
  const model = normalizeCivitaiModel({
    id: 7,
    name: 'Thing',
    type: 'Checkpoint',
    modelVersions: [
      { id: 11, name: 'v1', nsfwLevel: 'None', files: [{ id: 1, name: 'a.safetensors', sizeKB: 1 }], images: [] },
      {
        id: 12, name: 'v2', nsfwLevel: 'Mature',
        files: [
          { id: 2, name: 'b.pruned.safetensors', sizeKB: 2, type: 'Pruned Model' },
          { id: 3, name: 'b.safetensors', sizeKB: 3, type: 'Model', primary: true },
        ],
        images: [{ url: 'https://image.civitai.com/b.jpg', nsfwLevel: 'Mature' }],
      },
    ],
  })
  assert.equal(civitaiVersionOf(model, 12).name, 'v2')
  assert.equal(civitaiVersionOf(model, 9999).id, 11)
  assert.equal(primaryCivitaiFile(civitaiVersionOf(model, 12)).id, 3)
  assert.equal(civitaiNsfwLevel(model), 'Mature')
  assert.equal(shouldFlagCivitaiCard(model, { nsfwEnabled: false }), true)
  assert.equal(shouldFlagCivitaiCard(model, { nsfwEnabled: true }), false)
  assert.equal(shouldFlagCivitaiCard({ nsfw: false, versions: [] }, { nsfwEnabled: false }), false)
  assert.equal(shouldFlagCivitaiCard({ nsfw: true, versions: [] }, { nsfwEnabled: false }), true)
})

test('sort counts as KB and formats for the file rows', () => {
  assert.equal(civitaiSizeBytes(144179.2), 147639501)
  assert.equal(civitaiSizeBytes('0'), 0)
  assert.equal(civitaiSizeBytes('nope'), 0)
  assert.equal(formatCivitaiSize(147639501), '141 MB')
  assert.equal(formatCivitaiSize(2048), '2.0 KB')
  assert.equal(formatCivitaiSize(0), '')
})

test('types map onto ComfyUI model folders, workflows excluded', () => {
  assert.equal(civitaiTargetSubdir('Checkpoint'), 'checkpoints')
  assert.equal(civitaiTargetSubdir('lora'), 'loras')
  assert.equal(civitaiTargetSubdir('DoRA'), 'loras')
  assert.equal(civitaiTargetSubdir('TextualInversion'), 'embeddings')
  assert.equal(civitaiTargetSubdir('VAE'), 'vae')
  assert.equal(civitaiTargetSubdir('Upscaler'), 'ESRGAN')
  assert.equal(civitaiTargetSubdir('Workflows'), '')
  assert.equal(civitaiTargetSubdir('MotionModule'), '')
})

test('install descriptors drop paths, lowercase the hash and carry the sizes', () => {
  const task = buildCivitaiInstallTask({
    model: { id: 1, name: 'My LoRA', type: 'LORA' },
    version: { id: 2883731, name: 'v2' },
    file: { id: 2763986, name: '../../etc/passwd.safetensors', sizeKB: 1024, sha256: 'ABC123' },
    targetSubdir: 'loras',
  })
  assert.deepEqual(task.civitai, { versionId: 2883731, fileId: 2763986 })
  assert.equal(task.filename, 'passwd.safetensors')
  assert.equal(task.targetSubdir, 'loras')
  assert.equal(task.sha256, 'abc123')
  assert.equal(task.sizeBytes, 1048576)
  assert.equal(task.displayName, 'My LoRA — v2')

  const overridden = buildCivitaiInstallTask({
    model: { name: 'W' }, version: { id: 5 }, file: { id: 6, name: 'w.json' }, targetSubdir: 'loras', absoluteTargetDir: 'D:/Comfy/user/default/workflows',
  })
  assert.equal(overridden.targetSubdir, '')
  assert.equal(overridden.absoluteTargetDir, 'D:/Comfy/user/default/workflows')
  assert.throws(() => buildCivitaiInstallTask({ version: {}, file: { id: 1 } }), /version/i)
  assert.throws(() => buildCivitaiInstallTask({ version: { id: 1 }, file: {} }), /file/i)
})

test('file names never escape the target folder', () => {
  assert.equal(safeCivitaiFilename('a/b/c.safetensors'), 'c.safetensors')
  assert.equal(safeCivitaiFilename('..\\..\\x.ckpt'), 'x.ckpt')
  assert.equal(safeCivitaiFilename(''), 'civitai-model.safetensors')
  assert.equal(safeCivitaiFilename('bad:name?.pt'), 'bad_name_.pt')
  assert.equal(safeCivitaiFilename('.hidden.pt'), 'hidden.pt')
})

test('descriptions become plain text, never markup', () => {
  const text = civitaiHtmlToText('<p>Hello <strong>world</strong></p><script>alert(1)</script><p>Line &amp; two<br>three</p>')
  assert.equal(text.includes('<'), false)
  assert.equal(text.includes('alert'), false)
  assert.equal(text, 'Hello world\nLine & two\nthree')
  assert.equal(civitaiHtmlToText(''), '')
})

test('enums fall back to the built-in base models when the API is unreachable', () => {
  assert.deepEqual(civitaiEnumOptions({ BaseModel: ['SDXL 1.0'] }).baseModels, ['SDXL 1.0'])
  assert.deepEqual(civitaiEnumOptions(null).baseModels, [...CIVITAI_FALLBACK_BASE_MODELS])
  assert.ok(civitaiEnumOptions(null).types.includes('ComfyWorkflows'))
})

test('enums accept an already-mapped payload so newer base models reach the UI', () => {
  assert.deepEqual(civitaiEnumOptions({ baseModels: ['MiniMax H3'] }).baseModels, ['MiniMax H3'])
  assert.deepEqual(
    civitaiEnumOptions({ baseModels: ['MiniMax H3'], types: ['Checkpoint'] }).types,
    civitaiEnumOptions(null).types,
  )
  assert.deepEqual(civitaiEnumOptions({ baseModels: [] }).baseModels, [...CIVITAI_FALLBACK_BASE_MODELS])
  assert.deepEqual(civitaiEnumOptions({ BaseModel: [{ name: 'Wan Video 2.2' }] }).baseModels, ['Wan Video 2.2'])
})

test('installed detection: same SHA-256 wins, whatever the file is called', () => {
  const sha = 'B'.repeat(64)
  const match = matchCivitaiInstalledFile(
    { filename: 'motion.safetensors', sizeBytes: 5000, sha256: sha },
    [{ name: 'renamed.safetensors', path: '/m/renamed.safetensors', size: 5000, sha256: sha.toLowerCase() }],
  )
  assert.equal(match.state, 'installed')
  assert.equal(match.matchedBy, 'sha256')
  assert.equal(match.entry.path, '/m/renamed.safetensors')
  assert.equal(normalizeCivitaiSha256('not-a-hash'), '')
})

test('installed detection: same name and size is the cheap pre-check', () => {
  const big = 2048 * 1024 * 1024
  const file = { filename: 'Motion.safetensors', sizeBytes: big, sha256: 'a'.repeat(64) }
  const match = matchCivitaiInstalledFile(file, [{ name: 'motion.safetensors', path: '/m/motion.safetensors', size: big + 300 }])
  assert.equal(match.state, 'installed')
  assert.equal(match.matchedBy, 'name-size')
  assert.ok(big > CIVITAI_NAME_SIZE_HASH_LIMIT_BYTES)
  assert.ok(civitaiSizesMatch(1000, 1500))
  assert.ok(!civitaiSizesMatch(1000, 5000))
  assert.ok(!civitaiSizesMatch(0, 0), 'an unknown size never matches')

  // No size from CivitAI: the name alone decides, as the installer's skip does.
  const nameOnly = matchCivitaiInstalledFile({ filename: 'wf.json' }, [{ name: 'wf.json', path: '/w/wf.json', size: 10 }])
  assert.equal(nameOnly.matchedBy, 'name')
})

test('installed detection: a same-name file of another size is not the file', () => {
  const match = matchCivitaiInstalledFile(
    { filename: 'motion.safetensors', sizeBytes: 500000, sha256: 'a'.repeat(64) },
    [{ name: 'motion.safetensors', path: '/m/motion.safetensors', size: 10 }],
  )
  assert.equal(match.installed, false)
  assert.equal(match.state, 'missing')
  assert.equal(match.nameTaken, true)

  const hashed = matchCivitaiInstalledFile(
    { filename: 'motion.safetensors', sizeBytes: 500000, sha256: 'a'.repeat(64) },
    [{ name: 'motion.safetensors', path: '/m/motion.safetensors', size: 500000, sha256: 'c'.repeat(64) }],
  )
  assert.equal(hashed.installed, false, 'a known different hash beats name + size')
  assert.equal(hashed.nameTaken, true)
})

// E2E civitai-byok r1: a different small file with the right name and size
// counted as installed, so it could never be replaced from the app.
test('installed detection: a small same-name, same-size file is hashed first', () => {
  const file = { filename: 'easynegative.pt', sizeBytes: 25323, sha256: '6'.repeat(64) }
  const onDisk = { name: 'easynegative.pt', path: '/e/easynegative.pt', size: 25323 }
  const first = matchCivitaiInstalledFile(file, [onDisk])
  assert.equal(first.state, 'hash-needed')
  assert.equal(first.installed, false)
  assert.deepEqual(first.hashCandidates, [onDisk])
  assert.equal(first.nameTaken, false, 'not known to differ until hashed')

  const wrong = matchCivitaiInstalledFile(file, [{ ...onDisk, sha256: 'd'.repeat(64) }])
  assert.equal(wrong.installed, false)
  assert.equal(wrong.nameTaken, true)
  const right = matchCivitaiInstalledFile(file, [{ ...onDisk, sha256: '6'.repeat(64) }])
  assert.equal(right.installed, true)
  assert.equal(right.matchedBy, 'sha256')
  // No published hash: name + size still decides.
  assert.equal(matchCivitaiInstalledFile({ filename: 'easynegative.pt', sizeBytes: 25323 }, [onDisk]).matchedBy, 'name-size')
})

test('installed detection: only same-size files with an unknown hash are hashed', () => {
  const file = { filename: 'motion.safetensors', sizeBytes: 500000, sha256: 'a'.repeat(64) }
  const entries = [
    { name: 'other.safetensors', path: '/m/other.safetensors', size: 500100 },
    { name: 'small.safetensors', path: '/m/small.safetensors', size: 12 },
    { name: 'known.safetensors', path: '/m/known.safetensors', size: 500000, sha256: 'd'.repeat(64) },
  ]
  const match = matchCivitaiInstalledFile(file, entries)
  assert.equal(match.state, 'hash-needed')
  assert.deepEqual(match.hashCandidates.map((entry) => entry.name), ['other.safetensors'])

  const many = Array.from({ length: 20 }, (_, index) => ({ name: `f${index}`, path: `/m/f${index}`, size: 500000 }))
  assert.equal(matchCivitaiInstalledFile(file, many).hashCandidates.length, CIVITAI_MAX_HASH_CANDIDATES)

  // Without a published hash there is nothing to hash against.
  const noSha = matchCivitaiInstalledFile({ filename: 'x', sizeBytes: 500000 }, entries)
  assert.equal(noSha.state, 'missing')
  assert.equal(matchCivitaiInstalledFile(file, []).state, 'missing')
})

test('the license badge reads allowCommercialUse without promising more than CivitAI says', () => {
  assert.deepEqual(civitaiCommercialUse({ allowCommercialUse: ['Image', 'RentCivit', 'Rent', 'Sell'] }), {
    status: 'allowed',
    uses: ['Image', 'RentCivit', 'Rent', 'Sell'],
  })
  assert.deepEqual(civitaiCommercialUse({ allowCommercialUse: ['Image'] }), { status: 'allowed', uses: ['Image'] })
  assert.deepEqual(civitaiCommercialUse({ allowCommercialUse: ['None'] }), { status: 'not-allowed', uses: [] })
  // Older payloads carry a single string.
  assert.deepEqual(civitaiCommercialUse({ allowCommercialUse: 'Sell' }), { status: 'allowed', uses: ['Sell'] })
  assert.deepEqual(civitaiCommercialUse({ allowCommercialUse: 'None' }), { status: 'not-allowed', uses: [] })
  assert.deepEqual(civitaiCommercialUse({}), { status: 'unknown', uses: [] })
  // E2E civitai-byok r1: current CivitAI sends [] (model 58390), not 'None',
  // when every commercial permission is unticked.
  assert.deepEqual(civitaiCommercialUse({ allowCommercialUse: [] }), { status: 'not-allowed', uses: [] })
  assert.equal(civitaiCommercialUse(normalizeCivitaiModel({ id: 58390, allowCommercialUse: [] })).status, 'not-allowed')
  assert.equal(civitaiCommercialUse(normalizeCivitaiModel({ id: 2 })).status, 'unknown')
  assert.deepEqual(civitaiCommercialUse(null), { status: 'unknown', uses: [] })
  // Through the normalizer, as the cards receive it.
  assert.equal(civitaiCommercialUse(normalizeCivitaiModel({ id: 1, allowCommercialUse: ['None'] })).status, 'not-allowed')
})

test('favorites=true is only sent when asked for', () => {
  assert.match(buildCivitaiModelsQuery({ favorites: true }), /(^|&)favorites=true(&|$)/)
  assert.doesNotMatch(buildCivitaiModelsQuery({}), /favorites/)
  assert.doesNotMatch(buildCivitaiModelsQuery({ favorites: 'true' }), /favorites/)
})

// E2E civitai-byok r2: the card said "No commercial use" while the detail pane
// only showed a generic note, and allowed models listed CivitAI's raw ids
// ("Image, RentCivit, Rent, Sell, SellMerge").
test('the detail pane license line matches the card verdict in plain words', async () => {
  const { civitaiLicenseSummary, civitaiCommercialUseLabel } = await import('./civitaiModels.mjs')
  const denied = civitaiLicenseSummary(normalizeCivitaiModel({ id: 58390, allowCommercialUse: [] }))
  assert.equal(denied.status, 'not-allowed')
  assert.match(denied.text, /No commercial use/)

  const allowed = civitaiLicenseSummary(normalizeCivitaiModel({ id: 7808, allowCommercialUse: ['Image', 'RentCivit', 'Rent', 'Sell', 'SellMerge'] }))
  assert.equal(allowed.status, 'allowed')
  for (const raw of ['RentCivit', 'SellMerge', 'Image,', 'Sell,']) assert.equal(allowed.text.includes(raw), false, `raw id ${raw} leaked`)
  assert.match(allowed.text, /sell images you make with it/)
  assert.equal(civitaiCommercialUseLabel('BrandNewThing'), 'brand new thing')

  assert.equal(civitaiLicenseSummary({}).status, 'unknown')

  const fs = await import('node:fs')
  const modal = fs.readFileSync(new URL('../components/civitai/CivitaiBrowserModal.jsx', import.meta.url), 'utf8')
  assert.doesNotMatch(modal, /allowCommercialUse\.join/, 'the detail pane must not print raw permission ids')
  assert.match(modal, /civitaiLicenseSummary\(/)
})
