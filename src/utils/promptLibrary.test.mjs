import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import {
  STARTER_PROMPTS,
  extractBlanks,
  fillBlanks,
  isPackPromptFile,
  musicVideoShotBlankValues,
  normalizeMyPrompt,
  packFileToPrompt,
  parseLibraryFile,
  presetBlankValues,
  searchPrompts,
  serializeLibraryFile,
  shortFilmBlankValues,
  suggestionsForBlank,
  titleFromText,
} from './promptLibrary.mjs'

test('extractBlanks lists each blank once, ignoring case and spacing', () => {
  const blanks = extractBlanks('Close-up of {Character}, then {character} meets {other_character} in {scene count} scenes. {not a blank because it is far too long to be one at all}')
  assert.deepEqual(blanks.map((item) => item.key), ['character', 'other character', 'scene count'])
  assert.equal(blanks[0].label, 'Character')
})

test('extractBlanks ignores JSON-like braces and empty braces', () => {
  assert.deepEqual(extractBlanks('{"a": 1} {} { } {1st}'), [])
})

test('fillBlanks swaps values and reports the blanks left empty', () => {
  const result = fillBlanks('{character} runs through {location} at {time of day}.', { Character: 'Mara', time_of_day: 'dawn', location: '  ' })
  assert.equal(result.text, 'Mara runs through {location} at dawn.')
  assert.deepEqual(result.missing, ['location'])
})

test('fillBlanks replaces every use of the same blank', () => {
  assert.equal(fillBlanks('{name} and {Name}', { name: 'Ari' }).text, 'Ari and Ari')
})

test('normalizeMyPrompt cleans fields and refuses empty text', () => {
  assert.equal(normalizeMyPrompt({ title: 'x', text: '   ' }), null)
  const prompt = normalizeMyPrompt({ text: 'A rainy rooftop at night\nmore', category: 'SHOT', tags: 'Noir, noir, rain' }, 1000)
  assert.equal(prompt.source, 'mine')
  assert.equal(prompt.category, 'shot')
  assert.deepEqual(prompt.tags, ['noir', 'rain'])
  assert.equal(prompt.title, 'A rainy rooftop at night')
  assert.match(prompt.id, /^mine:/)
  assert.equal(normalizeMyPrompt({ text: 'x', category: 'weird' }).category, 'other')
})

test('normalizeMyPrompt keeps a valid id and replaces a forged one', () => {
  assert.equal(normalizeMyPrompt({ id: 'mine:abcd-1234', text: 'x' }).id, 'mine:abcd-1234')
  assert.notEqual(normalizeMyPrompt({ id: 'starter:shot-closeup', text: 'x' }).id, 'starter:shot-closeup')
})

test('titleFromText uses the first line and shortens long ones', () => {
  assert.equal(titleFromText('\n\n  Hello there  \nsecond'), 'Hello there')
  assert.ok(titleFromText('a'.repeat(100)).endsWith('…'))
  assert.equal(titleFromText(''), 'Untitled prompt')
})

test('library file round-trips and drops bad data instead of throwing', () => {
  const mine = normalizeMyPrompt({ text: 'My prompt', category: 'idea' }, 5)
  const saved = serializeLibraryFile({ prompts: [mine, { ...STARTER_PROMPTS[0] }], favorites: ['starter:shot-closeup', 'starter:shot-closeup'], used: { [mine.id]: 9 } })
  const parsed = parseLibraryFile(saved)
  assert.equal(parsed.prompts.length, 1, 'only the user prompts are written')
  assert.equal(parsed.prompts[0].text, 'My prompt')
  assert.deepEqual(parsed.favorites, ['starter:shot-closeup'])
  assert.deepEqual(parsed.used, { [mine.id]: 9 })
  assert.deepEqual(parseLibraryFile('not json'), { prompts: [], favorites: [], used: {} })
  assert.deepEqual(parseLibraryFile({ prompts: 'x', favorites: {}, used: [] }).prompts, [])
})

test('isPackPromptFile accepts prompt text files but not read-mes or other files', () => {
  assert.ok(isPackPromptFile('prompts/rooftop_scene.txt'))
  assert.ok(isPackPromptFile('style.md'))
  assert.ok(!isPackPromptFile('README.txt'))
  assert.ok(!isPackPromptFile('docs/License.md'))
  assert.ok(!isPackPromptFile('story.fountain'))
  assert.ok(!isPackPromptFile('shots.csv'))
})

test('packFileToPrompt makes a read-only prompt with a stable id', () => {
  const prompt = packFileToPrompt({ slug: 'seedance-kit', packName: 'Seedance Kit', relPath: 'prompts\\negative_video.txt', text: 'flicker, jitter', importedAt: '2026-10-17T00:00:00Z' })
  assert.equal(prompt.id, 'pack:seedance-kit/prompts/negative_video.txt')
  assert.equal(prompt.source, 'pack')
  assert.equal(prompt.category, 'negative')
  assert.equal(prompt.title, 'Negative video')
  assert.deepEqual(prompt.tags, ['seedance kit'])
  assert.equal(packFileToPrompt({ slug: 's', relPath: 'a.txt', text: '  ' }), null)
})

test('searchPrompts ranks title matches first and needs every word', () => {
  const prompts = STARTER_PROMPTS
  const results = searchPrompts(prompts, { query: 'close-up' })
  assert.equal(results[0].id, 'starter:shot-closeup')
  assert.ok(searchPrompts(prompts, { query: 'noir zebra' }).length === 0)
  assert.ok(searchPrompts(prompts, { query: 'music' }).every((item) => item.category === 'music' || /music/i.test(item.title + item.text + item.tags.join(' '))))
})

test('searchPrompts views: favorites, recent, source and category', () => {
  const prompts = STARTER_PROMPTS
  const favorites = ['starter:style-noir']
  const used = { 'starter:shot-action': 2, 'starter:music-song': 5 }
  assert.deepEqual(searchPrompts(prompts, { view: 'favorites', favorites }).map((item) => item.id), ['starter:style-noir'])
  assert.deepEqual(searchPrompts(prompts, { view: 'recent', used }).map((item) => item.id), ['starter:music-song', 'starter:shot-action'])
  assert.ok(searchPrompts(prompts, { view: 'negative' }).every((item) => item.category === 'negative'))
  assert.equal(searchPrompts(prompts, { view: 'mine' }).length, 0)
  const all = searchPrompts(prompts, { favorites, used })
  assert.equal(all[0].id, 'starter:style-noir', 'favorites first')
  assert.equal(all[1].id, 'starter:music-song', 'then most recently used')
})

test('starter prompts have unique ids, known categories and valid blanks', () => {
  const ids = new Set()
  for (const item of STARTER_PROMPTS) {
    assert.ok(!ids.has(item.id), item.id)
    ids.add(item.id)
    assert.match(item.id, /^starter:[a-z0-9-]+$/)
    assert.notEqual(item.category, 'other')
    assert.ok(item.text.length > 20)
    // No unbalanced braces: everything in braces must be a valid blank.
    const braces = item.text.match(/\{[^}]*\}/g) || []
    assert.equal(braces.length, item.text.split('{').length - 1, `${item.id} has an unclosed brace`)
    assert.equal(extractBlanks(item.text).length, new Set(braces.map((b) => b.slice(1, -1).trim().toLowerCase().replace(/[\s_-]+/g, ' '))).size, `${item.id} has an invalid blank`)
  }
  assert.ok(STARTER_PROMPTS.length >= 20)
})

test('suggestionsForBlank offers cast names for character blanks only', () => {
  assert.deepEqual(suggestionsForBlank('character', { castNames: ['Mara', 'Leo'] }), ['Mara', 'Leo'])
  assert.deepEqual(suggestionsForBlank('other character', { castNames: ['Mara'] }), ['Mara'])
  assert.deepEqual(suggestionsForBlank('location', { castNames: ['Mara'] }), [])
})

const FILM_CAST = [
  { id: 'c1', slug: 'james', name: 'James', visualNotes: 'Early 30s, denim jacket.' },
  { id: 'c2', slug: 'mara', name: 'Mara', visualNotes: 'Late 20s, black raincoat.' },
]
const FILM_PLACES = [
  { id: 'l1', slug: 'room_12', name: 'Room 12', description: 'Motel room.' },
  { id: 'l2', slug: 'hallway', name: 'Second floor hallway', description: '' },
]

test('presetBlankValues keeps only the blanks a prompt has, matched like fillBlanks', () => {
  const blanks = extractBlanks('Close-up of {Character} in {time_of_day} light at {location}.')
  const values = presetBlankValues(blanks, { character: 'Mara', 'Location': '  Room 12 ', mood: 'tense', 'time of day': '' })
  assert.deepEqual(values, { character: 'Mara', location: 'Room 12' })
  assert.deepEqual(presetBlankValues(blanks, null), {})
})

test('shortFilmBlankValues fills a shot template from the Short Film shot object', () => {
  const shot = { id: 's3', scene: 'INT. ROOM 12 - NIGHT', title: 'Mara at the window', type: 'close-up', characterSlug: 'mara', locationSlug: 'room_12' }
  const values = shortFilmBlankValues({ draft: { title: 'Vacancy', premise: 'A motel guest knows too much.', runtimeSeconds: 90 }, characters: FILM_CAST, locations: FILM_PLACES, shot })
  assert.equal(values.character, 'Mara')
  assert.equal(values['other character'], 'James')
  assert.equal(values.location, 'Room 12')
  assert.equal(values.look, 'Late 20s, black raincoat.')
  assert.equal(values.characters, 'James, Mara')
  assert.equal(values.length, '2')
  const twoShot = STARTER_PROMPTS.find((item) => item.id === 'starter:shot-two-shot')
  const filled = fillBlanks(twoShot.text, presetBlankValues(extractBlanks(twoShot.text), values))
  assert.match(filled.text, /^Medium two-shot of Mara and James facing each other in Room 12,/)
  assert.deepEqual(filled.missing, [])
})

test('shortFilmBlankValues leaves character and location empty when the shot has none', () => {
  const values = shortFilmBlankValues({ draft: {}, characters: FILM_CAST, locations: FILM_PLACES, shot: { id: 's1', title: 'Rain on the sign', scene: 'EXT. MOTEL' } })
  assert.equal(values.character, undefined)
  assert.equal(values.location, undefined)
  assert.equal(values.subject, 'Rain on the sign')
  assert.equal(values['scene description'], 'EXT. MOTEL')
})

test('shortFilmBlankValues without a shot uses the first cast member and location', () => {
  const values = shortFilmBlankValues({ draft: { premise: 'A storm traps two strangers.' }, characters: FILM_CAST, locations: FILM_PLACES })
  assert.equal(values.character, 'James')
  assert.equal(values.location, 'Room 12')
  assert.equal(values.premise, 'A storm traps two strangers.')
  assert.equal(values.topic, 'A storm traps two strangers.')
  assert.deepEqual(shortFilmBlankValues(), {})
})

test('musicVideoShotBlankValues uses the scene label and lyric moment', () => {
  assert.deepEqual(musicVideoShotBlankValues({ scriptLyricMoment: 'You paint your eyelids', scriptShotLabel: 'Shot 2' }, { label: 'Rooftop at dusk' }), {
    scene: 'Rooftop at dusk',
    'scene description': 'Rooftop at dusk',
    location: 'Rooftop at dusk',
    lyric: 'You paint your eyelids',
    lyrics: 'You paint your eyelids',
  })
  assert.deepEqual(musicVideoShotBlankValues(), {})
})

test('musicVideoShotBlankValues fills the shipped shot prompts from the shot', () => {
  const shot = { scriptLyricMoment: 'Swollen sound', scriptShotLabel: 'Shot 3', resolvedArtistLabels: ['Rose', 'Jake'] }
  const values = musicVideoShotBlankValues(shot, { label: 'Neon alley' })
  assert.equal(values.character, 'Rose')
  assert.equal(values.subject, 'Rose')
  assert.equal(values['other character'], 'Jake')
  assert.equal(values.location, 'Neon alley')
  // The ready-made shot prompts about people and places (all but the product
  // shot) start with those blanks filled.
  const shotPrompts = STARTER_PROMPTS.filter((prompt) => prompt.category === 'shot')
  const prefilled = shotPrompts.filter((prompt) => [...prompt.text.matchAll(/\{([^}]+)\}/g)].some((match) => values[match[1]]))
  assert.ok(prefilled.length >= shotPrompts.length - 1, `only ${prefilled.length} of ${shotPrompts.length} shot prompts prefill`)
  for (const prompt of shotPrompts) {
    const blanks = [...prompt.text.matchAll(/\{([^}]+)\}/g)].map((match) => match[1])
    for (const blank of blanks.filter((key) => ['character', 'other character', 'location', 'subject'].includes(key))) {
      assert.ok(values[blank], `${prompt.id}: {${blank}} stays empty`)
    }
  }
})

// E2E round 2: a music video script under "Scene 1: Neon rooftop at night"
// left {location} empty. The parser dropped the heading text and the music
// planner labels each one-shot scene with the shot's own label.
test('music video shots under a Scene heading prefill {location} from it', async () => {
  const { parseStructuredDirectorScript } = await import('./yoloPlanning.js')
  const script = [
    'Scene 1: Neon rooftop at night',
    'Shot 1:',
    'Shot type: environmental b-roll',
    'Keyframe prompt: city lights below the rooftop',
    'Shot 2:',
    'Lyric moment: You paint your eyelids',
    'Keyframe prompt: Nova sings to the camera',
  ].join('\n')
  const scenes = parseStructuredDirectorScript(script, { takesPerAngle: 1 })
  assert.equal(scenes.length, 1)
  assert.equal(scenes[0].sceneLabel, 'Neon rooftop at night')

  // What buildMusicVideoPlanFromScript puts on each planned shot and scene.
  const shot = { scriptShotLabel: '', scriptSceneLabel: scenes[0].sceneLabel, scriptLyricMoment: 'You paint your eyelids' }
  const values = musicVideoShotBlankValues(shot, { label: '' })
  assert.equal(values.location, 'Neon rooftop at night')
  assert.equal(values.scene, 'Neon rooftop at night')

  // A shot label is not a place.
  const labelled = musicVideoShotBlankValues({ scriptShotLabel: 'Chorus close-up' }, { label: 'Chorus close-up' })
  assert.equal(labelled.location, undefined)
  assert.equal(musicVideoShotBlankValues({ scriptShotLabel: 'Chorus close-up', scriptSceneLabel: 'Neon alley' }, { label: 'Chorus close-up' }).location, 'Neon alley')
})

test('music video planner passes the scene heading to every shot', () => {
  const src = fs.readFileSync(new URL('../components/GenerateWorkspace.jsx', import.meta.url), 'utf8')
  const planner = src.slice(src.indexOf('function buildMusicVideoPlanFromScript('))
  assert.match(planner.slice(0, 20000), /scriptSceneLabel: String\(scene\?\.sceneLabel \|\| ''\)\.trim\(\)/)
})
