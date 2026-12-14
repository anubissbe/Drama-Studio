import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, Cloud, ExternalLink } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import {
  forgetComfyCloudKey,
  readComfyCloudSettings,
  saveComfyCloudKey,
  testComfyCloudKey,
} from '../../services/comfyCloud'
import { describeCloudKeySave } from '../../utils/comfyCloudRun.mjs'

const INPUT_CLASS = 'w-full rounded-sm border border-sf-dark-600 bg-sf-dark-800 px-3 py-2 text-sm text-sf-text-primary placeholder-sf-text-muted focus:border-sf-accent focus:outline-hidden'
const BUTTON_CLASS = 'rounded-sm bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:bg-sf-dark-600 disabled:opacity-60'
const PRIMARY_BUTTON_CLASS = 'rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-dark-950 transition-colors hover:bg-sf-accent-hover disabled:opacity-60'

/**
 * Settings › ComfyUI Connection › Comfy Cloud: the API key for running a
 * workflow on cloud.comfy.org instead of a ComfyUI on this machine. Stored
 * encrypted in the main process and never read back by the window.
 */
export default function ComfyCloudSettings() {
  const { t } = useI18n()
  const [state, setState] = useState({ hasKey: false, encryptionAvailable: true })
  const [keyInput, setKeyInput] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState({ tone: '', text: '' })

  const refresh = useCallback(async () => {
    setState(await readComfyCloudSettings())
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const run = async (name, action) => {
    setBusy(name)
    setMessage({ tone: '', text: '' })
    try {
      const result = await action()
      if (result?.ok === false) setMessage({ tone: 'error', text: result.message || t('settings.cloud.failed', undefined, 'That did not work.') })
      else if (result?.message) setMessage({ tone: result.tone || 'ok', text: result.message })
      await refresh()
    } catch (error) {
      setMessage({ tone: 'error', text: error?.message || String(error) })
    } finally {
      setBusy('')
    }
  }

  const save = () => run('save', async () => {
    const key = keyInput.trim()
    if (!key) return { ok: false, message: t('settings.cloud.emptyKey', undefined, 'Paste a Comfy Cloud API key first.') }
    // Main checks the key with one cheap GET first and refuses one Cloud rejects.
    const saved = describeCloudKeySave(await saveComfyCloudKey(key))
    setKeyInput('')
    return { ok: true, tone: saved.tone, message: saved.message }
  })

  const test = () => run('test', async () => {
    const result = await testComfyCloudKey(keyInput.trim())
    return { ok: result?.ok === true, message: result?.message || '' }
  })

  const remove = () => run('remove', async () => {
    await forgetComfyCloudKey()
    return { ok: true, message: t('settings.cloud.removed', undefined, 'Key removed.') }
  })

  return (
    <div className="space-y-2 rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3" data-testid="comfy-cloud-settings">
      <div className="flex items-center gap-2">
        <Cloud className="h-4 w-4 text-sf-accent" />
        <p className="text-sm text-sf-text-primary">{t('settings.cloud.title', undefined, 'Comfy Cloud')}</p>
      </div>
      <p className="text-[11px] text-sf-text-muted">
        {t('settings.cloud.help', undefined, 'Run a workflow on cloud.comfy.org instead of a ComfyUI on this machine. Comfy Cloud needs its own API key and an active Cloud plan; outputs are saved next to your Drama Studio data and can be imported into the project.')}{' '}
        <a href="https://platform.comfy.org" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sf-accent hover:underline">
          {t('settings.cloud.getKey', undefined, 'Get a key on platform.comfy.org')}
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
      </p>
      <input
        id="comfy-cloud-key"
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={keyInput}
        onChange={(event) => setKeyInput(event.target.value)}
        placeholder={state.hasKey
          ? t('settings.cloud.savedPlaceholder', undefined, 'Saved — paste a new key to replace it')
          : t('settings.cloud.placeholder', undefined, 'Paste your Comfy Cloud API key')}
        className={INPUT_CLASS}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => { void save() }} disabled={busy !== ''} className={PRIMARY_BUTTON_CLASS} data-testid="comfy-cloud-save">
          {busy === 'save' ? t('settings.cloud.saving', undefined, 'Saving…') : t('common.save', undefined, 'Save')}
        </button>
        <button type="button" onClick={() => { void test() }} disabled={busy !== '' || (!state.hasKey && !keyInput.trim())} className={BUTTON_CLASS} data-testid="comfy-cloud-test">
          {busy === 'test' ? t('settings.cloud.testing', undefined, 'Testing…') : t('settings.cloud.test', undefined, 'Test key')}
        </button>
        {state.hasKey && (
          <button type="button" onClick={() => { void remove() }} disabled={busy !== ''} className={BUTTON_CLASS}>
            {t('settings.cloud.remove', undefined, 'Remove key')}
          </button>
        )}
        {state.hasKey && (
          <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
            <CheckCircle2 className="h-3 w-3" />
            {t('settings.cloud.stored', undefined, 'A key is stored')}
          </span>
        )}
      </div>
      {!state.encryptionAvailable && (
        <p className="text-[11px] text-amber-200">
          {t('settings.cloud.noEncryption', undefined, 'This system cannot encrypt saved keys, so a Comfy Cloud key cannot be stored here.')}
        </p>
      )}
      {message.text && (
        <p role={message.tone === 'error' ? 'alert' : 'status'} className={`text-[11px] ${message.tone === 'error' ? 'text-red-300' : message.tone === 'warning' ? 'text-amber-200' : 'text-sf-text-secondary'}`}>
          {message.text}
        </p>
      )}
    </div>
  )
}
