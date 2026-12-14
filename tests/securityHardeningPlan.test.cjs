'use strict'
// Keeps docs/SECURITY_HARDENING_PLAN.md honest: every item the plan marks as
// Shipped is checked against the code here, so a regression (a window losing
// its sandbox, a fuse dropped, the CSP plugin unwired) fails
// test:security-hardening, and the plan can't claim more than the tree has.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const root = path.join(__dirname, '..')
// Normalize line endings: a Windows checkout (core.autocrlf) writes CRLF.
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n')

const pkg = JSON.parse(read('package.json'))
const main = read('electron/main.js')
const plan = read('docs/SECURITY_HARDENING_PLAN.md')

/** The webPreferences object literal of every `new BrowserWindow({...})`. */
function browserWindowPreferences(source) {
  const blocks = []
  let index = source.indexOf('new BrowserWindow(')
  while (index !== -1) {
    const start = source.indexOf('webPreferences:', index)
    const open = source.indexOf('{', start)
    let depth = 0
    let end = open
    for (; end < source.length; end += 1) {
      if (source[end] === '{') depth += 1
      else if (source[end] === '}') {
        depth -= 1
        if (depth === 0) break
      }
    }
    blocks.push(source.slice(open, end + 1))
    index = source.indexOf('new BrowserWindow(', end)
  }
  return blocks
}

function planItemStatus(number) {
  const match = plan.match(new RegExp(`^${number}\\. \\*\\*[^*]+\\. ([A-Z][a-z]+(?: [a-z]+)*)`, 'm'))
  assert.ok(match, `plan item ${number} has a status`)
  return match[1]
}

test('fuses marked Shipped are set in package.json', () => {
  assert.match(planItemStatus(1), /^Shipped/)
  assert.deepEqual(pkg.build.electronFuses, {
    runAsNode: false,
    enableNodeOptionsEnvironmentVariable: false,
    enableNodeCliInspectArguments: false,
    enableEmbeddedAsarIntegrityValidation: true,
    onlyLoadAppFromAsar: true,
    enableCookieEncryption: true,
  })
  // Still an open task in the plan; flip both together.
  assert.equal(pkg.build.electronFuses.grantFileProtocolExtraPrivileges, undefined)
  assert.match(plan, /Open task 1a:\*\* `grantFileProtocolExtraPrivileges: false`/)
})

test('every window is isolated, sandboxed and has DevTools gated', () => {
  assert.match(planItemStatus(4), /^Shipped/)
  const prefs = browserWindowPreferences(main)
  assert.ok(prefs.length >= 3, `found ${prefs.length} BrowserWindow definitions`)
  for (const block of prefs) {
    assert.match(block, /nodeIntegration:\s*false/)
    assert.match(block, /contextIsolation:\s*true/)
    assert.match(block, /sandbox:\s*true/)
    assert.match(block, /devTools:\s*devToolsAllowed/)
  }
  // Popups opened from the main window are built from their own options.
  const popupPrefs = main.match(/webPreferences:\s*\{[^}]*\}/g) || []
  for (const block of popupPrefs) assert.doesNotMatch(block, /sandbox:\s*false|nodeIntegration:\s*true|contextIsolation:\s*false/)
})

test('only the export worker turns webSecurity off', () => {
  const prefs = browserWindowPreferences(main)
  const off = prefs.filter((block) => /webSecurity:\s*false/.test(block))
  assert.equal(off.length, 1)
  assert.match(off[0], /backgroundThrottling:\s*false/, 'the export worker is the one window without webSecurity')
  assert.match(main, /webSecurity:\s*!isDev/)
})

test('DevTools are off in packaged builds unless support opts in', () => {
  assert.match(planItemStatus(2), /^Shipped/)
  assert.match(main, /const devToolsAllowed = isDev \|\| process\.env\.DS_ALLOW_DEVTOOLS === '1'/)
  const toggle = main.indexOf('toggleDevTools()')
  assert.ok(toggle > 0)
  const guard = main.lastIndexOf('if (devToolsAllowed)', toggle)
  assert.ok(guard > 0 && toggle - guard < 400, 'the DevTools shortcut is registered only when allowed')
  assert.ok(main.indexOf("const REFUSED_DEBUG_SWITCHES = ['remote-debugging-port', 'remote-debugging-pipe']") >= 0)
})

test('the renderer CSP is wired into the production build', () => {
  assert.match(planItemStatus(3), /^Shipped/)
  const vite = read('vite.config.mjs')
  assert.match(vite, /import contentSecurityPolicy from '\.\/scripts\/vite-csp-plugin\.mjs'/)
  assert.match(vite, /plugins:\s*\[[^\]]*contentSecurityPolicy\(\)/)
  assert.match(read('scripts/vite-csp-plugin.mjs'), /apply: 'build'/)
})

test('source maps stay out of the package', () => {
  assert.match(read('vite.config.mjs'), /sourcemap: isElectron \? false : true/)
  assert.ok(pkg.build.files.includes('!**/*.map'))
  assert.match(read('scripts/package-content-gate.cjs'), /source maps are not shipped/)
})

test('signed releases pin the update publisher', () => {
  assert.match(planItemStatus(13), /^Shipped/)
  assert.match(read('scripts/ci-signed-builder-config.cjs'), /azureSignOptions:\s*\{\s*publisherName:/)
})

test('items the plan lists as Open are not in the tree yet', () => {
  // If one of these lands, update the plan to Shipped and add a check above.
  assert.equal(planItemStatus(6), 'Open')
  assert.equal(planItemStatus(7), 'Open')
  assert.equal(planItemStatus(12), 'Open')
  assert.equal(pkg.main, 'electron/main.js', 'main process is not bundled yet (plan item 6)')
  const deps = { ...pkg.dependencies, ...pkg.devDependencies }
  assert.equal(deps.bytenode, undefined, 'bytecode is not compiled yet (plan item 7)')
  assert.doesNotMatch(read('src/services/discoverCatalog.mjs'), /\.sig\b|crypto\.verify|ed25519/i, 'catalog is not signed yet (plan item 12)')
})
