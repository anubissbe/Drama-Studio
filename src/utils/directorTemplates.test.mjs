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

test('the mature template stays hidden until mature content is on', () => {
  const visible = directorTemplatesForContent({ mature: false })
  assert.ok(visible.length > 0)
  assert.equal(visible.some((template) => template.mature), false)
  assert.equal(visible.some((template) => template.id === 'intimate-drama'), false)

  const all = directorTemplatesForContent({ mature: true })
  assert.equal(all.length, DIRECTOR_TEMPLATES.length)
  assert.equal(all.some((template) => template.id === 'intimate-drama'), true)
})

test('defaults to the clean list when no argument is given', () => {
  const visible = directorTemplatesForContent()
  assert.equal(visible.length, DIRECTOR_TEMPLATES.filter((template) => !template.mature).length)
})

test('the intimate preset is a scaffold with a shot ladder and an open direction line', () => {
  const template = DIRECTOR_TEMPLATES.find((entry) => entry.id === 'intimate-drama')
  const { creativeDirection, premise } = applyDirectorTemplate(template)

  for (const shot of ['1. Wide', '2. Medium', '3. Insert', '4. Close', '5. Two-shot', '6. Final close']) {
    assert.ok(creativeDirection.includes(shot), `missing shot ${shot}`)
  }
  assert.match(creativeDirection, /^Your direction: \[/m)
  assert.match(creativeDirection, /Pace:/)
  assert.match(creativeDirection, /Continuity:/)
  assert.match(premise, /adult/i)
  assert.match(premise, /consensual/i)
})

test('no template ships explicit scene wording', () => {
  const banned = [
    'squirt', 'orgasm', 'cum', 'penetrat', 'genital', 'nipple', 'nude', 'naked',
    'porn', 'xxx', 'fuck', 'blowjob', 'masturbat', 'explicit',
  ]
  for (const template of DIRECTOR_TEMPLATES) {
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
