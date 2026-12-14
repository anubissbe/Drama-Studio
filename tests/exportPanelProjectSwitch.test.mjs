import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

// E2E video-fx round 1: after exporting in project A and switching to project
// B, B's Export panel still showed "Export complete" and "Saved to:
// <A>\renders\A_export.mp4". The panel stays mounted across projects and only
// reloaded settings and the queue when the project changed.

const source = readFileSync(new URL('../src/components/ExportPanel.jsx', import.meta.url), 'utf8').replace(/\r\n/g, '\n')

function projectSwitchEffect() {
  const start = source.indexOf('if (previousSettingsStorageKeyRef.current === settingsStorageKey) return')
  assert.ok(start > 0, 'the project-switch effect exists')
  const end = source.indexOf('}, [', start)
  return { body: source.slice(start, end), deps: source.slice(end, source.indexOf('])', end) + 2) }
}

test('switching projects clears the previous project\'s export outcome', () => {
  const { body } = projectSwitchEffect()
  for (const reset of [
    'setExportResult(null)',
    "setExportStatus('')",
    'setExportError(null)',
    'setExportProgress(0)',
    'setSubtitleMessage(null)',
    'setExternalExportNotice(null)',
    'setHandoffWarnings([])',
  ]) {
    assert.ok(body.includes(reset), `project switch runs ${reset}`)
  }
})

test('a running export keeps reporting across the switch', () => {
  const { body, deps } = projectSwitchEffect()
  const guard = body.indexOf('if (isExporting) return')
  assert.ok(guard > 0, 'the reset is skipped while an export runs')
  assert.ok(guard < body.indexOf('setExportResult(null)'))
  assert.match(deps, /isExporting/)
})
