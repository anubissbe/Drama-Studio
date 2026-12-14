import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'

import {
  DEFAULT_EDITOR_HOTKEYS,
  EDITOR_HOTKEY_DEFINITIONS,
  EDITOR_HOTKEY_IDS,
  EDITOR_HOTKEY_PRESETS,
  assignEditorHotkeyBinding,
  getEditorHotkeyPresetMatch,
  hotkeyEventToBinding,
  isReservedEditorHotkeyBinding,
  isSaveProjectHotkey,
  matchEditorHotkey,
  matchNudgeHotkey,
  mergeEditorHotkeys,
} from './editorHotkeys.js'

function keyboardEvent({
  key,
  code = '',
  ctrlKey = false,
  metaKey = false,
  altKey = false,
  shiftKey = false,
} = {}) {
  return { key, code, ctrlKey, metaKey, altKey, shiftKey }
}

test('play around defaults to Shift+K without taking unmodified or primary-modified K', () => {
  const definition = EDITOR_HOTKEY_DEFINITIONS.find(item => item.id === EDITOR_HOTKEY_IDS.PLAY_AROUND)
  assert.equal(definition.label, 'Play around edit')
  const binding = DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.PLAY_AROUND]
  assert.equal(binding, 'Shift+K')
  assert.equal(matchEditorHotkey(keyboardEvent({ key: 'K', code: 'KeyK', shiftKey: true }), binding), true)
  assert.equal(matchEditorHotkey(keyboardEvent({ key: 'k', code: 'KeyK' }), binding), false)
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey']) {
    assert.equal(matchEditorHotkey(keyboardEvent({ key: 'K', code: 'KeyK', shiftKey: true, [modifier]: true }), binding), false)
  }
})

test('play around is available in all existing editor presets', () => {
  for (const preset of EDITOR_HOTKEY_PRESETS) {
    assert.equal(preset.bindings[EDITOR_HOTKEY_IDS.PLAY_AROUND], 'Shift+K', preset.id)
    assert.equal(getEditorHotkeyPresetMatch(preset.bindings), preset.id)
  }
})

test('play around migration preserves legacy Shift+K owners and explicit custom choices', () => {
  assert.equal(mergeEditorHotkeys({})[EDITOR_HOTKEY_IDS.PLAY_AROUND], 'Shift+K')
  const legacy = mergeEditorHotkeys({ [EDITOR_HOTKEY_IDS.ADD_MARKER]: 'shift+k' })
  assert.equal(legacy[EDITOR_HOTKEY_IDS.ADD_MARKER], 'Shift+K')
  assert.equal(legacy[EDITOR_HOTKEY_IDS.PLAY_AROUND], '')
  for (const binding of ['', 'G', 'Ctrl+Shift+P', 'Shift+K']) {
    const merged = mergeEditorHotkeys({ [EDITOR_HOTKEY_IDS.PLAY_AROUND]: binding })
    assert.equal(merged[EDITOR_HOTKEY_IDS.PLAY_AROUND], binding)
  }
  const reassigned = assignEditorHotkeyBinding(legacy, EDITOR_HOTKEY_IDS.PLAY_AROUND, 'Shift+K')
  assert.equal(reassigned[EDITOR_HOTKEY_IDS.PLAY_AROUND], 'Shift+K')
  assert.equal(reassigned[EDITOR_HOTKEY_IDS.ADD_MARKER], '')
})

test('timeline view shortcuts default to frame all on 1 and zoom on 2/3', () => {
  assert.equal(DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.FRAME_ALL], '1')
  assert.equal(DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.ZOOM_OUT], '2')
  assert.equal(DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.ZOOM_IN], '3')
})

test('selection view defaults to Z without taking Undo or modified Z', () => {
  const binding = DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION]
  assert.equal(binding, 'Z')
  assert.equal(matchEditorHotkey(keyboardEvent({ key: 'z', code: 'KeyZ' }), binding), true)
  for (const modifier of ['ctrlKey', 'metaKey', 'altKey', 'shiftKey']) {
    assert.equal(matchEditorHotkey(keyboardEvent({ key: 'z', code: 'KeyZ', [modifier]: true }), binding), false)
  }
})

test('selection view migration preserves a previous custom Z owner and explicit choices', () => {
  assert.equal(mergeEditorHotkeys({})[EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION], 'Z')
  const legacy = mergeEditorHotkeys({ [EDITOR_HOTKEY_IDS.ADD_MARKER]: 'Z' })
  assert.equal(legacy[EDITOR_HOTKEY_IDS.ADD_MARKER], 'Z')
  assert.equal(legacy[EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION], '')
  for (const binding of ['', 'G']) {
    assert.equal(mergeEditorHotkeys({ [EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION]: binding })[EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION], binding)
  }
  const reassigned = assignEditorHotkeyBinding(legacy, EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION, 'Z')
  assert.equal(reassigned[EDITOR_HOTKEY_IDS.ZOOM_TO_SELECTION], 'Z')
  assert.equal(reassigned[EDITOR_HOTKEY_IDS.ADD_MARKER], '')
})

test('legacy saved keymaps receive the new timeline view defaults', () => {
  const merged = mergeEditorHotkeys({
    [EDITOR_HOTKEY_IDS.ADD_MARKER]: 'G',
  })

  assert.equal(merged[EDITOR_HOTKEY_IDS.ADD_MARKER], 'G')
  assert.equal(merged[EDITOR_HOTKEY_IDS.FRAME_ALL], '1')
  assert.equal(merged[EDITOR_HOTKEY_IDS.ZOOM_OUT], '2')
  assert.equal(merged[EDITOR_HOTKEY_IDS.ZOOM_IN], '3')
})

test('legacy custom digit assignments win over newly introduced defaults', () => {
  const merged = mergeEditorHotkeys({
    [EDITOR_HOTKEY_IDS.ADD_MARKER]: '1',
    [EDITOR_HOTKEY_IDS.TOGGLE_SNAPPING]: '2',
  })

  assert.equal(merged[EDITOR_HOTKEY_IDS.ADD_MARKER], '1')
  assert.equal(merged[EDITOR_HOTKEY_IDS.TOGGLE_SNAPPING], '2')
  assert.equal(merged[EDITOR_HOTKEY_IDS.FRAME_ALL], '')
  assert.equal(merged[EDITOR_HOTKEY_IDS.ZOOM_OUT], '')
  assert.equal(merged[EDITOR_HOTKEY_IDS.ZOOM_IN], '3')
})

test('explicit timeline view assignments remain authoritative', () => {
  const merged = mergeEditorHotkeys({
    [EDITOR_HOTKEY_IDS.FRAME_ALL]: '4',
    [EDITOR_HOTKEY_IDS.ZOOM_OUT]: '',
    [EDITOR_HOTKEY_IDS.ZOOM_IN]: 'Ctrl+3',
  })

  assert.equal(merged[EDITOR_HOTKEY_IDS.FRAME_ALL], '4')
  assert.equal(merged[EDITOR_HOTKEY_IDS.ZOOM_OUT], '')
  assert.equal(merged[EDITOR_HOTKEY_IDS.ZOOM_IN], 'Ctrl+3')
})

test('assigning or restoring a binding clears the previous configurable owner', () => {
  const legacy = mergeEditorHotkeys({
    [EDITOR_HOTKEY_IDS.ADD_MARKER]: '1',
  })
  const reassigned = assignEditorHotkeyBinding(
    legacy,
    EDITOR_HOTKEY_IDS.FRAME_ALL,
    DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.FRAME_ALL],
  )

  assert.equal(reassigned[EDITOR_HOTKEY_IDS.ADD_MARKER], '')
  assert.equal(reassigned[EDITOR_HOTKEY_IDS.FRAME_ALL], '1')
})

test('numeric bindings match top-row and numpad keys without modifiers', () => {
  assert.equal(matchEditorHotkey(keyboardEvent({ key: '3', code: 'Digit3' }), '3'), true)
  assert.equal(matchEditorHotkey(keyboardEvent({ key: '3', code: 'Numpad3' }), '3'), true)
  assert.equal(matchEditorHotkey(keyboardEvent({ key: '3', code: 'Digit3', shiftKey: true }), '3'), false)
})

test('physical number-row keys stay stable across keyboard layouts', () => {
  const nonUsDigitEvent = keyboardEvent({ key: '&', code: 'Digit1' })

  assert.equal(hotkeyEventToBinding(nonUsDigitEvent), '1')
  assert.equal(matchEditorHotkey(nonUsDigitEvent, '1'), true)
  assert.equal(matchEditorHotkey(nonUsDigitEvent, '&'), true)
})

test('clip nudges default to Alt+Arrow; Ctrl/Cmd on top asks for overwrite', () => {
  const left = DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.NUDGE_LEFT]
  const right = DEFAULT_EDITOR_HOTKEYS[EDITOR_HOTKEY_IDS.NUDGE_RIGHT]
  assert.equal(left, 'Alt+ArrowLeft')
  assert.equal(right, 'Alt+ArrowRight')
  assert.deepEqual(matchNudgeHotkey(keyboardEvent({ key: 'ArrowLeft', altKey: true }), left), { overwrite: false })
  assert.deepEqual(matchNudgeHotkey(keyboardEvent({ key: 'ArrowLeft', altKey: true, ctrlKey: true }), left), { overwrite: true })
  assert.deepEqual(matchNudgeHotkey(keyboardEvent({ key: 'ArrowRight', altKey: true, metaKey: true }), right), { overwrite: true })
  assert.equal(matchNudgeHotkey(keyboardEvent({ key: 'ArrowLeft' }), left), null, 'plain arrows stay frame steps')
  assert.equal(matchNudgeHotkey(keyboardEvent({ key: 'ArrowLeft', ctrlKey: true }), left), null)
  assert.equal(matchNudgeHotkey(keyboardEvent({ key: 'ArrowLeft', altKey: true }), ''), null)
  // A binding that already uses Ctrl has no overwrite variant.
  assert.deepEqual(matchNudgeHotkey(keyboardEvent({ key: ',', ctrlKey: true }), 'Ctrl+,'), { overwrite: false })
})

test('every hotkey has a category with a label in each language file', async () => {
  const { EDITOR_HOTKEY_CATEGORIES } = await import('./editorHotkeys.js')
  const fs = await import('node:fs')
  const langDir = new URL('../../public/lang/', import.meta.url)
  const langFiles = fs.readdirSync(langDir).filter(name => /^lang_.+\.json$/.test(name))
  assert.ok(langFiles.length > 0)
  for (const definition of EDITOR_HOTKEY_DEFINITIONS) {
    assert.ok(EDITOR_HOTKEY_CATEGORIES?.includes(definition.category), `${definition.id} has category ${definition.category}`)
  }
  for (const file of langFiles) {
    const labels = JSON.parse(fs.readFileSync(new URL(file, langDir), 'utf8')).settings?.hotkeys?.categories || {}
    for (const category of EDITOR_HOTKEY_CATEGORIES) {
      assert.equal(typeof labels[category], 'string', `${file} labels settings.hotkeys.categories.${category}`)
    }
  }
})

test('Ctrl+S / Cmd+S is the save shortcut and cannot be taken by an editor action', () => {
  assert.equal(isSaveProjectHotkey(keyboardEvent({ key: 's', ctrlKey: true })), true)
  assert.equal(isSaveProjectHotkey(keyboardEvent({ key: 'S', metaKey: true })), true)
  assert.equal(isSaveProjectHotkey(keyboardEvent({ key: 's' })), false)
  assert.equal(isSaveProjectHotkey(keyboardEvent({ key: 's', ctrlKey: true, shiftKey: true })), false)
  assert.equal(isSaveProjectHotkey({ ...keyboardEvent({ key: 's', ctrlKey: true }), repeat: true }), false)
  assert.equal(isReservedEditorHotkeyBinding('Ctrl+S'), true)
  for (const preset of EDITOR_HOTKEY_PRESETS) {
    for (const binding of Object.values(preset.bindings)) {
      assert.notEqual(binding, 'Ctrl+S', `${preset.id} must not bind Ctrl+S`)
    }
  }
})

test('the app shell saves the project on the save shortcut', () => {
  const appSource = readFileSync(new URL('../App.jsx', import.meta.url), 'utf8')
  assert.match(appSource, /isSaveProjectHotkey\(event\)/)
})
