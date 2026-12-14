import { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, CheckCircle2, ExternalLink, KeyRound } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import {
  forgetDirectProviderKey,
  isDirectProvidersAvailable,
  listDirectProviders,
  saveDirectProviderKey,
  testDirectProviderKey,
} from '../../services/directGeneration'
import { PROVIDER_KEYS_CHANGED_EVENT, formatUsd, keyCheckDetail, providerKeyState, savedKeyCheckNotice } from '../../utils/directGeneration.mjs'

const INPUT_CLASS = 'w-full rounded-sm border border-sf-dark-600 bg-sf-dark-800 px-3 py-2 text-sm text-sf-text-primary placeholder-sf-text-muted focus:border-sf-accent focus:outline-hidden'
const BUTTON_CLASS = 'rounded-sm bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:bg-sf-dark-600 disabled:opacity-60'
function announceKeysChanged() {
  window.dispatchEvent(new CustomEvent(PROVIDER_KEYS_CHANGED_EVENT))
}

const PRIMARY_BUTTON_CLASS = 'rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-accent-on transition-colors hover:bg-sf-accent-hover disabled:opacity-60'

function ProviderCard({ provider, encryptionAvailable, onChanged }) {
  const { t } = useI18n()
  const [keyInput, setKeyInput] = useState('')
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState({ tone: '', text: '' })
  const [balance, setBalance] = useState(null)
  // What the last check of the STORED key said; '' until one ran.
  const [storedKeyState, setStoredKeyState] = useState('')

  const run = async (name, action) => {
    setBusy(name)
    setMessage({ tone: '', text: '' })
    try {
      const result = await action()
      if (result?.ok === false) setMessage({ tone: 'error', text: result.message || t('settings.providers.failed', undefined, 'That did not work.') })
      else if (result?.message) setMessage({ tone: result.tone || 'ok', text: result.message })
      await onChanged()
    } catch (error) {
      setMessage({ tone: 'error', text: error?.message || String(error) })
    } finally {
      setBusy('')
    }
  }

  const save = () => run('save', async () => {
    await saveDirectProviderKey(provider.id, keyInput)
    setKeyInput('')
    announceKeysChanged()
    // Check the stored key right away, so a wrong key is caught here.
    const check = await testDirectProviderKey(provider.id)
    if (check?.balance != null) setBalance(check.balance)
    const notice = savedKeyCheckNotice(check)
    setStoredKeyState(notice.keyState)
    return { ok: true, tone: notice.tone, message: notice.text }
  })

  const test = () => run('test', async () => {
    const pasted = keyInput.trim()
    const result = await testDirectProviderKey(provider.id, pasted)
    if (result?.balance != null) setBalance(result.balance)
    // Testing a pasted (unsaved) key says nothing about the stored one.
    if (!pasted) setStoredKeyState(providerKeyState(result))
    return { ok: result?.ok === true, message: keyCheckDetail(result?.message) }
  })

  const remove = () => run('remove', async () => {
    await forgetDirectProviderKey(provider.id)
    announceKeysChanged()
    setBalance(null)
    setStoredKeyState('')
    return { ok: true, message: t('settings.providers.removed', undefined, 'Key removed.') }
  })

  const modelNames = (provider.models || []).map((model) => String(model.label || model.id).split(' — ')[0])

  return (
    <div className="space-y-2 rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3" data-testid={`cloud-provider-${provider.id}`}>
      <div className="flex items-center gap-2">
        <KeyRound className="h-4 w-4 text-sf-accent" />
        <p className="flex-1 text-sm text-sf-text-primary">{provider.label}</p>
        {provider.hasKey && storedKeyState === 'rejected' && (
          <span className="inline-flex items-center gap-1 text-[11px] text-red-300" data-testid={`cloud-provider-${provider.id}-key-rejected`}>
            <AlertTriangle className="h-3 w-3" />
            {t('settings.providers.storedRejected', undefined, 'Key does not work')}
          </span>
        )}
        {provider.hasKey && storedKeyState !== 'rejected' && (
          <span className="inline-flex items-center gap-1 text-[11px] text-sf-accent">
            <CheckCircle2 className="h-3 w-3" />
            {t('settings.providers.stored', undefined, 'Key stored')}
          </span>
        )}
      </div>
      {modelNames.length > 0 && (
        <p className="text-[11px] text-sf-text-muted">{modelNames.join(' · ')}</p>
      )}
      <input
        type="password"
        autoComplete="off"
        spellCheck={false}
        value={keyInput}
        onChange={(event) => setKeyInput(event.target.value)}
        placeholder={provider.hasKey
          ? t('settings.providers.savedPlaceholder', undefined, 'Saved. Paste a new key to replace it')
          : t('settings.providers.placeholder', { provider: provider.label }, `Paste your ${provider.label} API key`)}
        className={INPUT_CLASS}
        aria-label={t('settings.providers.keyLabel', { provider: provider.label }, `${provider.label} API key`)}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => { void save() }} disabled={busy !== '' || !keyInput.trim() || !encryptionAvailable} className={PRIMARY_BUTTON_CLASS}>
          {busy === 'save' ? t('settings.providers.saving', undefined, 'Saving…') : t('common.save', undefined, 'Save')}
        </button>
        <button type="button" onClick={() => { void test() }} disabled={busy !== '' || (!provider.hasKey && !keyInput.trim())} className={BUTTON_CLASS}>
          {busy === 'test' ? t('settings.providers.testing', undefined, 'Testing…') : t('settings.providers.test', undefined, 'Test')}
        </button>
        {provider.hasKey && (
          <button type="button" onClick={() => { void remove() }} disabled={busy !== ''} className={BUTTON_CLASS}>
            {t('settings.providers.remove', undefined, 'Remove key')}
          </button>
        )}
        <a href={provider.keyUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] text-sf-accent hover:underline">
          {t('settings.providers.getKey', undefined, 'Get a key')}
          <ExternalLink className="h-2.5 w-2.5" />
        </a>
        {provider.billingUrl && (
          <a href={provider.billingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1 text-[11px] text-sf-text-secondary hover:underline">
            {t('settings.providers.billing', undefined, 'Billing and usage')}
            <ExternalLink className="h-2.5 w-2.5" />
          </a>
        )}
      </div>
      {provider.balanceSupported && balance != null && (
        <p className="text-[11px] text-sf-text-secondary">{t('settings.providers.balance', { amount: formatUsd(balance) }, `Balance: ${formatUsd(balance)}`)}</p>
      )}
      {!provider.balanceSupported && (
        <p className="text-[11px] text-sf-text-muted">
          {t('settings.providers.noBalance', { provider: provider.label }, `${provider.label} does not share your balance with apps. Check it on their billing page.`)}
        </p>
      )}
      {message.text && (
        <p role={message.tone === 'error' ? 'alert' : 'status'} className={`text-[11px] ${message.tone === 'error' ? 'text-red-300' : 'text-sf-text-secondary'}`}>
          {message.text}
        </p>
      )}
    </div>
  )
}

/**
 * Settings › Cloud providers: your own API keys for fal.ai and the Gemini API.
 * Keys are encrypted by the OS and stay in the main process; this page only
 * learns whether one is stored. Generate › Direct uses them.
 */
export default function CloudProvidersSettings() {
  const { t } = useI18n()
  const [state, setState] = useState({ loading: true, encryptionAvailable: true, providers: [], error: '' })

  const refresh = useCallback(async () => {
    try {
      const next = await listDirectProviders()
      setState({ loading: false, error: '', ...next })
    } catch (error) {
      setState((current) => ({ ...current, loading: false, error: error?.message || String(error) }))
    }
  }, [])

  useEffect(() => { void refresh() }, [refresh])

  if (!isDirectProvidersAvailable()) {
    return <p className="text-sm text-sf-text-muted">{t('settings.providers.desktopOnly', undefined, 'Cloud providers are only available in the desktop app.')}</p>
  }

  return (
    <div className="space-y-3" data-testid="cloud-providers-settings">
      <p className="text-xs text-sf-text-secondary">
        {t('settings.providers.intro', undefined, 'Use your own account at a cloud AI provider. Generate › Direct shows the price before anything is spent, and the provider bills you directly. No ComfyUI needed.')}
      </p>
      {!state.encryptionAvailable && !state.loading && (
        <p className="text-[11px] text-amber-200">
          {t('settings.providers.noEncryption', undefined, 'Unlock your OS keychain to save provider keys. This system cannot encrypt them right now.')}
        </p>
      )}
      {state.error && <p role="alert" className="text-[11px] text-red-300">{state.error}</p>}
      {state.providers.map((provider) => (
        <ProviderCard key={provider.id} provider={provider} encryptionAvailable={state.encryptionAvailable} onChanged={refresh} />
      ))}
    </div>
  )
}
