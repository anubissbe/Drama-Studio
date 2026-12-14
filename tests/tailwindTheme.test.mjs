// Tailwind CSS 4 theme contract: compiles src/index.css the way
// @tailwindcss/vite does and checks the sf-* tokens, the brand colors and
// the cascade layers that keep the Tailwind 3 look.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { compile } from '@tailwindcss/node'

const root = path.resolve(import.meta.dirname, '..')
const source = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8').replace(/\r\n/g, '\n')
const compiler = await compile(source, { base: path.join(root, 'src'), onDependency: () => {} })
const build = (candidates) => compiler.build(candidates)

const SF_COLORS = {
  'sf-dark-950': '--sf-dark-950',
  'sf-dark-900': '--sf-dark-900',
  'sf-dark-800': '--sf-dark-800',
  'sf-dark-700': '--sf-dark-700',
  'sf-dark-600': '--sf-dark-600',
  'sf-dark-500': '--sf-dark-500',
  'sf-dark-400': '--sf-dark-400',
  'sf-accent': '--sf-accent',
  'sf-accent-hover': '--sf-accent-hover',
  'sf-accent-muted': '--sf-accent-muted',
  'sf-accent-on': '--sf-on-accent',
  'sf-blue': '--sf-blue',
  'sf-blue-hover': '--sf-blue-hover',
  'sf-blue-muted': '--sf-blue-muted',
  'sf-clip-video': '--sf-clip-video',
  'sf-clip-audio': '--sf-clip-audio',
  'sf-clip-text': '--sf-clip-text',
  'sf-success': '--sf-success',
  'sf-warning': '--sf-warning',
  'sf-error': '--sf-error',
  'sf-text-primary': '--sf-text-primary',
  'sf-text-secondary': '--sf-text-secondary',
  'sf-text-muted': '--sf-text-muted',
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')
const ruleBody = (css, selector) => {
  const match = new RegExp(`${escapeRegExp(selector)}\\s*\\{([^}]*)\\}`).exec(css)
  return match ? match[1].trim() : null
}

test('every sf-* color utility reads its theme variable, so theme switches repaint it', () => {
  const css = build(Object.keys(SF_COLORS).map((name) => `bg-${name}`))
  for (const [name, variable] of Object.entries(SF_COLORS)) {
    assert.equal(ruleBody(css, `.bg-${name}`), `background-color: rgb(var(${variable}));`, name)
  }
})

test('opacity modifiers still work on the sf-* colors', () => {
  const css = build(['bg-sf-dark-800/50', 'text-sf-accent/70'])
  assert.match(css, /\.bg-sf-dark-800\\\/50 \{[\s\S]*?color-mix\(in oklab, rgb\(var\(--sf-dark-800\)\) 50%, transparent\)/)
  assert.match(css, /\.text-sf-accent\\\/70 \{[\s\S]*?color-mix\(in oklab, rgb\(var\(--sf-accent\)\) 70%, transparent\)/)
})

test('the default theme keeps the brand colors', () => {
  const rootBlock = /:root \{([\s\S]*?)\n\}/.exec(source.slice(source.indexOf('Drama Studio (default)') - 200))[1]
  const triplet = (name) => new RegExp(`--${name}:\\s*([0-9 ]+);`).exec(rootBlock)[1].trim()
  const hex = (rgb) => '#' + rgb.split(/\s+/).map((n) => Number(n).toString(16).padStart(2, '0')).join('').toUpperCase()
  assert.equal(hex(triplet('sf-dark-800')), '#27231B') // warm charcoal surface
  assert.equal(hex(triplet('sf-text-primary')), '#F6F1E6') // cream text
  assert.equal(hex(triplet('sf-accent')), '#D5FA00') // electric lime
  assert.equal(hex(triplet('sf-accent-muted')), '#687323') // olive
  assert.equal(hex(triplet('sf-on-accent')), hex(triplet('sf-dark-900'))) // charcoal on lime
})

test('brand fonts stay the sans, display and mono families', () => {
  const css = build(['font-sans', 'font-display', 'font-mono'])
  assert.match(ruleBody(css, '.font-sans'), /^font-family: 'Inter Variable', Inter,/)
  assert.match(ruleBody(css, '.font-display'), /^font-family: 'Sora Variable', Sora,/)
  assert.match(ruleBody(css, '.font-mono'), /^font-family: 'JetBrains Mono Variable',/)
})

test('renamed scale utilities keep their Tailwind 3 sizes', () => {
  const css = build(['rounded', 'rounded-sm', 'rounded-xs', 'shadow-sm', 'shadow-xs', 'ring-3', 'outline-hidden'])
  assert.equal(ruleBody(css, '.rounded'), 'border-radius: 0.25rem;')
  assert.equal(ruleBody(css, '.rounded-sm'), 'border-radius: var(--radius-sm);')
  assert.match(css, /--radius-sm: 0\.25rem;/)
  assert.match(css, /--radius-xs: 0\.125rem;/)
  assert.match(ruleBody(css, '.outline-hidden'), /outline-style: none/)
})

test('the default palette shades the renderer uses stay on their Tailwind 3 values', () => {
  const css = build(['text-yellow-400', 'text-amber-300', 'bg-red-500', 'text-emerald-400'])
  assert.match(css, /--color-yellow-400: #facc15;/)
  assert.match(css, /--color-amber-300: #fcd34d;/)
  assert.match(css, /--color-red-500: #ef4444;/)
  assert.match(css, /--color-emerald-400: #34d399;/)
})

// [start, end] of every top-level block that opens with the given prelude.
const blockRanges = (css, prelude) => {
  const ranges = []
  let at = css.indexOf(prelude)
  while (at >= 0) {
    let depth = 0
    for (let i = css.indexOf('{', at); i < css.length; i++) {
      if (css[i] === '{') depth++
      else if (css[i] === '}' && --depth === 0) { ranges.push([at, i]); break }
    }
    at = css.indexOf(prelude, at + 1)
  }
  return ranges
}
const inside = (ranges, index) => ranges.some(([start, end]) => index > start && index < end)

test('resets and :where() polish sit in @layer base so utilities still override them', () => {
  const css = build(['p-2'])
  assert.ok(css.indexOf('@layer theme, base, components, utilities;') >= 0, 'Tailwind declares the layer order')
  const base = blockRanges(css, '@layer base {')
  const resetAt = css.indexOf('margin: 0;\n    padding: 0;\n    box-sizing: border-box;')
  assert.ok(resetAt > 0 && inside(base, resetAt), 'the * reset must be inside @layer base')
  for (const needle of [':where(button) {', ':where(input, textarea)::placeholder', 'button:focus, [role="button"]:focus {', '::-webkit-scrollbar {']) {
    const at = css.indexOf(needle)
    assert.ok(at > 0 && inside(base, at), `${needle} must be inside @layer base`)
  }
})

test('the class overrides that must beat utilities stay unlayered', () => {
  const css = build(['bg-sf-accent', 'shadow-2xl'])
  const layered = ['theme', 'base', 'components', 'utilities'].flatMap((name) => blockRanges(css, `@layer ${name} {`))
  const unlayered = (needle) => {
    const at = css.lastIndexOf(needle)
    return at > 0 && !inside(layered, at)
  }
  assert.ok(unlayered('color: rgb(var(--sf-on-accent)) !important;'), 'charcoal-on-lime rule')
  assert.ok(unlayered('.shadow-2xl {'), 'shadow-2xl override')
  assert.ok(unlayered('.driver-popover.drama-tour {'), 'guided tour theme')
  assert.ok(unlayered('html[data-input-modality="pointer"] button:focus'), 'pointer-mode focus ring suppression')
})

test('class scanning is limited to index.html and the renderer source', () => {
  assert.match(source, /@import 'tailwindcss' source\(none\);/)
  assert.match(source, /@source '\.\.\/index\.html';/)
  assert.match(source, /@source '\.\/\*\*\/\*\.\{js,ts,jsx,tsx\}';/)
})

test('the export workspace stylesheet loads in the components layer', () => {
  assert.match(source, /@import '\.\/components\/ExportWorkspace\.css' layer\(components\);/)
  const exportPanel = fs.readFileSync(path.join(root, 'src/components/ExportPanel.jsx'), 'utf8')
  assert.doesNotMatch(exportPanel, /import '\.\/ExportWorkspace\.css'/)
})

// New UI written with Tailwind 3 habits would pick up Tailwind 4's retuned
// oklch palette for any shade not pinned above, so every default palette
// shade the renderer uses must be pinned.
test('every default palette shade used in the renderer is pinned to its Tailwind 3 value', () => {
  const pinned = new Set([...source.matchAll(/--color-([a-z]+-\d+):/g)].map((m) => m[1]))
  const palette = 'slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose'
  const shade = new RegExp(`(?<![\\w-])(?:[a-z0-9-]+:)*(?:bg|text|border|border-[trblxy]|ring|ring-offset|from|via|to|fill|stroke|outline|divide|placeholder|shadow|decoration|accent|caret)-((?:${palette})-\\d{2,3})(?:\\/[\\d.]+)?(?![\\w-])`, 'g')
  const files = [path.join(root, 'index.html'), ...fs.readdirSync(path.join(root, 'src'), { recursive: true })
    .filter((name) => /\.(js|jsx|ts|tsx)$/.test(name))
    .map((name) => path.join(root, 'src', name))]
  const missing = new Set()
  for (const file of files) {
    for (const match of fs.readFileSync(file, 'utf8').matchAll(shade)) {
      if (!pinned.has(match[1])) missing.add(`${match[1]} (${path.relative(root, file)})`)
    }
  }
  assert.deepEqual([...missing], [], 'pin these shades in the second @theme block of src/index.css')
})

test('hover: utilities apply on :hover without a (hover: hover) media query, as in Tailwind 3', () => {
  const css = build(['hover:bg-sf-dark-700', 'group-hover:text-sf-accent'])
  assert.doesNotMatch(css, /@media \(hover: hover\)/)
  assert.equal(ruleBody(css, '.hover\\:bg-sf-dark-700:hover'), 'background-color: rgb(var(--sf-dark-700));')
  assert.match(css, /:where\(\.group\):hover \.group-hover\\:text-sf-accent/)
})
