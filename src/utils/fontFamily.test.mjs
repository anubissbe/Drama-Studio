import assert from 'node:assert/strict'
import test from 'node:test'

import { getBundledFontAlias, normalizeFontFamilyName, quoteCssFontFamily } from './fontFamily.js'

test('quotes installed family names containing numeric CSS tokens', () => {
  assert.equal(quoteCssFontFamily('Courier 10 Pitch'), '"Courier 10 Pitch"')
})

test('normalizes pasted outer quotes and control characters', () => {
  assert.equal(normalizeFontFamilyName('  "Avenir Next"\n'), 'Avenir Next')
})

test('escapes quotes and backslashes inside a family name', () => {
  assert.equal(quoteCssFontFamily('A "Quoted" \\ Font'), '"A \\"Quoted\\" \\\\ Font"')
})

test('uses a stable fallback for empty family names', () => {
  assert.equal(quoteCssFontFamily(''), '"Inter", "Inter Variable"')
})

test('the default Inter family falls through to the bundled Inter Variable face', () => {
  // @fontsource-variable/inter only registers "Inter Variable"; without the
  // alias, text clips (default fontFamily "Inter") render in a serif fallback.
  assert.equal(quoteCssFontFamily('Inter'), '"Inter", "Inter Variable"')
  assert.equal(quoteCssFontFamily('inter'), '"inter", "Inter Variable"')
  assert.equal(getBundledFontAlias('Sora'), 'Sora Variable')
  assert.equal(getBundledFontAlias('JetBrains Mono'), 'JetBrains Mono Variable')
  assert.equal(getBundledFontAlias('Arial'), null)
  assert.equal(getBundledFontAlias('Inter Variable'), null)
})
