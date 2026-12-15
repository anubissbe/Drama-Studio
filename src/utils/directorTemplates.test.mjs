import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DIRECTOR_TEMPLATES,
  applyDirectorTemplate,
  directorTemplatesForContent,
} from './directorTemplates.mjs'

test('every template fills the three brief fields', () => {
  for (const template of DIRECTOR_TEMPLATES) {
    const patch = applyDirectorTemplate(template)
    assert.deepEqual(Object.keys(patch).sort(), ['creativeDirection', 'premise', 'title'])
    for (const [field, value] of Object.entries(patch)) {
      assert.equal(typeof value, 'string')
      const minimum = field === 'title' ? 3 : 20
      assert.ok(value.trim().length > minimum, `${template.id}.${field} is too short`)
    }
  }
})

test('the mature templates stay hidden until mature content is on', () => {
  const visible = directorTemplatesForContent({ mature: false })
  assert.ok(visible.length > 0)
  assert.equal(visible.some((template) => template.mature), false)
  assert.equal(visible.some((template) => template.id.startsWith('adult-')), false)

  const all = directorTemplatesForContent({ mature: true })
  assert.equal(all.length, DIRECTOR_TEMPLATES.length)
  assert.equal(all.filter((template) => template.id.startsWith('adult-')).length, 6)
})

test('defaults to the clean list when no argument is given', () => {
  const visible = directorTemplatesForContent()
  assert.equal(visible.length, DIRECTOR_TEMPLATES.filter((template) => !template.mature).length)
})

test('every adult scenario is a scaffold with six shots and an open direction line', () => {
  const adults = DIRECTOR_TEMPLATES.filter((entry) => entry.id.startsWith('adult-'))
  assert.deepEqual(adults.map((entry) => entry.id), [
    'adult-woman-solo',
    'adult-solo-squirt',
    'adult-pov-closeup',
    'adult-missionary',
    'adult-cowgirl',
    'adult-doggystyle',
  ])

  for (const template of adults) {
    assert.equal(template.mature, true)
    const { creativeDirection, premise } = applyDirectorTemplate(template)
    const shots = creativeDirection.match(/^\d\. /gm) || []
    assert.equal(shots.length, 6, `${template.id} does not ladder six shots`)
    for (const number of ['1. ', '2. ', '3. ', '4. ', '5. ', '6. ']) {
      assert.ok(creativeDirection.includes(number), `${template.id} misses shot ${number}`)
    }
    assert.match(creativeDirection, /^Your direction: \[/m)
    assert.match(creativeDirection, /Pace:/)
    assert.match(creativeDirection, /Continuity:/)
    assert.match(creativeDirection, /every character on screen is an adult/i)
    assert.match(premise, /every character on screen is an adult/i)
    assert.match(premise, /consensual/i)
  }
})

test('the clean templates avoid explicit scene wording', () => {
  const banned = [
    'squirt', 'orgasm', 'cum', 'penetrat', 'genital', 'nipple', 'nude', 'naked',
    'porn', 'xxx', 'fuck', 'blowjob', 'masturbat', 'explicit',
  ]
  for (const template of DIRECTOR_TEMPLATES.filter((entry) => !entry.mature)) {
    const text = Object.values(applyDirectorTemplate(template)).join('\n').toLowerCase()
    for (const word of banned) {
      assert.equal(text.includes(word), false, `${template.id} contains "${word}"`)
    }
  }
})

test('a missing template yields an empty patch instead of throwing', () => {
  assert.deepEqual(applyDirectorTemplate(null), {})
  assert.deepEqual(applyDirectorTemplate({}), {})
})
