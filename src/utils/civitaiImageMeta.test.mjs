// CivitAI Phase 2: example-image generation data. The fixtures in
// tests/fixtures/civitai-images.json are live /api/v1/images responses
// (2026-12-13, anonymous, trimmed), so these tests pin the real shapes:
// flat and nested meta, `comfy` as a JSON string, `workflow: "txt2img"`.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  civitaiImageGuid,
  civitaiImagesUrl,
  civitaiPromptDraft,
  civitaiPromptFromApiGraph,
  civitaiVersionHasMeta,
  civitaiWorkflowImportNames,
  isComfyApiGraph,
  isComfyUiGraph,
  matchCivitaiShowcase,
  normalizeCivitaiImageMeta,
  normalizeCivitaiImagePage,
  parseCivitaiComfyMeta,
  readCivitaiImageMeta,
} from './civitaiImageMeta.mjs'

const fixtures = JSON.parse(fs.readFileSync(new URL('../../tests/fixtures/civitai-images.json', import.meta.url), 'utf8'))
const listItem = (id) => fixtures.list.items.find((item) => item.id === id)

test('images URL: withMeta is always on, one image goes through ?imageId= (there is no /images/{id} route)', () => {
  const one = new URL(civitaiImagesUrl({ imageId: 151371439 }))
  assert.equal(one.origin + one.pathname, 'https://civitai.com/api/v1/images')
  assert.equal(one.searchParams.get('imageId'), '151371439')
  assert.equal(one.searchParams.get('withMeta'), 'true')
  assert.equal(one.searchParams.get('nsfw'), 'None')
  assert.equal(one.searchParams.get('modelVersionId'), null)

  const page = new URL(civitaiImagesUrl({ modelVersionId: 2883731, username: 'WAI0731', nsfw: true, cursor: 'feed:1:2' }))
  assert.equal(page.searchParams.get('modelVersionId'), '2883731')
  assert.equal(page.searchParams.get('username'), 'WAI0731')
  assert.equal(page.searchParams.get('nsfw'), 'X')
  assert.equal(page.searchParams.get('limit'), '24')
  assert.equal(page.searchParams.get('cursor'), 'feed:1:2')
  assert.equal(page.searchParams.get('withMeta'), 'true')

  assert.equal(civitaiImagesUrl({}), '')
  assert.equal(civitaiImagesUrl({ modelVersionId: -4 }), '')
  assert.equal(civitaiImagesUrl({ imageId: 'abc' }), '')
  // A truthy non-boolean is not consent for mature content.
  assert.equal(new URL(civitaiImagesUrl({ modelVersionId: 1, nsfw: 'yes' })).searchParams.get('nsfw'), 'None')
})

test('meta is read flat (list queries) and nested (the imageId query); null meta is none', () => {
  assert.equal(readCivitaiImageMeta(listItem(151414820)).seed, 1884924758)
  const nested = fixtures.single.items[0]
  assert.equal(typeof nested.meta.meta, 'object')
  assert.equal(readCivitaiImageMeta(nested).seed, 890199630135196)
  assert.equal(readCivitaiImageMeta(listItem(151514908)), null)
  assert.equal(readCivitaiImageMeta({ meta: {} }), null)
  assert.equal(readCivitaiImageMeta(null), null)
})

test('meta.comfy is a JSON string with the UI workflow and the API prompt', () => {
  const comfy = parseCivitaiComfyMeta(readCivitaiImageMeta(listItem(151371439)))
  assert.ok(isComfyUiGraph(comfy.workflow))
  assert.ok(isComfyApiGraph(comfy.apiPrompt))

  const workflowOnly = parseCivitaiComfyMeta(readCivitaiImageMeta(listItem(151557418)))
  assert.ok(isComfyUiGraph(workflowOnly.workflow))
  assert.equal(workflowOnly.apiPrompt, null)

  assert.deepEqual(parseCivitaiComfyMeta({ comfy: '{not json' }), { workflow: null, apiPrompt: null })
  assert.deepEqual(parseCivitaiComfyMeta({ comfy: '{"workflow":{"nodes":[]}}' }), { workflow: null, apiPrompt: null })
  assert.ok(parseCivitaiComfyMeta({ comfy: { workflow: { nodes: [{ id: 1 }] } } }).workflow)
})

test('CivitAI generator meta ("workflow": "txt2img") is not a ComfyUI workflow', () => {
  const meta = readCivitaiImageMeta(listItem(151370187))
  assert.equal(meta.workflow, 'txt2img')
  const image = normalizeCivitaiImageMeta(listItem(151370187))
  assert.equal(image.hasWorkflow, false)
  assert.equal(image.hasPrompt, true)
})

test('a page keeps only images with something to reuse and never ships workflow graphs', () => {
  const page = normalizeCivitaiImagePage(fixtures.list)
  assert.deepEqual(page.images.map((image) => image.id), [151414820, 151371439, 151370187, 151557418])
  assert.equal(page.nextCursor, fixtures.list.metadata.nextCursor)
  for (const image of page.images) {
    assert.equal('workflow' in image, false)
    assert.match(image.url, /^https:\/\/image\.civitai\.com\//)
    assert.equal(image.nsfwLevel, 'None')
  }
  const plain = page.images[0]
  assert.equal(plain.hasPrompt, true)
  assert.match(plain.prompt, /^Retro screen-print/)
  assert.equal(plain.steps, 25)
  assert.equal(plain.sampler, 'euler')
  assert.equal(plain.guid, '1d5e704b-beeb-44db-bb92-8532d66d050d')

  const comfyOnly = page.images[1]
  assert.equal(comfyOnly.hasWorkflow, true)
  // The live graph loads its positive prompt from a text file: no guess.
  assert.equal(comfyOnly.hasPrompt, false)
  assert.match(comfyOnly.negativePrompt, /^blotchy color patches/)
})

test('the one-image call carries the UI workflow', () => {
  const page = normalizeCivitaiImagePage(fixtures.single, { includeWorkflow: true })
  assert.equal(page.images.length, 1)
  assert.equal(page.images[0].id, 151371439)
  assert.ok(Array.isArray(page.images[0].workflow.nodes))
})

test('a CivitAI error body is thrown, not read as "no examples"', () => {
  assert.throws(
    () => normalizeCivitaiImagePage({ error: { name: 'ZodError', issues: [{ message: 'Invalid enum value' }] } }),
    (error) => error.code === 'ZodError' && /Invalid enum value/.test(error.message),
  )
  assert.deepEqual(normalizeCivitaiImagePage(null), { images: [], nextCursor: '' })
})

test('API-graph prompt: follow the sampler positive link, never the negative side', () => {
  const graph = {
    1: { class_type: 'KSampler', inputs: { positive: ['2', 0], negative: ['3', 0] } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: ['4', 0], clip: ['9', 0] } },
    3: { class_type: 'CLIPTextEncode', inputs: { text: 'a much much longer negative prompt that must never win', clip: ['9', 0] } },
    4: { class_type: 'PrimitiveStringMultiline', inputs: { value: 'a lighthouse at dusk' } },
  }
  assert.equal(civitaiPromptFromApiGraph(graph), 'a lighthouse at dusk')

  // One encoder wired to both sides (seen live): ambiguous, so nothing.
  const shared = {
    1: { class_type: 'KSampler', inputs: { positive: ['2', 0], negative: ['2', 0] } },
    2: { class_type: 'TextEncodeQwenImage', inputs: { prompt: 'photo', negative_prompt: 'blurry' } },
  }
  assert.equal(civitaiPromptFromApiGraph(shared), '')

  // Loaded from a file on the creator's disk: nothing to reuse.
  const fromFile = {
    1: { class_type: 'KSampler', inputs: { positive: ['2', 0] } },
    2: { class_type: 'CLIPTextEncode', inputs: { text: ['3', 0] } },
    3: { class_type: 'LoadTextFile', inputs: { file_path: 'G:/ComfyUI/input/prompt.txt' } },
  }
  assert.equal(civitaiPromptFromApiGraph(fromFile), '')
  assert.equal(civitaiPromptFromApiGraph(null), '')
})

test('showcase matching: the version images (no ids) match the creator examples by URL GUID', () => {
  const version = fixtures.showcaseVersion
  assert.equal(civitaiVersionHasMeta(version), true)
  assert.equal(civitaiVersionHasMeta({ images: [{ hasMeta: false }] }), false)
  assert.equal(civitaiVersionHasMeta(null), false)

  const examples = normalizeCivitaiImagePage(fixtures.showcase).images
  assert.equal(examples.length, 3)
  const matched = matchCivitaiShowcase(version.images, examples)
  assert.deepEqual(matched.map((image) => image.guid), version.images.slice(0, 3).map((image) => civitaiImageGuid(image.url)))

  const stranger = { ...examples[0], id: 9, guid: '00000000-0000-0000-0000-000000000000' }
  assert.deepEqual(matchCivitaiShowcase(version.images, [...examples, stranger]).map((image) => image.id), examples.map((image) => image.id))
  // Nothing matches → keep what the creator shared rather than show nothing.
  assert.deepEqual(matchCivitaiShowcase(version.images, [stranger]), [stranger])
  assert.deepEqual(matchCivitaiShowcase([], examples), examples)
  assert.equal(civitaiImageGuid('https://example.com/no-guid.png'), '')
})

test('"Use prompt" makes a prompt-library draft; the import names point back at the image', () => {
  assert.deepEqual(civitaiPromptDraft({ prompt: '  a red kite  ' }), { draftText: 'a red kite', draftCategory: 'shot' })
  assert.equal(civitaiPromptDraft({ prompt: '' }), null)
  assert.equal(civitaiPromptDraft(null), null)

  assert.deepEqual(civitaiWorkflowImportNames({ image: { id: 151371439 }, modelName: 'Krea 2 Style' }), {
    name: 'civitai-image-151371439',
    title: 'Krea 2 Style (example 151371439)',
    sourceUrl: 'https://civitai.com/images/151371439',
  })
  assert.deepEqual(civitaiWorkflowImportNames({}), { name: 'civitai-image-workflow', title: 'CivitAI example', sourceUrl: '' })
})
