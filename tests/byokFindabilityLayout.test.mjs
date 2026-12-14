// E2E civitai-byok r1: layout and findability regressions found while
// testing CivitAI, Direct and Cloud providers in the packaged app.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { manifestVisibleOnRoute } from '../src/utils/workflowRouteVisibility.mjs'
import { HELP_ARTICLE_BY_ID } from '../src/config/helpGuide.js'

const read = (relative) => readFileSync(new URL(`../${relative}`, import.meta.url), 'utf8')

test('every Settings section can be reached from the command palette', () => {
  const modal = read('src/components/SettingsModal.jsx')
  const sectionsBlock = modal.slice(modal.indexOf('const SETTINGS_SECTIONS = ['), modal.indexOf('function isValidSection'))
  const sectionIds = [...sectionsBlock.matchAll(/^\s{4}id: '([^']+)'/gm)].map((match) => match[1])
  assert.ok(sectionIds.length >= 15, `found ${sectionIds.length} sections`)
  const commands = read('src/services/appCommands.js')
  const settingsBlock = commands.slice(commands.indexOf('const SETTINGS = ['), commands.indexOf('export function buildAppCommands'))
  const commandIds = [...settingsBlock.matchAll(/^\s{2}\['([^']+)'/gm)].map((match) => match[1])
  assert.deepEqual(sectionIds.filter((id) => !commandIds.includes(id)), [], 'sections missing from the palette')
  assert.deepEqual(commandIds.filter((id) => !sectionIds.includes(id)), [], 'palette entries without a section')
})

test('imported workflows are listed under My Workflows as well as Featured', () => {
  const imported = { id: 'tpl-civitai-x', route: 'local', mode: 'generate', imported: true }
  assert.equal(manifestVisibleOnRoute(imported, 'custom'), true)
  assert.equal(manifestVisibleOnRoute(imported, 'featured'), true)
  assert.equal(manifestVisibleOnRoute({ ...imported, hidden: true }, 'custom'), false)
  // Curated manifests keep their own tab.
  assert.equal(manifestVisibleOnRoute({ id: 'wan22-t2v', route: 'local' }, 'custom'), false)
  assert.equal(manifestVisibleOnRoute({ id: 'mine', route: 'custom' }, 'custom'), true)
  assert.equal(manifestVisibleOnRoute({ id: 'cloud', route: 'cloud' }, 'featured'), true)
  const workspace = read('src/components/GenerateWorkspace.jsx')
  assert.match(workspace, /getImportedManifests\(\)\.filter\(\(manifest\) => \(\s*manifest\.mode === 'generate' && manifestVisibleOnRoute\(manifest, workflowRoute\)/)
})

test('the ComfyUI help article does not contradict Direct', () => {
  const article = HELP_ARTICLE_BY_ID['comfyui-required']
  const text = [article.summary, ...article.body.map((block) => block.text || '')].join(' ')
  assert.doesNotMatch(text, /even the cloud ones/)
  assert.doesNotMatch(text, /runs every AI model/)
  assert.match(text, /Generate › Direct/)
})

test('the title bar never draws its tabs under the right-hand buttons', () => {
  const titleBar = read('src/components/TitleBar.jsx')
  // The right side keeps its width; the left side (logo + tabs) gives way.
  assert.match(titleBar, /className="no-drag flex shrink-0 items-center" data-testid="title-bar-right"/)
  assert.match(titleBar, /className="flex h-full min-w-0 items-center overflow-x-clip" data-testid="title-bar-left"/)
  // At 1584 px the long button labels stay hidden.
  assert.doesNotMatch(titleBar, /2xl:inline">Ctrl⇧P/)
  assert.doesNotMatch(titleBar, /hidden 2xl:inline">\{t\('bugReport\.button'/)
})

test('the Back to workflows bar is opaque and pinned to the scroll edge', () => {
  const detail = read('src/components/generate/WorkflowDetail.jsx')
  assert.doesNotMatch(detail, /sticky top-3 z-20/)
  assert.match(detail, /className="sticky top-0 z-20 bg-sf-dark-950 py-2" data-testid="workflow-detail-back-bar"/)
})

// E2E civitai-byok r2: at 1600 px with a "1 failed" chip, "Idea Pad" and
// "Motion Studio" wrapped onto two lines (41 px tall in a 40 px bar). The
// labels stay on one line; the left group clips instead.
test('title bar tab labels never wrap onto two lines', () => {
  const titleBar = read('src/components/TitleBar.jsx')
  assert.match(titleBar, /<div className="relative flex h-full shrink-0 items-center">\s*<button/)
  assert.match(titleBar, /className=\{`inline-flex shrink-0 items-center gap-1\.5 whitespace-nowrap px-3 py-1 text-\[11px\]/)
})
