import { useCallback, useEffect, useMemo, useState } from 'react'
import { AlertTriangle, KeyRound, Loader2, Wallet, X, Zap } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import useAssetsStore from '../../stores/assetsStore'
import useGenerationMonitorStore from '../../stores/generationMonitorStore'
import {
  cancelDirectGeneration,
  estimateDirectCost,
  isDirectProvidersAvailable,
  listDirectProviders,
  runDirectGeneration,
} from '../../services/directGeneration'
import {
  defaultsForModel,
  directGeneratedFolderPath,
  directRunBlocker,
  flattenProviderModels,
  formatUsdEstimate,
  OPEN_SETTINGS_EVENT,
  PROVIDER_KEYS_CHANGED_EVENT,
  parseModelKey,
} from '../../utils/directGeneration.mjs'

const FIELD_CLASS = 'w-full rounded-lg border border-sf-dark-600 bg-sf-dark-800 px-3 py-2 text-sm text-sf-text-primary placeholder-sf-text-muted focus:border-sf-accent focus:outline-hidden'
const LABEL_CLASS = 'mb-1 block text-[11px] font-semibold uppercase tracking-[0.12em] text-sf-text-muted'
const LAST_MODEL_KEY = 'drama-studio-direct-model'
const ACTIVE_STATUSES = new Set(['uploading', 'queued', 'running', 'saving'])

function requestSettingsSection(section) {
  window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: { section } }))
}

function readLastModelKey() {
  try {
    return window.localStorage?.getItem(LAST_MODEL_KEY) || ''
  } catch {
    return ''
  }
}

/**
 * Generate › Direct: one prompt sent straight to a cloud provider with the
 * person's own API key (Settings › Cloud providers). Shows the price first,
 * asks before spending, and imports results into Assets › Generated.
 * Needs no ComfyUI, so it is also what cloud-only mode offers.
 */
export default function DirectGeneratePanel({ onOpenSettings = requestSettingsSection }) {
  const { t } = useI18n()
  const assets = useAssetsStore((state) => state.assets)
  const directJobs = useGenerationMonitorStore((state) => state.directJobs)
  const [providersState, setProvidersState] = useState({ loading: true, providers: [], error: '' })
  const [modelKey, setModelKey] = useState(readLastModelKey)
  const [prompt, setPrompt] = useState('')
  const [imageAssetId, setImageAssetId] = useState('')
  const [durationSeconds, setDurationSeconds] = useState(null)
  const [aspectRatio, setAspectRatio] = useState('16:9')
  const [count, setCount] = useState(1)
  const [estimate, setEstimate] = useState(null)
  const [estimateError, setEstimateError] = useState('')
  const [confirming, setConfirming] = useState(false)
  const [notice, setNotice] = useState({ tone: '', text: '' })

  const refreshProviders = useCallback(async () => {
    try {
      const result = await listDirectProviders()
      setProvidersState({ loading: false, providers: result.providers, error: '' })
    } catch (error) {
      setProvidersState({ loading: false, providers: [], error: error?.message || String(error) })
    }
  }, [])

  useEffect(() => {
    void refreshProviders()
    // Keys are added in Settings; pick them up when the person comes back.
    // Settings is an in-app dialog (no window focus), so it also announces
    // every saved or removed key.
    const onFocus = () => { void refreshProviders() }
    window.addEventListener('focus', onFocus)
    window.addEventListener(PROVIDER_KEYS_CHANGED_EVENT, onFocus)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener(PROVIDER_KEYS_CHANGED_EVENT, onFocus)
    }
  }, [refreshProviders])

  const models = useMemo(() => flattenProviderModels(providersState.providers), [providersState.providers])
  const model = models.find((entry) => entry.key === modelKey) || models[0] || null
  const imageAssets = useMemo(() => (assets || []).filter((asset) => asset?.type === 'image'), [assets])
  const imageAsset = imageAssets.find((asset) => asset.id === imageAssetId) || null

  // New model: reset its fields to sensible defaults.
  const activeKey = model?.key || ''
  useEffect(() => {
    if (!model) return
    const defaults = defaultsForModel(model)
    setDurationSeconds(defaults.durationSeconds)
    setAspectRatio(defaults.aspectRatio)
    setCount(defaults.count)
    setConfirming(false)
    try {
      window.localStorage?.setItem(LAST_MODEL_KEY, model.key)
    } catch {
      // Remembering the model is a convenience only.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey])

  useEffect(() => {
    if (!activeKey) return undefined
    let cancelled = false
    // Drop the old price so Generate waits for the one that matches the
    // current settings.
    setEstimate(null)
    setEstimateError('')
    const { providerId, modelId } = parseModelKey(activeKey)
    estimateDirectCost({ providerId, modelId, durationSeconds, aspectRatio, count })
      .then((result) => { if (!cancelled) setEstimate(result) })
      .catch((error) => {
        if (!cancelled) {
          setEstimate(null)
          setEstimateError(error?.message || String(error))
        }
      })
    return () => { cancelled = true }
  }, [activeKey, durationSeconds, aspectRatio, count])

  const blocker = directRunBlocker({ model, hasKey: model?.hasKey, prompt, hasImage: Boolean(imageAsset), estimate })
  const runningJobs = directJobs.filter((job) => ACTIVE_STATUSES.has(job.status))

  const startRun = useCallback(async () => {
    if (!model || !estimate) return
    setConfirming(false)
    const { providerId, modelId } = parseModelKey(model.key)
    const folder = directGeneratedFolderPath(model.kind, model.label).join(' › ')
    setNotice({ tone: 'info', text: t('generate.direct.started', { model: model.label }, `Sent to ${model.providerLabel}. Follow it in the generation monitor.`) })
    try {
      const outcome = await runDirectGeneration({
        providerId,
        modelId,
        modelLabel: model.label,
        kind: model.kind,
        prompt: prompt.trim(),
        imageSource: model.acceptsImage ? imageAsset : null,
        durationSeconds,
        aspectRatio,
        count,
        confirmedCostUsd: estimate.usd,
      })
      const added = outcome.assets.length
      setNotice(added
        ? { tone: 'ok', text: t('generate.direct.added', { count: added, folder }, `Added ${added} result${added === 1 ? '' : 's'} to Assets › ${folder}.`) }
        : { tone: 'ok', text: t('generate.direct.keptOutside', { paths: outcome.kept.join(', ') }, `Finished. Open a project to import it; the file is saved at ${outcome.kept.join(', ')}.`) })
    } catch (error) {
      if (error?.code === 'PROVIDER_CANCELED') setNotice({ tone: 'info', text: t('generate.direct.canceled', undefined, 'Canceled.') })
      else setNotice({ tone: 'error', text: error?.message || String(error) })
    }
  }, [aspectRatio, count, durationSeconds, estimate, imageAsset, model, prompt, t])

  if (!isDirectProvidersAvailable()) {
    return <p className="p-4 text-sm text-sf-text-muted">{t('generate.direct.desktopOnly', undefined, 'Direct generation is only available in the desktop app.')}</p>
  }

  const noKeys = !providersState.loading && models.length > 0 && !providersState.providers.some((provider) => provider.hasKey)

  return (
    <div className="space-y-4" data-testid="direct-generate-panel">
      <div>
        <h3 className="flex items-center gap-2 text-sm font-semibold text-sf-text-primary">
          <Zap className="h-4 w-4 text-sf-accent" />
          {t('generate.direct.title', undefined, 'Direct: your own provider account')}
        </h3>
        <p className="mt-1 text-xs text-sf-text-muted">
          {t('generate.direct.help', undefined, 'Sends your prompt straight to fal.ai or the Gemini API with your own key. You see the price first; the provider bills your account. No ComfyUI needed.')}
        </p>
      </div>

      {providersState.error && <p role="alert" className="text-xs text-red-300">{providersState.error}</p>}

      {noKeys && (
        <div className="flex flex-wrap items-center gap-3 rounded-lg border border-sf-accent/40 bg-sf-accent/10 px-3 py-2.5 text-xs text-sf-text-primary">
          <KeyRound className="h-4 w-4 text-sf-accent" />
          <span className="flex-1">{t('generate.direct.noKeys', undefined, 'Add a fal.ai or Gemini API key to start.')}</span>
          <button type="button" onClick={() => onOpenSettings('providers')} className="rounded-md bg-sf-accent px-3 py-1.5 text-xs font-semibold text-sf-accent-on hover:bg-sf-accent-hover">
            {t('generate.direct.addKey', undefined, 'Add a key')}
          </button>
        </div>
      )}

      <div>
        <label htmlFor="direct-model" className={LABEL_CLASS}>{t('generate.direct.model', undefined, 'Model')}</label>
        <select id="direct-model" value={model?.key || ''} onChange={(event) => setModelKey(event.target.value)} className={FIELD_CLASS} disabled={!models.length}>
          {providersState.providers.map((provider) => (
            <optgroup key={provider.id} label={provider.hasKey ? provider.label : `${provider.label} (${t('generate.direct.noKeyShort', undefined, 'no key yet')})`}>
              {models.filter((entry) => entry.providerId === provider.id).map((entry) => (
                <option key={entry.key} value={entry.key}>{entry.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
        {model && !model.hasKey && !noKeys && (
          <button type="button" onClick={() => onOpenSettings('providers')} className="mt-1 text-[11px] text-sf-accent hover:underline">
            {t('generate.direct.addProviderKey', { provider: model.providerLabel }, `Add your ${model.providerLabel} key`)}
          </button>
        )}
      </div>

      <div>
        <label htmlFor="direct-prompt" className={LABEL_CLASS}>{t('generate.direct.prompt', undefined, 'Prompt')}</label>
        <textarea
          id="direct-prompt"
          rows={4}
          value={prompt}
          onChange={(event) => { setPrompt(event.target.value); setConfirming(false) }}
          placeholder={t('generate.direct.promptPlaceholder', undefined, 'Describe the shot: subject, action, camera, light, style.')}
          className={FIELD_CLASS}
        />
      </div>

      {model?.acceptsImage && (
        <div>
          <label htmlFor="direct-image" className={LABEL_CLASS}>
            {model.needsImage
              ? t('generate.direct.imageRequired', undefined, 'Reference image')
              : t('generate.direct.imageOptional', undefined, 'Reference image (optional)')}
          </label>
          <select id="direct-image" value={imageAssetId} onChange={(event) => { setImageAssetId(event.target.value); setConfirming(false) }} className={FIELD_CLASS}>
            <option value="">{model.needsImage ? t('generate.direct.chooseImage', undefined, 'Choose an image from Assets…') : t('generate.direct.noImage', undefined, 'None')}</option>
            {imageAssets.map((asset) => <option key={asset.id} value={asset.id}>{asset.name}</option>)}
          </select>
          {model.needsImage && imageAssets.length === 0 && (
            <p className="mt-1 text-[11px] text-sf-text-muted">{t('generate.direct.importImageFirst', undefined, 'Import an image into Assets first.')}</p>
          )}
        </div>
      )}

      <div className="flex flex-wrap gap-4">
        {model?.durations?.length > 0 && (
          <div>
            <label htmlFor="direct-length" className={LABEL_CLASS}>{t('generate.direct.length', undefined, 'Length')}</label>
            <select id="direct-length" value={durationSeconds ?? ''} onChange={(event) => { setDurationSeconds(Number(event.target.value)); setConfirming(false) }} className={FIELD_CLASS} disabled={model.durations.length < 2}>
              {model.durations.map((seconds) => <option key={seconds} value={seconds}>{`${seconds} s`}</option>)}
            </select>
          </div>
        )}
        {model?.aspectRatios?.length > 0 && (
          <div>
            <span className={LABEL_CLASS}>{t('generate.direct.shape', undefined, 'Shape')}</span>
            <div className="flex gap-1">
              {model.aspectRatios.map((ratio) => (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => { setAspectRatio(ratio); setConfirming(false) }}
                  aria-pressed={aspectRatio === ratio}
                  className={`rounded-md border px-3 py-2 text-xs ${aspectRatio === ratio ? 'border-sf-accent bg-sf-accent/15 text-sf-accent' : 'border-sf-dark-600 bg-sf-dark-800 text-sf-text-secondary hover:border-sf-dark-500'}`}
                >
                  {ratio}
                </button>
              ))}
            </div>
          </div>
        )}
        {model?.maxCount > 1 && (
          <div>
            <label htmlFor="direct-count" className={LABEL_CLASS}>{t('generate.direct.count', undefined, 'How many')}</label>
            <select id="direct-count" value={count} onChange={(event) => { setCount(Number(event.target.value)); setConfirming(false) }} className={FIELD_CLASS}>
              {Array.from({ length: model.maxCount }, (_, index) => index + 1).map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
          </div>
        )}
      </div>

      <div className="rounded-lg border border-sf-dark-700 bg-sf-dark-800/60 px-3 py-2.5">
        <div className="flex items-center gap-2 text-sm text-sf-text-primary">
          <Wallet className="h-4 w-4 text-sf-accent" />
          {estimate
            ? t('generate.direct.estimate', { price: formatUsdEstimate(estimate.usd) }, `Estimated price: ${formatUsdEstimate(estimate.usd)}`)
            : t('generate.direct.estimating', undefined, 'Working out the price…')}
        </div>
        {estimate?.breakdown && <p className="mt-0.5 text-[11px] text-sf-text-muted">{estimate.breakdown}. {t('generate.direct.estimateNote', undefined, 'List price; the provider bills the exact amount.')}</p>}
        {estimateError && <p role="alert" className="mt-0.5 text-[11px] text-red-300">{estimateError}</p>}
      </div>

      {!confirming ? (
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={() => setConfirming(true)}
            disabled={Boolean(blocker)}
            className="rounded-lg bg-sf-accent px-4 py-2 text-sm font-semibold text-sf-accent-on hover:bg-sf-accent-hover disabled:opacity-50"
            data-testid="direct-generate"
          >
            {t('generate.direct.generate', undefined, 'Generate')}
          </button>
          {blocker && <span className="text-[11px] text-sf-text-muted">{blocker}</span>}
        </div>
      ) : (
        <div className="space-y-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-3" role="alertdialog" aria-label={t('generate.direct.confirmTitle', undefined, 'Confirm spending')}>
          <p className="flex items-center gap-2 text-sm text-sf-text-primary">
            <AlertTriangle className="h-4 w-4 text-amber-300" />
            {t('generate.direct.confirm', { price: formatUsdEstimate(estimate?.usd), provider: model?.providerLabel }, `This spends ${formatUsdEstimate(estimate?.usd)} on your ${model?.providerLabel} account.`)}
          </p>
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={() => { void startRun() }} className="rounded-lg bg-sf-accent px-4 py-2 text-sm font-semibold text-sf-accent-on hover:bg-sf-accent-hover" data-testid="direct-confirm-spend">
              {t('generate.direct.confirmButton', { price: formatUsdEstimate(estimate?.usd) }, `Spend ${formatUsdEstimate(estimate?.usd)} and generate`)}
            </button>
            <button type="button" onClick={() => setConfirming(false)} className="rounded-lg border border-sf-dark-500 px-4 py-2 text-sm text-sf-text-secondary hover:bg-sf-dark-700">
              {t('common.cancel', undefined, 'Cancel')}
            </button>
          </div>
        </div>
      )}

      {notice.text && (
        <p role={notice.tone === 'error' ? 'alert' : 'status'} className={`text-xs ${notice.tone === 'error' ? 'text-red-300' : 'text-sf-text-secondary'}`}>
          {notice.text}
        </p>
      )}

      {runningJobs.length > 0 && (
        <div className="space-y-1.5">
          <span className={LABEL_CLASS}>{t('generate.direct.running', undefined, 'Running')}</span>
          {runningJobs.map((job) => (
            <div key={job.id} className="flex items-center gap-2 rounded-lg border border-sf-dark-700 bg-sf-dark-800/60 px-3 py-2 text-xs">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-sf-accent" />
              <span className="min-w-0 flex-1 truncate text-sf-text-primary">{job.workflowLabel}: {job.prompt}</span>
              <button
                type="button"
                onClick={() => { void cancelDirectGeneration(job.id).catch(() => {}) }}
                className="inline-flex items-center gap-1 rounded-sm px-2 py-1 text-[11px] text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary"
              >
                <X className="h-3 w-3" />
                {t('common.cancel', undefined, 'Cancel')}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
