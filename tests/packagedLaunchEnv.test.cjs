// Scripts that start a packaged test copy over CDP must not take over the
// owner's per-user Chrome/Edge Companion host registration. The app skips the
// registration only with DS_COMPANION_SKIP_REGISTRATION=1
// (electron/companionLink/index.cjs, docs/AI_CURRENT_HANDOFF.md).
// Set DS_E2E_LAUNCHERS to a path-delimited list to check out-of-repo harnesses too.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const SCRIPTS_DIR = path.join(__dirname, '..', 'scripts')

function launcherFiles() {
  const inRepo = fs.readdirSync(SCRIPTS_DIR, { withFileTypes: true })
    .filter((entry) => entry.isFile() && /\.(c|m)?js$/.test(entry.name))
    .map((entry) => path.join(SCRIPTS_DIR, entry.name))
  const extra = String(process.env.DS_E2E_LAUNCHERS || '').split(path.delimiter).filter(Boolean)
  return [...inRepo, ...extra].filter((file) => {
    const text = fs.readFileSync(file, 'utf8')
    return text.includes('--remote-debugging-port') && /\bspawn\s*\(/.test(text)
  })
}

test('there is at least one packaged CDP launcher to check', () => {
  assert.ok(launcherFiles().length > 0)
})

test('every packaged CDP launcher sets DS_COMPANION_SKIP_REGISTRATION=1', () => {
  for (const file of launcherFiles()) {
    const text = fs.readFileSync(file, 'utf8')
    assert.match(text, /DS_COMPANION_SKIP_REGISTRATION\s*:\s*'1'/, `${path.basename(file)} launches a test copy without DS_COMPANION_SKIP_REGISTRATION=1`)
  }
})
