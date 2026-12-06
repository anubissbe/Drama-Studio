import { useCallback, useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, Loader2, Sparkles } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import {
  acknowledgeCivitaiNsfw,
  forgetCivitaiToken,
  hasAcknowledgedCivitaiNsfw,
  readCivitaiNsfwSetting,
  readCivitaiTokenState,
  requestCivitaiBrowser,
  saveCivitaiToken,
  testCivitaiToken,
  writeCivitaiNsfwSetting,
} from '../../services/civitai'

const INPUT_CLASS = 'w-full rounded border border-sf-dark-600 bg-sf-dark-800 px-3 py-2 text-sm text-sf-text-primary placeholder-sf-text-muted focus:border-sf-accent focus:outline-none'
const BUTTON_CLASS = 'rounded bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:bg-sf-dark-600 disabled:opacity-60'
const PRIMARY_BUTTON_CLASS = 'rounded bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-dark-950 transition-colors hover:bg-sf-accent-hover disabled:opacity-60'

/**
 * Settings › CivitAI: the API token (stored encrypted by the main process and
 * never read back), the NSFW toggle that mirrors the browser header, and the
 * entry point to the browser.
 */
export default function CivitaiSettings() {
  const { t } = useI18n()
  const [tokenState, setTokenState] = useState({ hasToken: false, encryptionAvailable: true })
  const [tokenInput, setTokenInput] = useState('')
  const [nsfwEnabled, setNsfwEnabled] = useState(false)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState({ tone: '', text: '' })

  const refresh = useCallback(async () => {
    setTokenState(await readCivitaiTokenState())
    setNsfwEnabled((await readCivitaiNsfwSetting()) === true)
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  const run = async (name, action) => {
    setBusy(name)
    setMessage({ tone: '', text: '' })
    try {
      const result = await action()
      if (result?.error) setMessage({ tone: 'error', text: result.error })
      else if (result?.message) setMessage({ tone: result.ok === false ? 'error' : 'ok', text: result.message })
      await refresh()
    } catch (error) {
      setMessage({ tone: 'error', text: error?.message || String(error) })
    } finally {
      setBusy('')
    }
  }

  const saveToken = () => run('save', async () => {
    const token = tokenInput.trim()
    if (!token) return { ok: false, message: t('civitai.settings.emptyToken', undefined, 'Paste a CivitAI API token first.') }
    await saveCivitaiToken(token)
    setTokenInput('')
    return { ok: true, message: t('civitai.settings.saved', undefined, 'Token saved on this computer.') }
  })

  const testToken = () => run('test', async () => testCivitaiToken())

  const removeToken = () => run('remove', async () => {
    await forgetCivitaiToken()
    return { ok: true, message: t('civitai.settings.removed', undefined, 'Token removed.') }
  })

  const toggleNsfw = () => {
    const next = !nsfwEnabled
    if (next && !hasAcknowledgedCivitaiNsfw()) acknowledgeCivitaiNsfw()
    setNsfwEnabled(next)
    void writeCivitaiNsfwSetting(next)
  }

  return (
    <div className="space-y-4" data-testid="civitai-settings">
      <div className="rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="text-sm text-sf-text-primary">{t('civitai.settings.title', undefined, 'CivitAI browser')}</p>
            <p className="mt-0.5 text-[11px] text-sf-text-muted">
              {t('civitai.settings.help', undefined, 'Browse models, LoRAs and ComfyUI workflows and install them into your own folders.')}
            </p>
          </div>
          <button type="button" onClick={() => requestCivitaiBrowser()} className={`${PRIMARY_BUTTON_CLASS} inline-flex items-center gap-1.5`}>
            <Sparkles className="h-3.5 w-3.5" />
            {t('civitai.browserButton', undefined, 'Browse CivitAI')}
          </button>
        </div>
      </div>

      <div>
        <label htmlFor="civitai-token" className="mb-1 block text-xs text-sf-text-muted">
          {t('civitai.settings.tokenLabel', undefined, 'CivitAI API token (optional)')}
        </label>
        <input
          id="civitai-token"
          type="password"
          autoComplete="off"
          spellCheck={false}
          value={tokenInput}
          onChange={(event) => setTokenInput(event.target.value)}
          placeholder={tokenState.hasToken
            ? t('civitai.settings.tokenSavedPlaceholder', undefined, 'Saved — paste a new token to replace it')
            : t('civitai.settings.tokenPlaceholder', undefined, 'Paste your CivitAI API token')}
          className={INPUT_CLASS}
        />
        <p className="mt-1 text-[11px] text-sf-text-muted">
          {t('civitai.settings.tokenHelp', undefined, 'Browsing works without an account. A token is only needed for gated or early-access downloads, and it stays encrypted on this computer.')}{' '}
          <a href="https://civitai.com/user/account" target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-sf-accent hover:underline">
            {t('civitai.settings.getToken', undefined, 'Get a token on civitai.com')}
            <ExternalLink className="h-2.5 w-2.5" />
          </a>
        </p>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => { void saveToken() }} disabled={busy !== ''} className={PRIMARY_BUTTON_CLASS}>
            {busy === 'save' ? <Loader2 className="h-3 w-3 animate-spin" /> : t('common.save', undefined, 'Save')}
          </button>
          <button type="button" onClick={() => { void testToken() }} disabled={busy !== '' || !tokenState.hasToken} className={BUTTON_CLASS}>
            {busy === 'test' ? t('civitai.settings.testing', undefined, 'Testing…') : t('civitai.settings.test', undefined, 'Test token')}
          </button>
          {tokenState.hasToken && (
            <button type="button" onClick={() => { void removeToken() }} disabled={busy !== ''} className={BUTTON_CLASS}>
              {t('civitai.settings.remove', undefined, 'Remove token')}
            </button>
          )}
          {tokenState.hasToken && (
            <span className="inline-flex items-center gap-1 text-[11px] text-emerald-300">
              <CheckCircle2 className="h-3 w-3" />
              {t('civitai.settings.stored', undefined, 'A token is stored')}
            </span>
          )}
        </div>
        {!tokenState.encryptionAvailable && (
          <p className="mt-1 text-[11px] text-amber-200">
            {t('civitai.settings.noEncryption', undefined, 'This system cannot encrypt saved keys, so a CivitAI token cannot be stored here.')}
          </p>
        )}
        {message.text && (
          <p
            role={message.tone === 'error' ? 'alert' : 'status'}
            className={`mt-2 text-[11px] ${message.tone === 'error' ? 'text-red-300' : 'text-sf-text-secondary'}`}
          >
            {message.text}
          </p>
        )}
      </div>

      <div className="flex items-center justify-between rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3">
        <div className="min-w-0 pr-3">
          <label htmlFor="civitai-nsfw" className="text-sm text-sf-text-primary">
            {t('civitai.settings.nsfwLabel', undefined, 'Show mature content')}
          </label>
          <p className="mt-0.5 text-[11px] text-sf-text-muted">
            {t('civitai.settings.nsfwHelp', undefined, 'Off by default. When on, CivitAI also returns mature results. Mature results you see also depend on your own CivitAI account settings and region.')}
          </p>
        </div>
        <button
          id="civitai-nsfw"
          type="button"
          role="switch"
          aria-checked={nsfwEnabled}
          onClick={toggleNsfw}
          className={`h-5 w-10 shrink-0 rounded-full transition-colors ${nsfwEnabled ? 'bg-sf-accent' : 'bg-sf-dark-600'}`}
        >
          <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${nsfwEnabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      </div>

      <p className="text-[11px] text-sf-text-muted">
        {t('civitai.settings.accountNote', undefined, 'Installs use your own CivitAI account and download the files into your ComfyUI folders. Drama Studio does not host or redistribute models.')}
      </p>
    </div>
  )
}
