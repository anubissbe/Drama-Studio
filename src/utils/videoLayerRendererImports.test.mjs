// Guards VideoLayerRenderer.jsx against identifiers that are used but never
// imported or declared (no-undef). getTransitionClipIds was once called in the
// transition preload path without an import, which threw a ReferenceError as
// soon as the playhead entered a between-clip transition in the preview.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { URL } from 'node:url'
import { Linter } from 'eslint'
import globals from 'globals'

const source = readFileSync(new URL('../components/VideoLayerRenderer.jsx', import.meta.url), 'utf8')

function lintUndefined(code) {
  const linter = new Linter({ configType: 'flat' })
  const messages = linter.verify(code, {
    languageOptions: {
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.browser },
    },
    rules: { 'no-undef': 'error' },
  })
  return messages.filter((message) => message.ruleId === 'no-undef' || message.fatal)
}

test('the no-undef check itself catches a missing import', () => {
  const problems = lintUndefined("export const ids = getTransitionClipIds({})\n")
  assert.equal(problems.length, 1)
  assert.match(problems[0].message, /getTransitionClipIds/)
})

test('VideoLayerRenderer has no undefined identifiers', () => {
  const problems = lintUndefined(source)
  assert.deepEqual(
    problems.map((p) => `${p.line}:${p.column} ${p.message}`),
    [],
  )
})

test('transition preload imports getTransitionClipIds from layerCompositing', () => {
  assert.match(source, /import\s*\{[^}]*\bgetTransitionClipIds\b[^}]*\}\s*from\s*'\.\.\/utils\/layerCompositing'/)
  const preloadStart = source.indexOf('const getTransitionClipsToPreload')
  assert.ok(preloadStart > 0, 'getTransitionClipsToPreload should exist')
  assert.ok(source.indexOf('getTransitionClipIds(transitionInfo)', preloadStart) > preloadStart)
})
