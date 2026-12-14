// AI site recipes carried in packs (electron/aiSiteRecipes.cjs): strict
// validation of a manifest's `aiSiteRecipes` list.
const test = require('node:test')
const assert = require('node:assert/strict')

const { RECIPE_LIMITS, aiSiteLabel, hasUnsafeText, validateAiSiteRecipe, validateAiSiteRecipes } = require('../electron/aiSiteRecipes.cjs')
const { JOB_SITES } = require('../electron/companionLink/jobs.cjs')

const good = (extra = {}) => ({
  id: 'noir-rain',
  title: 'Noir rain push-in',
  siteId: 'kling',
  kind: 'video',
  aspect: '16:9',
  promptTemplate: 'Wet street at night, neon reflections, slow push-in, 35mm.',
  notes: 'Works best with one reference still.',
  ...extra,
})

const reason = (raw) => validateAiSiteRecipe(raw).reason

test('a good recipe passes and keeps only known fields', () => {
  const checked = validateAiSiteRecipe(good({ extra: 'ignored', run: 'x' }))
  assert.equal(checked.ok, true)
  assert.deepEqual(checked.recipe, {
    id: 'noir-rain', title: 'Noir rain push-in', siteId: 'kling', kind: 'video', aspect: '16:9',
    promptTemplate: 'Wet street at night, neon reflections, slow push-in, 35mm.', notes: 'Works best with one reference still.',
  })
})

test('every site id comes from JOB_SITES; unknown ones are refused', () => {
  for (const site of JOB_SITES) {
    const checked = validateAiSiteRecipe(good({ siteId: site.id, kind: site.kinds[0], aspect: site.kinds[0] === 'audio' ? '' : '1:1' }))
    assert.equal(checked.ok, true, site.id)
  }
  assert.equal(reason(good({ siteId: 'evil-site' })), 'site')
  assert.equal(reason(good({ siteId: 'https://kling.ai/' })), 'site')
  assert.equal(reason(good({ siteId: undefined })), 'site')
  assert.equal(aiSiteLabel('suno'), 'Suno')
  assert.equal(aiSiteLabel('nope'), '')
})

test('kind must be one the site makes; missing kind takes the site default', () => {
  assert.equal(reason(good({ siteId: 'pika', kind: 'image' })), 'kind')
  assert.equal(reason(good({ kind: 'program' })), 'kind')
  assert.equal(validateAiSiteRecipe(good({ siteId: 'ideogram', kind: undefined })).recipe.kind, 'image')
  assert.equal(validateAiSiteRecipe(good({ siteId: 'suno', kind: undefined, aspect: undefined })).recipe.kind, 'audio')
})

test('aspect must be listed, and songs have none', () => {
  assert.equal(reason(good({ aspect: '2.39:1' })), 'aspect')
  assert.equal(reason(good({ aspect: 169 })), 'aspect')
  assert.equal(reason(good({ siteId: 'suno', kind: 'audio', aspect: '16:9' })), 'aspect')
  assert.equal(validateAiSiteRecipe(good({ aspect: undefined })).recipe.aspect, '')
})

test('ids, titles, prompts and notes have length caps and shapes', () => {
  assert.equal(reason(good({ id: '' })), 'id')
  assert.equal(reason(good({ id: '../x' })), 'id')
  assert.equal(reason(good({ id: 'a'.repeat(RECIPE_LIMITS.maxIdChars + 1) })), 'id')
  assert.equal(reason(good({ id: 7 })), 'id')
  assert.equal(reason(good({ title: '   ' })), 'title')
  assert.equal(reason(good({ title: 't'.repeat(RECIPE_LIMITS.maxTitleChars + 1) })), 'title')
  assert.equal(reason(good({ promptTemplate: '' })), 'prompt')
  assert.equal(reason(good({ promptTemplate: ['a'] })), 'prompt')
  assert.equal(reason(good({ promptTemplate: 'p'.repeat(RECIPE_LIMITS.maxPromptChars + 1) })), 'prompt')
  assert.equal(validateAiSiteRecipe(good({ promptTemplate: 'p'.repeat(RECIPE_LIMITS.maxPromptChars) })).ok, true)
  assert.equal(reason(good({ notes: 'n'.repeat(RECIPE_LIMITS.maxNotesChars + 1) })), 'notes')
  assert.equal(reason(good({ notes: { text: 'x' } })), 'notes')
  assert.equal(reason('recipe'), 'not-an-object')
})

test('control characters are cleaned; titles become one line', () => {
  const checked = validateAiSiteRecipe(good({ title: 'Rain\n\tshot\u0000', promptTemplate: 'line one\r\nline two\u0007' }))
  assert.equal(checked.recipe.title, 'Rain shot')
  assert.equal(checked.recipe.promptTemplate, 'line one\nline two')
})

test('no links, markup or scripts in any text field', () => {
  const unsafe = [
    'see https://example.com',
    'HTTP://EXAMPLE.COM',
    'go to www.example.com',
    'example.com/free-credits',
    'javascript:alert(1)',
    'javascript :alert(1)',
    'data:text/html;base64,AAAA',
    'file:///C:/Windows',
    '<script>alert(1)</script>',
    '<img src=x>',
    'x onerror=alert(1)',
    '${process.env.HOME}',
    'eval(atob("x"))',
    'document.cookie',
  ]
  for (const text of unsafe) {
    assert.ok(hasUnsafeText(text), text)
    assert.equal(reason(good({ promptTemplate: text })), 'unsafe-text', `prompt: ${text}`)
    assert.equal(reason(good({ notes: text })), 'unsafe-text', `notes: ${text}`)
  }
  assert.equal(reason(good({ title: 'Visit www.example.com' })), 'unsafe-text')
  const safe = [
    'A quiet document. Then rain: soft, cold.',
    'Shot 1: close-up, 16:9, f/1.4, 24 fps; e.g. noir mood, 3.5 s.',
    'Think about: the light. Mood data: grey.',
    'Low angle > high angle, 1 < 2',
  ]
  for (const text of safe) assert.equal(hasUnsafeText(text), false, text)
})

test('a list: order kept, bad and duplicate entries dropped with reasons, capped', () => {
  const result = validateAiSiteRecipes([
    good(),
    good({ id: 'NOIR-RAIN', title: 'dup' }),
    good({ id: 'b', siteId: 'evil' }),
    'nope',
    good({ id: 'c', siteId: 'suno', kind: 'audio', aspect: '', promptTemplate: 'lo-fi synthwave, warm pads' }),
  ])
  assert.deepEqual(result.recipes.map((item) => item.id), ['noir-rain', 'c'])
  assert.deepEqual(result.rejected.map((item) => [item.index, item.reason]), [[1, 'duplicate'], [2, 'site'], [3, 'not-an-object']])

  assert.deepEqual(validateAiSiteRecipes(undefined), { recipes: [], rejected: [] })
  assert.equal(validateAiSiteRecipes({ id: 'x' }).rejected[0].reason, 'not-a-list')

  const many = Array.from({ length: RECIPE_LIMITS.maxRecipes + 3 }, (_, index) => good({ id: `r${index}` }))
  const capped = validateAiSiteRecipes(many)
  assert.equal(capped.recipes.length, RECIPE_LIMITS.maxRecipes)
  assert.equal(capped.rejected.length, 3)
  assert.ok(capped.rejected.every((item) => item.reason === 'too-many'))
})

test('the .dspack format doc lists every AI Sites id a recipe may use', () => {
  const fs = require('node:fs')
  const path = require('node:path')
  const doc = fs.readFileSync(path.join(__dirname, '..', 'docs', 'DSPACK_FORMAT.md'), 'utf8')
  const row = doc.split(/\r?\n/).find((line) => line.startsWith('| `siteId` |'))
  assert.ok(row, 'DSPACK_FORMAT.md has a siteId row')
  const listed = [...row.matchAll(/`([a-z0-9-]+)`/g)].map((match) => match[1]).filter((id) => id !== 'siteId')
  const known = JOB_SITES.map((site) => site.id)
  assert.deepEqual([...listed].sort(), [...known].sort())
})
