import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { URL, fileURLToPath } from 'node:url'
import { Buffer } from 'node:buffer'
import { buildSync } from 'esbuild'
import {
  CHROMA_KEY_DEFAULTS,
  CHROMA_KEY_DISABLED_UNIFORMS,
  chromaKeyColorToHex,
  computeChromaKeyPixel,
  expandChromaKeyColorInput,
  getChromaKeyUniforms,
  hexToChromaKeyColor,
  rgbToCbCr,
} from './chromaKey.mjs'

// effects.js / glslEffects.js use Vite-style extensionless imports, so bundle
// them for node the same way the store tests do.
const bundled = buildSync({
  stdin: {
    contents: "export * from './effects.js'; export * from './glslEffects.js'",
    resolveDir: fileURLToPath(new URL('.', import.meta.url)),
    loader: 'js',
  },
  bundle: true, write: false, format: 'esm', platform: 'node',
}).outputFiles[0].text
const effectsModule = await import(`data:text/javascript;base64,${Buffer.from(bundled).toString('base64')}`)

const rgb = (r, g, b, a = 1) => [r / 255, g / 255, b / 255, a]
const greenKey = getChromaKeyUniforms(CHROMA_KEY_DEFAULTS)

test('pure green is keyed out completely with the default settings', () => {
  const out = computeChromaKeyPixel(rgb(0, 255, 0), greenKey)
  assert.equal(out.mask, 0)
  assert.equal(out.a, 0)
})

test('a real, darker green screen is still keyed out', () => {
  for (const color of [rgb(60, 170, 70), rgb(30, 140, 50), rgb(90, 200, 90)]) {
    assert.equal(computeChromaKeyPixel(color, greenKey).a, 0, color.join(','))
  }
})

test('skin, hair, grey, white and black stay fully opaque and untouched', () => {
  const keep = [
    rgb(224, 172, 140), // light skin
    rgb(141, 85, 36), // dark skin
    rgb(60, 40, 30), // brown hair
    rgb(128, 128, 128),
    rgb(255, 255, 255),
    rgb(0, 0, 0),
    rgb(200, 30, 30), // red shirt
  ]
  for (const color of keep) {
    const out = computeChromaKeyPixel(color, greenKey)
    assert.equal(out.a, 1, color.join(','))
    assert.ok(Math.abs(out.r - color[0]) < 1e-9 && Math.abs(out.g - color[1]) < 1e-9 && Math.abs(out.b - color[2]) < 1e-9)
  }
})

test('existing transparency is kept, never made more opaque', () => {
  assert.equal(computeChromaKeyPixel(rgb(224, 172, 140, 0.5), greenKey).a, 0.5)
  assert.equal(computeChromaKeyPixel(rgb(0, 0, 0, 0), greenKey).a, 0)
})

test('softness ramps alpha up smoothly beyond the tolerance', () => {
  const uniforms = getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, similarity: 10, softness: 40 })
  // Walk from the key color towards grey: chroma distance rises steadily.
  const alphas = []
  for (let step = 0; step <= 10; step += 1) {
    const t = step / 10
    alphas.push(computeChromaKeyPixel([0.5 * t, 1 - 0.5 * t, 0.5 * t, 1], uniforms).a)
  }
  assert.equal(alphas[0], 0)
  assert.equal(alphas[10], 1)
  for (let i = 1; i < alphas.length; i += 1) assert.ok(alphas[i] >= alphas[i - 1], `not monotonic at ${i}`)
  assert.ok(alphas.some((alpha) => alpha > 0 && alpha < 1), 'expected a partial-alpha band')

  const hard = getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, similarity: 30, softness: 0 })
  const partials = alphas.map((_, step) => computeChromaKeyPixel([0.05 * step, 1 - 0.05 * step, 0.05 * step, 1], hard).a)
  assert.ok(partials.every((alpha) => alpha === 0 || alpha === 1), 'softness 0 is a hard edge')
})

test('spill suppression desaturates green fringes, and is off at 0', () => {
  // A greenish edge pixel just outside the tolerance.
  const fringe = rgb(120, 190, 110)
  const uniforms = getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, similarity: 20, softness: 5, spill: 40 })
  const out = computeChromaKeyPixel(fringe, uniforms)
  assert.ok(out.a > 0, 'fringe stays visible')
  const spreadBefore = fringe[1] - Math.max(fringe[0], fringe[2])
  const spreadAfter = out.g - Math.max(out.r, out.b)
  assert.ok(spreadAfter < spreadBefore, 'green cast is reduced')

  const noSpill = computeChromaKeyPixel(fringe, getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, similarity: 20, softness: 5, spill: 0 }))
  assert.ok(Math.abs(noSpill.g - fringe[1]) < 1e-9)
})

test('blue key removes blue and keeps green', () => {
  const blueKey = getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, keyRed: 0, keyGreen: 0, keyBlue: 255 })
  assert.equal(computeChromaKeyPixel(rgb(0, 0, 255), blueKey).a, 0)
  assert.equal(computeChromaKeyPixel(rgb(20, 60, 200), blueKey).a, 0)
  assert.equal(computeChromaKeyPixel(rgb(0, 255, 0), blueKey).a, 1)
  assert.equal(computeChromaKeyPixel(rgb(224, 172, 140), blueKey).a, 1)
})

test('show matte paints the mask in black and white', () => {
  const uniforms = getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, showMatte: 1 })
  assert.deepEqual(computeChromaKeyPixel(rgb(0, 255, 0), uniforms), { r: 0, g: 0, b: 0, a: 1, mask: 0 })
  assert.deepEqual(computeChromaKeyPixel(rgb(224, 172, 140), uniforms), { r: 1, g: 1, b: 1, a: 1, mask: 1 })
})

test('disabled uniforms leave pixels alone', () => {
  assert.equal(CHROMA_KEY_DISABLED_UNIFORMS.chromaKeyEnabled, 0)
  assert.deepEqual(computeChromaKeyPixel(rgb(0, 255, 0), CHROMA_KEY_DISABLED_UNIFORMS), { r: 0, g: 1, b: 0, a: 1, mask: 1 })
})

test('uniform mapping clamps and converts the key color to CbCr', () => {
  const uniforms = getChromaKeyUniforms({ keyRed: 999, keyGreen: -4, keyBlue: 'x', similarity: 150, softness: -1, spill: 25, showMatte: 0.7 })
  const expected = rgbToCbCr(1, 0, 0)
  assert.ok(Math.abs(uniforms.chromaKeyCb - expected.cb) < 1e-9)
  assert.ok(Math.abs(uniforms.chromaKeyCr - expected.cr) < 1e-9)
  assert.equal(uniforms.chromaKeySimilarity, 1)
  assert.equal(uniforms.chromaKeySoftness, 0)
  assert.equal(uniforms.chromaKeySpill, 0.25)
  assert.equal(uniforms.chromaKeyShowMatte, 1)
})

test('hex color helpers round-trip and named colors expand', () => {
  assert.deepEqual(hexToChromaKeyColor('#00b140'), { keyRed: 0, keyGreen: 177, keyBlue: 64 })
  assert.deepEqual(hexToChromaKeyColor('0f0'), { keyRed: 0, keyGreen: 255, keyBlue: 0 })
  assert.equal(hexToChromaKeyColor('green'), null)
  assert.equal(chromaKeyColorToHex({ keyRed: 0, keyGreen: 177, keyBlue: 64 }), '#00b140')
  assert.equal(chromaKeyColorToHex({}), '#00ff00')
  assert.deepEqual(expandChromaKeyColorInput({ keyColor: 'Blue', similarity: 30 }), { keyRed: 0, keyGreen: 0, keyBlue: 255, similarity: 30 })
  assert.deepEqual(expandChromaKeyColorInput({ keyColor: '#102030', keyRed: 5 }), { keyRed: 5, keyGreen: 32, keyBlue: 48 })
  assert.deepEqual(expandChromaKeyColorInput({ similarity: 30 }), { similarity: 30 })
  assert.throws(() => expandChromaKeyColorInput({ keyColor: 'purple-ish' }), /keyColor/)
})

test('Chroma Key is a registered GLSL effect in the Keying group', () => {
  const definition = effectsModule.getEffectTypeDefinition('glslChromaKey')
  assert.ok(definition)
  assert.equal(effectsModule.isGlslEffectType('glslChromaKey'), true)
  assert.equal(effectsModule.hasGlslEffect([{ type: 'glslChromaKey', enabled: true }]), true)
  assert.equal(effectsModule.hasGlslEffect([{ type: 'glslChromaKey', enabled: false }]), false)
  assert.deepEqual({ ...definition.defaults }, { ...CHROMA_KEY_DEFAULTS })
  for (const key of Object.keys(definition.defaults)) {
    assert.ok(definition.params.some((param) => param.key === key), key)
  }
  const keying = effectsModule.EFFECT_PICKER_GROUPS.find((group) => group.id === 'keying')
  assert.deepEqual(keying.effects.map((effect) => effect.id), ['glslChromaKey'])
  assert.deepEqual(definition.presets.map((preset) => preset.id), ['green', 'blue'])
})

// E2E video-fx round 2 asked for the Green Screen preset to be #00B140. The
// key is a distance in the CbCr plane, so the saturated #00FF00 / #0000FF
// keys with 40% tolerance already cover real chroma green (#00B140) and
// chroma blue (#0047BB), while a #00B140 key would sit so close to neutral
// that grey keys out at the same tolerance. Keep the saturated keys.
test('the Green/Blue Screen presets key real chroma screens and keep neutrals', () => {
  const definition = effectsModule.getEffectTypeDefinition('glslChromaKey')
  const preset = (id) => getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, ...definition.presets.find((entry) => entry.id === id).settings })
  assert.equal(computeChromaKeyPixel(rgb(0x00, 0xb1, 0x40), preset('green')).a, 0)
  assert.equal(computeChromaKeyPixel(rgb(0x00, 0x47, 0xbb), preset('blue')).a, 0)
  for (const id of ['green', 'blue']) {
    for (const color of [rgb(128, 128, 128), rgb(224, 172, 140), rgb(255, 255, 255)]) {
      assert.equal(computeChromaKeyPixel(color, preset(id)).a, 1, `${id}: ${color.join(',')}`)
    }
  }
  const chromaGreenKey = getChromaKeyUniforms({ ...CHROMA_KEY_DEFAULTS, ...hexToChromaKeyColor('#00b140') })
  assert.ok(computeChromaKeyPixel(rgb(128, 128, 128), chromaGreenKey).a < 1, 'a #00B140 key at 40% eats grey')
})

test('normalization fills defaults and clamps chroma key settings', () => {
  const normalized = effectsModule.normalizeEffectSettings({
    id: 'fx', type: 'glslChromaKey', settings: { keyBlue: 400, similarity: -5, showMatte: 'yes' },
  })
  assert.deepEqual(normalized.settings, {
    keyRed: 0, keyGreen: 255, keyBlue: 255, similarity: 0, softness: 8, spill: 10, showMatte: 1,
  })
})

test('keyframed tolerance animates through the shared uniform path', () => {
  const effect = { id: 'key1', type: 'glslChromaKey', enabled: true, settings: { ...CHROMA_KEY_DEFAULTS } }
  const clip = { keyframes: { 'effect.key1.similarity': [{ time: 0, value: 20 }, { time: 2, value: 60 }] } }
  const animated = effectsModule.getAnimatedEffectSettings(clip, effect, 1)
  assert.equal(animated.settings.similarity, 40)

  const uniforms = effectsModule.getAnimatedGlslEffectUniforms([{ ...effect, settings: { ...CHROMA_KEY_DEFAULTS, similarity: 55 } }], 0)
  assert.equal(uniforms.chromaKeyEnabled, 1)
  assert.equal(uniforms.chromaKeySimilarity, 0.55)
  const off = effectsModule.getAnimatedGlslEffectUniforms([{ ...effect, enabled: false }], 0)
  assert.equal(off.chromaKeyEnabled, 0)
})

test('every chroma key uniform is declared in the shared shader (preview and export)', () => {
  const shader = effectsModule.GLSL_EFFECT_FRAGMENT_SOURCE
  for (const key of Object.keys(CHROMA_KEY_DISABLED_UNIFORMS)) {
    assert.match(shader, new RegExp(`uniform float u_${key};`), key)
  }
  assert.match(shader, /color = applyChromaKey\(v_texCoord, color\);/)
})

test('MCP schema lists the chroma key effect type', () => {
  const server = readFileSync(new URL('../../electron/mcpServer.js', import.meta.url), 'utf8')
  const list = server.split('const MCP_GLSL_EFFECT_IDS = Object.freeze([')[1].split('])')[0]
  assert.match(list, /'glslChromaKey'/)
})
