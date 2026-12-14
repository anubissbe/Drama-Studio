import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, BookOpen, CheckCircle2, Download, ExternalLink, FolderOpen, Heart, Image as ImageIcon, Loader2, Search, Workflow, X } from 'lucide-react'
import ConfirmDialog from '../ConfirmDialog'
import { useI18n } from '../../i18n/I18nContext'
import { trapDialogFocus } from '../../utils/dialogFocus.mjs'
import {
  CIVITAI_MODEL_TYPES,
  CIVITAI_PERIOD_VALUES,
  CIVITAI_SORT_VALUES,
  CIVITAI_TYPE_CHIPS,
  civitaiCommercialUse,
  civitaiCommercialUseLabel,
  civitaiLicenseSummary,
  civitaiCoverImage,
  civitaiHtmlToText,
  civitaiNsfwLevel,
  civitaiSizeBytes,
  civitaiTargetSubdir,
  formatCivitaiSize,
  isCivitaiWorkflowType,
  shouldFlagCivitaiCard,
} from '../../utils/civitaiModels.mjs'
import { filterCivitaiFavorites } from '../../utils/civitaiFavorites.mjs'
import { useCivitaiFavoritesStore } from '../../stores/civitaiFavoritesStore'
import { civitaiPromptDraft, civitaiVersionHasMeta } from '../../utils/civitaiImageMeta.mjs'
import { importComfyUiWorkflow, workflowTitleFromFileName } from '../../services/comfyUiWorkflows'
import { openPromptLibrary } from '../../stores/promptLibraryStore'
import { useMatureContent } from '../../hooks/useMatureContent'
import { matureContentConfirmText } from '../../services/matureContent'
import {
  checkCivitaiInstalledFiles,
  chooseCivitaiTargetFolder,
  getCivitaiEnums,
  getCivitaiImageExamples,
  getCivitaiModel,
  importCivitaiImageWorkflow,
  installCivitaiFile,
  readCivitaiTokenState,
  searchCivitaiModels,
  subscribeCivitaiProgress,
} from '../../services/civitai'

const SEARCH_DEBOUNCE_MS = 400
const PAGE_SIZE = 24

const SEARCH_INPUT_CLASS = 'w-full rounded-lg border border-sf-dark-600 bg-sf-dark-900 px-3 py-2 pl-9 text-sm text-sf-text-primary placeholder-sf-text-muted focus:border-sf-accent focus:outline-hidden'
const SELECT_CLASS = 'rounded-lg border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 text-xs text-sf-text-secondary focus:border-sf-accent focus:outline-hidden'

const statLabel = (value) => {
  const count = Number(value) || 0
  if (count >= 1000000) return `${(count / 1000000).toFixed(1)}M`
  if (count >= 1000) return `${(count / 1000).toFixed(1)}K`
  return String(count)
}

const scanBadge = (result) => String(result || '').toLowerCase() === 'success'

/** CivitAI's permission ids (`RentCivit`, `Sell`, …) in plain words. */
const commercialUseText = (uses, t) => uses
  .map((use) => t(`civitai.license.use.${use}`, undefined, civitaiCommercialUseLabel(use)))
  .filter(Boolean)
  .join('; ')

/** Detail pane license line: the same verdict as the card badge, in plain words. */
function LicenseDetail({ model, t }) {
  const license = civitaiLicenseSummary(model)
  const text = license.status === 'allowed'
    ? t('civitai.license.allowedTitle', { uses: commercialUseText(civitaiCommercialUse(model).uses, t) }, 'Commercial use allowed: {{uses}}. Check the model page for the full terms.')
    : license.status === 'not-allowed'
      ? t('civitai.license.notAllowedDetail', undefined, license.text)
      : t('civitai.licenseNote', undefined, license.text)
  return (
    <p data-testid="civitai-license-detail" data-license={license.status} className={license.status === 'unknown' ? '' : 'text-sf-text-secondary'}>
      {text}
    </p>
  )
}

/** Compact commercial-use badge from CivitAI's allowCommercialUse; nothing when CivitAI says nothing. */
function LicenseBadge({ model, t }) {
  const license = civitaiCommercialUse(model)
  if (license.status === 'unknown') return null
  const allowed = license.status === 'allowed'
  const label = allowed
    ? t('civitai.license.allowed', undefined, 'Commercial OK')
    : t('civitai.license.notAllowed', undefined, 'No commercial use')
  const title = allowed
    ? t('civitai.license.allowedTitle', { uses: commercialUseText(license.uses, t) }, 'Commercial use allowed: {{uses}}. Check the model page for the full terms.')
    : t('civitai.license.notAllowedTitle', undefined, 'The creator does not allow commercial use.')
  return (
    <span
      title={title}
      data-testid="civitai-license-badge"
      data-license={license.status}
      className={`shrink-0 rounded-sm px-1 py-px text-[9px] font-medium ${
        allowed ? 'bg-sf-accent/15 text-sf-accent' : 'bg-sf-dark-700 text-sf-text-muted'
      }`}
    >
      {label}
    </span>
  )
}

function FavoriteButton({ active, onToggle, t, className = '' }) {
  const label = active
    ? t('civitai.favorites.remove', undefined, 'Remove from favorites')
    : t('civitai.favorites.add', undefined, 'Add to favorites')
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-pressed={active}
      aria-label={label}
      title={label}
      data-testid="civitai-favorite-toggle"
      className={`rounded-sm p-1 transition-colors ${
        active ? 'text-sf-accent' : 'text-sf-text-secondary hover:text-sf-text-primary'
      } ${className}`}
    >
      <Heart className="h-3.5 w-3.5" fill={active ? 'currentColor' : 'none'} />
    </button>
  )
}

function ModelCard({ model, nsfwEnabled, favorite, onToggleFavorite, onOpen, t }) {
  const [coverFailed, setCoverFailed] = useState(false)
  const flagged = shouldFlagCivitaiCard(model, { nsfwEnabled })
  const level = civitaiNsfwLevel(model)
  const cover = civitaiCoverImage(model)
  const version = model.versions?.[0] || null

  return (
    <div className="group relative overflow-hidden rounded-xl border border-sf-dark-700 bg-sf-dark-900 transition-colors hover:border-sf-accent/60">
      <button
        type="button"
        onClick={() => onOpen(model)}
        data-testid="civitai-model-card"
        className="block w-full text-left"
      >
        <span className="relative block aspect-[3/4] w-full overflow-hidden bg-sf-dark-800">
          {cover && !coverFailed ? (
            <img
              src={cover}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setCoverFailed(true)}
              className={`h-full w-full object-cover transition-transform duration-300 group-hover:scale-105 ${flagged ? 'blur-xl' : ''}`}
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-[11px] text-sf-text-muted">{t('civitai.noPreview', undefined, 'No preview')}</span>
          )}
          {level !== 'None' && (
            <span className="absolute left-1.5 top-1.5 rounded-sm bg-black/70 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-amber-200">
              {t('civitai.nsfwBadge', undefined, 'NSFW')}
            </span>
          )}
          {flagged && (
            <span className="absolute inset-x-1.5 bottom-1.5 rounded-sm bg-black/75 px-2 py-1 text-[10px] text-sf-text-secondary">
              {t('civitai.nsfwHidden', undefined, 'Hidden while the NSFW toggle is off')}
            </span>
          )}
        </span>
        <span className="block space-y-1 px-2.5 py-2">
          <span className="line-clamp-2 block text-xs font-medium leading-snug text-sf-text-primary">{model.name}</span>
          <span className="flex items-center justify-between gap-1 text-[10px] text-sf-text-muted">
            <span className="truncate">{version?.baseModel || model.type}</span>
            <span className="shrink-0">{statLabel(model.stats?.downloadCount)} ↓</span>
          </span>
          <span className="flex items-center justify-between gap-1 text-[10px] text-sf-text-muted">
            <span className="truncate">{model.creator?.username || t('civitai.unknownCreator', undefined, 'Unknown creator')}</span>
            <LicenseBadge model={model} t={t} />
          </span>
        </span>
      </button>
      <FavoriteButton
        active={favorite}
        onToggle={() => onToggleFavorite(model)}
        t={t}
        className="absolute right-1.5 top-1.5 bg-black/60 hover:bg-black/80"
      />
    </div>
  )
}

function FileRow({ file, busy, installed, onInstall, onChooseFolder, t }) {
  const size = formatCivitaiSize(civitaiSizeBytes(file.sizeKB))
  const isInstalled = installed?.installed === true
  return (
    <li className="rounded-lg border border-sf-dark-700 bg-sf-dark-900/70 px-2.5 py-2" data-testid="civitai-file-row">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-medium text-sf-text-primary" title={file.name}>{file.name}</p>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[10px] text-sf-text-muted">
            {size && <span>{size}</span>}
            {file.format && <span>{file.format}</span>}
            {file.fp && <span>{file.fp}</span>}
            {scanBadge(file.virusScan) && (
              <span className="rounded-sm border border-emerald-500/40 bg-emerald-500/10 px-1 text-emerald-300">
                {t('civitai.scanClean', undefined, 'Virus scan passed')}
              </span>
            )}
            {scanBadge(file.pickleScan) && (
              <span className="rounded-sm border border-emerald-500/40 bg-emerald-500/10 px-1 text-emerald-300">
                {t('civitai.pickleClean', undefined, 'Pickle scan passed')}
              </span>
            )}
          </p>
          {file.sha256 && <p className="mt-0.5 truncate font-mono text-[9px] text-sf-text-muted">SHA-256 {file.sha256.slice(0, 16)}…</p>}
          {isInstalled && installed.path ? (
            <p className="mt-0.5 truncate text-[10px] text-sf-text-secondary" title={installed.path} data-testid="civitai-installed-path">
              {t('civitai.installedAt', { path: installed.path }, 'In {{path}}')}
            </p>
          ) : null}
          {!isInstalled && installed?.nameTaken ? (
            <p className="mt-0.5 text-[10px] text-sf-text-muted">
              {t('civitai.nameTaken', undefined, 'A different file with this name is already in that folder.')}
            </p>
          ) : null}
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <button
            type="button"
            onClick={() => onChooseFolder(file)}
            title={t('civitai.chooseFolderTitle', undefined, 'Install into a folder you pick')}
            className="rounded-sm border border-sf-dark-600 p-1 text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
          >
            <FolderOpen className="h-3.5 w-3.5" />
          </button>
          {isInstalled ? (
            <button
              type="button"
              disabled
              data-testid="civitai-installed"
              title={installed.path || undefined}
              className="inline-flex items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] font-medium text-sf-text-secondary"
            >
              <CheckCircle2 className="h-3 w-3" />
              {t('civitai.installed', undefined, 'Installed')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onInstall(file)}
              disabled={busy}
              className="inline-flex items-center gap-1 rounded-sm bg-sf-accent px-2 py-1 text-[11px] font-medium text-sf-dark-950 transition-colors hover:bg-sf-accent-hover disabled:opacity-60"
            >
              {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
              {busy ? t('civitai.installing', undefined, 'Installing…') : t('civitai.install', undefined, 'Install')}
            </button>
          )}
        </div>
      </div>
    </li>
  )
}

/**
 * Phase 2: one example image with its generation data. "Use prompt" opens the
 * prompt library with the prompt as a draft the user reviews and saves; a
 * ComfyUI workflow attached to the image can be imported as a local workflow.
 */
function ExampleRow({ image, nsfwEnabled, importState, onUsePrompt, onImportWorkflow, t }) {
  const [thumbFailed, setThumbFailed] = useState(false)
  const flagged = !nsfwEnabled && image.nsfwLevel !== 'None'
  const busy = importState.imageId === image.id && importState.busy
  const settings = [
    image.model,
    image.sampler,
    image.steps !== null && image.steps !== undefined ? `${image.steps} ${t('civitai.examples.steps', undefined, 'steps')}` : '',
    image.cfgScale !== null && image.cfgScale !== undefined ? `CFG ${image.cfgScale}` : '',
    image.seed !== null && image.seed !== undefined ? `${t('civitai.examples.seed', undefined, 'seed')} ${image.seed}` : '',
  ].filter(Boolean).join(' · ')
  return (
    <li className="rounded-lg border border-sf-dark-700 bg-sf-dark-900/70 p-2" data-testid="civitai-example">
      <div className="flex gap-2">
        <span className="relative block h-16 w-12 shrink-0 overflow-hidden rounded-sm bg-sf-dark-800">
          {image.type === 'image' && image.url && !thumbFailed ? (
            <img
              src={image.url}
              alt=""
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setThumbFailed(true)}
              className={`h-full w-full object-cover ${flagged ? 'blur-md' : ''}`}
            />
          ) : (
            <span className="flex h-full w-full items-center justify-center text-sf-text-muted"><ImageIcon className="h-4 w-4" /></span>
          )}
        </span>
        <div className="min-w-0 flex-1">
          {image.hasPrompt ? (
            <p className="line-clamp-3 wrap-break-word text-[10px] leading-snug text-sf-text-secondary" title={image.prompt}>{image.prompt}</p>
          ) : (
            <p className="text-[10px] italic text-sf-text-muted">{t('civitai.examples.noPrompt', undefined, 'No prompt was saved with this image.')}</p>
          )}
          {settings && <p className="mt-0.5 truncate text-[9px] text-sf-text-muted" title={settings}>{settings}</p>}
        </div>
      </div>
      <div className="mt-1.5 flex flex-wrap items-center gap-1">
        {image.hasPrompt && (
          <button
            type="button"
            data-testid="civitai-example-use-prompt"
            onClick={() => onUsePrompt(image)}
            className="inline-flex items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-0.5 text-[10px] text-sf-text-secondary transition-colors hover:border-sf-accent/60 hover:text-sf-text-primary"
          >
            <BookOpen className="h-3 w-3" />
            {t('civitai.examples.usePrompt', undefined, 'Use prompt')}
          </button>
        )}
        {image.hasWorkflow && (
          <button
            type="button"
            data-testid="civitai-example-import-workflow"
            disabled={importState.busy}
            onClick={() => onImportWorkflow(image)}
            className="inline-flex items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-0.5 text-[10px] text-sf-text-secondary transition-colors hover:border-sf-accent/60 hover:text-sf-text-primary disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Workflow className="h-3 w-3" />}
            {t('civitai.examples.importWorkflow', undefined, 'Import workflow')}
          </button>
        )}
      </div>
      {importState.imageId === image.id && importState.message ? (
        <p className="mt-1 text-[10px] text-sf-text-secondary" role="status">{importState.message}</p>
      ) : null}
      {importState.imageId === image.id && importState.error ? (
        <p className="mt-1 text-[10px] text-red-300" role="alert">{importState.error}</p>
      ) : null}
    </li>
  )
}

/**
 * CivitAI browser: models, LoRAs and workflows with search, the verified
 * filters, an opt-in NSFW toggle and installs into the user's ComfyUI folders.
 * Opened from Generate and Settings through OPEN_CIVITAI_BROWSER_EVENT.
 */
export default function CivitaiBrowserModal({ isOpen, onClose }) {
  const { t } = useI18n()
  const dialogRef = useRef(null)
  const requestRef = useRef(0)

  const [enums, setEnums] = useState({ baseModels: [], types: [] })
  // The browsing toggle mirrors the one app-wide mature-content setting.
  const { enabled: nsfwEnabled, acknowledged: nsfwAcknowledged, setEnabled: setNsfwEnabled } = useMatureContent()
  const [nsfwConfirmOpen, setNsfwConfirmOpen] = useState(false)
  // The same 18+ statement as Settings › Content: accepting it sets the app-wide acknowledgement.
  const nsfwConfirmText = matureContentConfirmText(t)
  const [typeChip, setTypeChip] = useState('')
  const [extraType, setExtraType] = useState('')
  const [baseModel, setBaseModel] = useState('')
  const [baseModelInput, setBaseModelInput] = useState('')
  const [sort, setSort] = useState(CIVITAI_SORT_VALUES[0])
  const [period, setPeriod] = useState('')
  const [queryInput, setQueryInput] = useState('')
  const [query, setQuery] = useState('')
  const [models, setModels] = useState([])
  const [nextCursor, setNextCursor] = useState('')
  const [listState, setListState] = useState({ loading: true, error: '' })
  const [detail, setDetail] = useState({ model: null, loading: false, error: '', versionId: 0 })
  const [install, setInstall] = useState({ fileId: 0, error: '', done: '', targetPath: '' })
  // A workflow file lands in ComfyUI's folder, where Drama Studio cannot run it
  // until it is imported; offer that right here.
  const [workflowImport, setWorkflowImport] = useState({ busy: false, message: '', error: '' })
  const [progress, setProgress] = useState(null)
  // fileId → { installed, path, matchedBy, nameTaken } for the open version.
  const [installedFiles, setInstalledFiles] = useState({})
  const [installedCheckRun, setInstalledCheckRun] = useState(0)
  // Favorites: saved on this computer, or read from the CivitAI account when a token is stored.
  const favorites = useCivitaiFavoritesStore((state) => state.favorites)
  const toggleFavorite = useCivitaiFavoritesStore((state) => state.toggle)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [favoritesSource, setFavoritesSource] = useState('local')
  const [hasToken, setHasToken] = useState(false)
  const accountFavorites = favoritesOnly && favoritesSource === 'account' && hasToken
  const favoriteIds = useMemo(() => new Set(favorites.map((entry) => entry.id)), [favorites])
  // Phase 2: example images of the open version, loaded on request.
  const [examples, setExamples] = useState({ versionId: 0, loading: false, error: '', images: [], loaded: false })
  const [exampleImport, setExampleImport] = useState({ imageId: 0, busy: false, message: '', error: '' })
  const examplesRequestRef = useRef(0)

  // The examples were fetched under one mature-content setting; a change asks again.
  useEffect(() => {
    examplesRequestRef.current += 1
    setExamples({ versionId: 0, loading: false, error: '', images: [], loaded: false })
  }, [nsfwEnabled])

  const activeTypes = useMemo(() => {
    if (extraType) return [extraType]
    const chip = CIVITAI_TYPE_CHIPS.find((entry) => entry.id === typeChip)
    return chip ? [...chip.types] : []
  }, [extraType, typeChip])

  // Every type the API offers must be reachable: the chips are only a shortcut.
  const extraTypes = useMemo(() => {
    const chipped = new Set(CIVITAI_TYPE_CHIPS.flatMap((chip) => chip.types))
    const source = enums.types.length ? enums.types : CIVITAI_MODEL_TYPES
    return source.filter((type) => !chipped.has(type))
  }, [enums.types])

  useEffect(() => {
    if (!isOpen) return undefined
    const previousFocus = document.activeElement
    dialogRef.current?.focus()
    return () => {
      if (previousFocus instanceof HTMLElement) previousFocus.focus()
    }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return undefined
    let cancelled = false
    getCivitaiEnums().then((options) => {
      if (!cancelled) setEnums({ baseModels: options.baseModels || [], types: options.types || [] })
    })
    return () => { cancelled = true }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return undefined
    let cancelled = false
    if (!useCivitaiFavoritesStore.getState().ready) void useCivitaiFavoritesStore.getState().load()
    readCivitaiTokenState().then((state) => {
      if (!cancelled) setHasToken(state.hasToken === true)
    })
    return () => { cancelled = true }
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return undefined
    return subscribeCivitaiProgress((event) => {
      if (!event || typeof event !== 'object') return
      setProgress(event)
    })
  }, [isOpen])

  useEffect(() => {
    const handle = setTimeout(() => setQuery(queryInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(handle)
  }, [queryInput])

  // The base-model field is typed, not picked from a 123-entry list.
  useEffect(() => {
    const handle = setTimeout(() => setBaseModel(baseModelInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(handle)
  }, [baseModelInput])

  const runSearch = useCallback(async ({ cursor = '', append = false } = {}) => {
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setListState((current) => ({ ...current, loading: true, error: '' }))
    try {
      const page = await searchCivitaiModels({
        types: activeTypes,
        baseModels: baseModel ? [baseModel] : [],
        sort,
        period,
        query,
        cursor,
        limit: PAGE_SIZE,
        nsfw: nsfwEnabled,
        favorites: accountFavorites,
      })
      if (requestRef.current !== requestId) return
      setModels((current) => (append ? [...current, ...page.models] : page.models))
      setNextCursor(page.nextCursor || '')
      setListState({ loading: false, error: '' })
    } catch (error) {
      if (requestRef.current !== requestId) return
      setListState({ loading: false, error: error?.message || t('civitai.searchFailed', undefined, 'CivitAI search failed.') })
      if (!append) {
        setModels([])
        setNextCursor('')
      }
    }
  }, [accountFavorites, activeTypes, baseModel, nsfwEnabled, period, query, sort, t])

  // Local favorites need no request: they are filtered from settings.
  const localFavorites = favoritesOnly && !accountFavorites

  useEffect(() => {
    if (!isOpen || localFavorites) return
    setDetail({ model: null, loading: false, error: '', versionId: 0 })
    void runSearch({})
  }, [isOpen, localFavorites, runSearch])

  const openModel = useCallback(async (model) => {
    setDetail({ model, loading: true, error: '', versionId: model?.versions?.[0]?.id || 0 })
    setInstall({ fileId: 0, error: '', done: '', targetPath: '' })
    try {
      const full = await getCivitaiModel(model.id)
      setDetail({ model: full, loading: false, error: '', versionId: full.versions?.[0]?.id || 0 })
    } catch (error) {
      setDetail({
        model,
        loading: false,
        error: error?.message || t('civitai.detailFailed', undefined, 'Could not load the model details.'),
        versionId: model?.versions?.[0]?.id || 0,
      })
    }
  }, [t])

  const loadExamples = useCallback(async (model, version) => {
    if (!model || !version?.id) return
    const requestId = examplesRequestRef.current + 1
    examplesRequestRef.current = requestId
    setExamples({ versionId: version.id, loading: true, error: '', images: [], loaded: false })
    setExampleImport({ imageId: 0, busy: false, message: '', error: '' })
    try {
      const page = await getCivitaiImageExamples({ version, username: model.creator?.username || '', nsfw: nsfwEnabled })
      if (examplesRequestRef.current !== requestId) return
      setExamples({ versionId: version.id, loading: false, error: '', images: page.images, loaded: true })
    } catch (error) {
      if (examplesRequestRef.current !== requestId) return
      setExamples({
        versionId: version.id,
        loading: false,
        error: error?.message || t('civitai.examples.failed', undefined, 'Could not load the example images.'),
        images: [],
        loaded: true,
      })
    }
  }, [nsfwEnabled, t])

  const reusePromptFromExample = useCallback((image) => {
    const draft = civitaiPromptDraft(image)
    if (draft) openPromptLibrary(draft)
  }, [])

  const importExampleWorkflow = useCallback(async (image) => {
    if (!image?.id || exampleImport.busy) return
    setExampleImport({ imageId: image.id, busy: true, message: '', error: '' })
    const result = await importCivitaiImageWorkflow({
      image,
      modelName: detail.model?.name || '',
      nsfw: nsfwEnabled,
      onProgress: (_step, message) => setExampleImport((current) => ({ ...current, message: String(message || '') })),
    })
    if (!result.ok) {
      setExampleImport({ imageId: image.id, busy: false, message: '', error: result.code === 'COMFY_REQUIRED' ? '' : result.error || '' })
      return
    }
    const missingNodes = result.analysis?.unknownNodeTypes?.length || 0
    const missingModels = result.analysis?.modelsMissingUrl?.length || 0
    const gaps = [
      missingNodes ? `${missingNodes} node ${missingNodes === 1 ? 'type is' : 'types are'} not installed in this ComfyUI` : '',
      missingModels ? `${missingModels} model ${missingModels === 1 ? 'file is' : 'files are'} missing` : '',
    ].filter(Boolean)
    setExampleImport({
      imageId: image.id,
      busy: false,
      message: gaps.length ? '' : `Imported "${result.title}". It is now a workflow in Generate › Local.`,
      error: gaps.length ? `Imported into Generate, but it cannot run yet: ${gaps.join(' and ')}.` : '',
    })
  }, [detail.model, exampleImport.busy, nsfwEnabled])

  const applyNsfw = useCallback((enabled) => {
    void setNsfwEnabled(enabled, { confirmed: true })
  }, [setNsfwEnabled])

  const toggleNsfw = useCallback(() => {
    if (nsfwEnabled) {
      void setNsfwEnabled(false)
      return
    }
    if (nsfwAcknowledged) {
      applyNsfw(true)
      return
    }
    setNsfwConfirmOpen(true)
  }, [applyNsfw, nsfwAcknowledged, nsfwEnabled, setNsfwEnabled])

  const runInstall = useCallback(async (file, absoluteTargetDir = '') => {
    const model = detail.model
    const version = (model?.versions || []).find((entry) => entry.id === detail.versionId) || model?.versions?.[0] || null
    if (!model || !version || !file) return
    setInstall({ fileId: file.id, error: '', done: '', targetPath: '' })
    setProgress(null)
    const result = await installCivitaiFile({
      model,
      version,
      file,
      targetSubdir: civitaiTargetSubdir(model.type),
      absoluteTargetDir,
    })
    setProgress(null)
    setInstall({
      fileId: 0,
      error: result.ok ? '' : result.error || '',
      done: result.ok ? (result.skipped ? 'skipped' : 'installed') : '',
      targetPath: result.targetPath || '',
    })
    setWorkflowImport({ busy: false, message: '', error: '' })
    if (result.ok) setInstalledCheckRun((run) => run + 1)
  }, [detail])

  const chooseFolderAndInstall = useCallback(async (file) => {
    const folder = await chooseCivitaiTargetFolder()
    if (!folder) return
    await runInstall(file, folder)
  }, [runInstall])

  /** Register the installed workflow file so My Workflows can run it. */
  const importInstalledWorkflow = useCallback(async () => {
    const filePath = String(install.targetPath || '')
    if (!filePath || workflowImport.busy) return
    setWorkflowImport({ busy: true, message: '', error: '' })
    try {
      const fileName = filePath.split(/[\/]/).pop() || ''
      const result = await importComfyUiWorkflow(
        { path: filePath, name: fileName, title: workflowTitleFromFileName(fileName) },
        { onProgress: (_step, message) => setWorkflowImport((current) => ({ ...current, message: String(message || '') })) },
      )
      const missingNodes = result.analysis?.unknownNodeTypes?.length || 0
      const missingModels = result.analysis?.modelsMissingUrl?.length || 0
      const gaps = [
        missingNodes ? `${missingNodes} node ${missingNodes === 1 ? 'type is' : 'types are'} not installed in this ComfyUI` : '',
        missingModels ? `${missingModels} model ${missingModels === 1 ? 'file is' : 'files are'} missing` : '',
      ].filter(Boolean)
      setWorkflowImport({
        busy: false,
        message: gaps.length ? '' : `Imported "${result.title}". It is now a workflow in Generate › Local.`,
        error: gaps.length ? `Imported into Generate, but it cannot run yet: ${gaps.join(' and ')}.` : '',
      })
    } catch (error) {
      setWorkflowImport({ busy: false, message: '', error: error?.message || String(error) })
    }
  }, [install.targetPath, workflowImport.busy])

  // Mark files that are already in their install folder. Main lists the folder
  // and hashes same-size files (cached); a stale answer for another model or
  // version is dropped.
  useEffect(() => {
    const model = detail.model
    if (!isOpen || !model || detail.loading) {
      setInstalledFiles({})
      return undefined
    }
    const version = (model.versions || []).find((entry) => entry.id === detail.versionId) || model.versions?.[0] || null
    const files = version?.files || []
    setInstalledFiles({})
    if (!files.length) return undefined
    let cancelled = false
    void checkCivitaiInstalledFiles({ modelType: model.type, files }).then((answer) => {
      if (!cancelled) setInstalledFiles(answer.byFileId || {})
    })
    return () => { cancelled = true }
  }, [detail.loading, detail.model, detail.versionId, installedCheckRun, isOpen])

  if (!isOpen) return null

  // The mature filter applies to favorites too: hidden, not blurred, while it is off.
  const favoriteView = favoritesOnly
    ? filterCivitaiFavorites(localFavorites ? favorites : models, localFavorites
      ? { nsfwEnabled, query, types: activeTypes, baseModel }
      : { nsfwEnabled })
    : null
  const visibleModels = favoriteView ? favoriteView.models : models
  const listLoading = localFavorites ? false : listState.loading
  const listError = localFavorites ? '' : listState.error
  const emptyMessage = listError
    ? t('civitai.noResultsAfterError', undefined, 'Nothing to show yet.')
    : favoritesOnly
      ? (localFavorites && favorites.length === 0
        ? t('civitai.favorites.empty', undefined, 'No favorites yet. Use the heart on a model to keep it here.')
        : t('civitai.favorites.noMatch', undefined, 'No favorites match these filters.'))
      : t('civitai.noResults', undefined, 'No models matched that search.')

  const activeModel = detail.model
  const activeVersion = (activeModel?.versions || []).find((version) => version.id === detail.versionId) || activeModel?.versions?.[0] || null
  const description = civitaiHtmlToText(activeModel?.description || '')
  const examplesForVersion = examples.versionId === activeVersion?.id ? examples : null
  const showExamples = Boolean(activeVersion && civitaiVersionHasMeta(activeVersion))
  const progressPercent = Number(progress?.overallPercent)

  return (
    <>
      <div
        className="fixed inset-0 z-90 flex items-center justify-center bg-black/80 p-3 backdrop-blur-xs sm:p-5"
        onMouseDown={(event) => {
          if (event.currentTarget === event.target) onClose?.()
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label={t('civitai.title', undefined, 'CivitAI')}
          tabIndex={-1}
          data-testid="civitai-browser"
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              if (nsfwConfirmOpen) {
                setNsfwConfirmOpen(false)
                return
              }
              onClose?.()
              return
            }
            trapDialogFocus(event, dialogRef.current)
          }}
          className="flex h-full max-h-[900px] w-full max-w-[1400px] flex-col overflow-hidden rounded-2xl border border-sf-dark-600 bg-sf-dark-950 shadow-2xl outline-hidden"
        >
          <header className="flex shrink-0 items-center justify-between gap-3 border-b border-sf-dark-700 px-4 py-3">
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-sf-text-primary">{t('civitai.title', undefined, 'CivitAI')}</h2>
              <p className="truncate text-[11px] text-sf-text-muted">
                {t('civitai.subtitle', undefined, 'Models, LoRAs and ComfyUI workflows, installed into your own folders.')}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={toggleNsfw}
                aria-pressed={nsfwEnabled}
                data-testid="civitai-nsfw-toggle"
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                  nsfwEnabled
                    ? 'border-amber-400/60 bg-amber-400/15 text-amber-200'
                    : 'border-sf-dark-600 text-sf-text-secondary hover:border-sf-dark-400 hover:text-sf-text-primary'
                }`}
              >
                {nsfwEnabled ? t('civitai.nsfwOn', undefined, 'NSFW on') : t('civitai.nsfwOff', undefined, 'NSFW off')}
              </button>
              <button
                type="button"
                onClick={onClose}
                className="rounded-sm p-1.5 text-sf-text-muted transition-colors hover:bg-sf-dark-700 hover:text-sf-text-primary"
                title={t('common.close', undefined, 'Close')}
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-sf-dark-700 px-4 py-2.5">
            <div className="relative min-w-[220px] flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sf-text-muted" />
              <input
                type="search"
                value={queryInput}
                onChange={(event) => setQueryInput(event.target.value)}
                placeholder={t('civitai.searchPlaceholder', undefined, 'Search models, LoRAs and workflows')}
                aria-label={t('civitai.searchPlaceholder', undefined, 'Search models, LoRAs and workflows')}
                className={SEARCH_INPUT_CLASS}
              />
            </div>
            <span className="relative inline-flex items-center">
              <input
                type="text"
                list="civitai-base-model-options"
                value={baseModelInput}
                onChange={(event) => setBaseModelInput(event.target.value)}
                placeholder={t('civitai.allBaseModels', undefined, 'Any base model')}
                aria-label={t('civitai.baseModelLabel', undefined, 'Base model')}
                spellCheck={false}
                className={`${SELECT_CLASS} w-[200px] pr-6`}
              />
              {baseModelInput && (
                <button
                  type="button"
                  onClick={() => { setBaseModelInput(''); setBaseModel('') }}
                  title={t('civitai.clearBaseModel', undefined, 'Clear base model')}
                  aria-label={t('civitai.clearBaseModel', undefined, 'Clear base model')}
                  className="absolute right-1 rounded-sm p-0.5 text-sf-text-muted hover:text-sf-text-primary"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
              <datalist id="civitai-base-model-options">
                {enums.baseModels.map((value) => <option key={value} value={value} />)}
              </datalist>
            </span>
            <select
              value={sort}
              onChange={(event) => setSort(event.target.value)}
              aria-label={t('civitai.sortLabel', undefined, 'Sort by')}
              className={SELECT_CLASS}
            >
              {CIVITAI_SORT_VALUES.map((value) => <option key={value} value={value}>{value}</option>)}
            </select>
            <select
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
              aria-label={t('civitai.periodLabel', undefined, 'Period')}
              className={SELECT_CLASS}
            >
              <option value="">{t('civitai.allTime', undefined, 'All time')}</option>
              {CIVITAI_PERIOD_VALUES.filter((value) => value !== 'AllTime').map((value) => (
                <option key={value} value={value}>{t(`civitai.period.${value}`, undefined, value)}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setFavoritesOnly((current) => !current)}
              aria-pressed={favoritesOnly}
              data-testid="civitai-favorites-filter"
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-[11px] transition-colors ${
                favoritesOnly
                  ? 'border-sf-accent bg-sf-accent/15 text-sf-accent'
                  : 'border-sf-dark-600 text-sf-text-secondary hover:border-sf-dark-400 hover:text-sf-text-primary'
              }`}
            >
              <Heart className="h-3 w-3" fill={favoritesOnly ? 'currentColor' : 'none'} />
              {t('civitai.favorites.filter', undefined, 'Favorites')}
            </button>
            {favoritesOnly && hasToken && (
              <select
                value={favoritesSource}
                onChange={(event) => setFavoritesSource(event.target.value)}
                aria-label={t('civitai.favorites.sourceLabel', undefined, 'Favorites from')}
                data-testid="civitai-favorites-source"
                className={SELECT_CLASS}
              >
                <option value="local">{t('civitai.favorites.sourceLocal', undefined, 'Saved on this computer')}</option>
                <option value="account">{t('civitai.favorites.sourceAccount', undefined, 'My CivitAI account')}</option>
              </select>
            )}
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-sf-dark-700 px-4 py-2">
            <button
              type="button"
              onClick={() => { setExtraType(''); setTypeChip('') }}
              className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                typeChip === '' ? 'border-sf-accent bg-sf-accent/15 text-sf-accent' : 'border-sf-dark-600 text-sf-text-secondary hover:border-sf-dark-400'
              }`}
            >
              {t('civitai.allTypes', undefined, 'Everything')}
            </button>
            {CIVITAI_TYPE_CHIPS.map((chip) => (
              <button
                key={chip.id}
                type="button"
                onClick={() => { setExtraType(''); setTypeChip(chip.id) }}
                className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                  typeChip === chip.id ? 'border-sf-accent bg-sf-accent/15 text-sf-accent' : 'border-sf-dark-600 text-sf-text-secondary hover:border-sf-dark-400'
                }`}
              >
                {t(`civitai.type.${chip.id}`, undefined, chip.label)}
              </button>
            ))}
            <select
              value={extraType}
              onChange={(event) => { setTypeChip(''); setExtraType(event.target.value) }}
              aria-label={t('civitai.moreTypes', undefined, 'More types')}
              title={t('civitai.moreTypes', undefined, 'More types')}
              data-testid="civitai-more-types"
              className={`${SELECT_CLASS} ml-1`}
            >
              <option value="">{t('civitai.moreTypes', undefined, 'More types…')}</option>
              {extraTypes.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </div>

          <div className="flex min-h-0 flex-1">
            <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
              {listError ? (
                <div className="mb-3 flex items-start gap-2 rounded-lg border border-amber-400/40 bg-amber-400/10 px-3 py-2 text-[11px] text-amber-100" role="alert">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span className="flex-1">{listError}</span>
                  <button type="button" onClick={() => { void runSearch({}) }} className="shrink-0 underline">
                    {t('civitai.retry', undefined, 'Try again')}
                  </button>
                </div>
              ) : null}

              {favoriteView && favoriteView.hiddenMature > 0 ? (
                <p className="mb-3 text-[11px] text-sf-text-muted" data-testid="civitai-favorites-hidden">
                  {t('civitai.favorites.hiddenMature', { count: favoriteView.hiddenMature }, 'Mature favorites hidden while the NSFW toggle is off: {{count}}')}
                </p>
              ) : null}

              {visibleModels.length === 0 && !listLoading ? (
                <div className="rounded-xl border border-dashed border-sf-dark-600 px-4 py-10 text-center text-xs text-sf-text-muted">
                  {emptyMessage}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
                  {visibleModels.map((model) => (
                    <ModelCard
                      key={model.id}
                      model={model}
                      nsfwEnabled={nsfwEnabled}
                      favorite={favoriteIds.has(model.id)}
                      onToggleFavorite={(target) => { void toggleFavorite(target) }}
                      onOpen={openModel}
                      t={t}
                    />
                  ))}
                </div>
              )}

              <div className="mt-3 flex items-center justify-center gap-2">
                {listLoading && <Loader2 className="h-4 w-4 animate-spin text-sf-text-muted" />}
                {!listLoading && !localFavorites && nextCursor && (
                  <button
                    type="button"
                    onClick={() => { void runSearch({ cursor: nextCursor, append: true }) }}
                    className="rounded-lg border border-sf-dark-600 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
                  >
                    {t('civitai.loadMore', undefined, 'Load more')}
                  </button>
                )}
              </div>
            </div>

            {activeModel && (
              <aside className="flex w-[380px] shrink-0 flex-col overflow-hidden border-l border-sf-dark-700 bg-sf-dark-900/40">
                <div className="flex shrink-0 items-start justify-between gap-2 border-b border-sf-dark-700 px-3 py-2.5">
                  <div className="min-w-0">
                    <h3 className="truncate text-xs font-semibold text-sf-text-primary">{activeModel.name}</h3>
                    <p className="truncate text-[10px] text-sf-text-muted">
                      {activeModel.creator?.username || t('civitai.unknownCreator', undefined, 'Unknown creator')}
                      {' · '}
                      {statLabel(activeModel.stats?.downloadCount)} {t('civitai.downloads', undefined, 'downloads')}
                      {civitaiNsfwLevel(activeModel) !== 'None' ? ` · ${civitaiNsfwLevel(activeModel)}` : ''}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center">
                    <FavoriteButton
                      active={favoriteIds.has(activeModel.id)}
                      onToggle={() => { void toggleFavorite(activeModel) }}
                      t={t}
                    />
                    <button
                      type="button"
                      onClick={() => setDetail({ model: null, loading: false, error: '', versionId: 0 })}
                      className="rounded-sm p-1 text-sf-text-muted transition-colors hover:bg-sf-dark-700 hover:text-sf-text-primary"
                      title={t('civitai.closeDetails', undefined, 'Close details')}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-3 py-3">
                  {detail.loading && <p className="text-[11px] text-sf-text-muted">{t('civitai.loadingDetails', undefined, 'Loading details…')}</p>}
                  {detail.error && <p className="text-[11px] text-amber-200">{detail.error}</p>}

                  {(activeModel.versions || []).length > 1 && (
                    <div>
                      <label className="mb-1 block text-[10px] uppercase tracking-wide text-sf-text-muted" htmlFor="civitai-version">
                        {t('civitai.versionLabel', undefined, 'Version')}
                      </label>
                      <select
                        id="civitai-version"
                        value={detail.versionId}
                        onChange={(event) => setDetail((current) => ({ ...current, versionId: Number(event.target.value) }))}
                        className="w-full rounded-lg border border-sf-dark-600 bg-sf-dark-900 px-2 py-1.5 text-xs text-sf-text-secondary focus:border-sf-accent focus:outline-hidden"
                      >
                        {(activeModel.versions || []).map((version) => (
                          <option key={version.id} value={version.id}>
                            {version.name || `v${version.id}`}{version.baseModel ? ` · ${version.baseModel}` : ''}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  {activeVersion && (activeVersion.files || []).length > 0 ? (
                    <div>
                      <p className="mb-1 text-[10px] uppercase tracking-wide text-sf-text-muted">{t('civitai.filesLabel', undefined, 'Files')}</p>
                      <ul className="space-y-1.5">
                        {(activeVersion.files || []).map((file) => (
                          <FileRow
                            key={file.id}
                            file={file}
                            busy={install.fileId === file.id}
                            installed={installedFiles[file.id]}
                            onInstall={(target) => { void runInstall(target) }}
                            onChooseFolder={(target) => { void chooseFolderAndInstall(target) }}
                            t={t}
                          />
                        ))}
                      </ul>
                    </div>
                  ) : (
                    <p className="text-[11px] text-sf-text-muted">{t('civitai.noFiles', undefined, 'This version has no downloadable file.')}</p>
                  )}

                  {install.fileId !== 0 && progress ? (
                    <div className="rounded-lg border border-sf-dark-700 bg-sf-dark-900 px-2.5 py-2">
                      <p className="truncate text-[10px] text-sf-text-secondary">{progress.message || progress.currentLabel}</p>
                      <div className="mt-1 h-1.5 overflow-hidden rounded-sm bg-sf-dark-700">
                        <div
                          className="h-full rounded-sm bg-sf-accent transition-[width] duration-200"
                          style={{ width: `${Number.isFinite(progressPercent) ? progressPercent : 0}%` }}
                        />
                      </div>
                    </div>
                  ) : null}

                  {install.error ? (
                    <p className="rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-2 text-[11px] text-red-200" role="alert">
                      {install.error}
                    </p>
                  ) : null}
                  {install.done ? (
                    <div className="space-y-1.5">
                      <p className="flex items-start gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-2 text-[11px] text-emerald-200" role="status">
                        <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0 break-all">
                          {install.done === 'skipped'
                            ? t('civitai.installSkipped', undefined, 'That file is already installed.')
                            : t('civitai.installDone', { path: install.targetPath }, 'Saved to {{path}}')}
                        </span>
                      </p>
                      {activeModel && isCivitaiWorkflowType(activeModel.type) && install.targetPath ? (
                        <div className="rounded-lg border border-sf-dark-600 bg-sf-dark-900/60 px-2.5 py-2">
                          <p className="text-[11px] text-sf-text-secondary">
                            {t('civitai.workflowImportHint', undefined, 'A workflow file only runs once Drama Studio has imported it. You can also import it later from My Workflows.')}
                          </p>
                          <button
                            type="button"
                            data-testid="civitai-import-workflow"
                            disabled={workflowImport.busy}
                            onClick={() => { void importInstalledWorkflow() }}
                            className="mt-1.5 inline-flex items-center gap-1.5 rounded-sm bg-sf-accent px-2.5 py-1 text-[11px] font-medium text-sf-accent-on disabled:opacity-50"
                          >
                            {workflowImport.busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <Download className="h-3 w-3" />}
                            {t('civitai.workflowImportAction', undefined, 'Import into Drama Studio')}
                          </button>
                          {workflowImport.error ? <p className="mt-1 text-[11px] text-red-300" role="alert">{workflowImport.error}</p> : null}
                          {workflowImport.message ? <p className="mt-1 text-[11px] text-emerald-300" role="status">{workflowImport.message}</p> : null}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {showExamples && (
                    <div data-testid="civitai-examples">
                      <p className="mb-1 text-[10px] uppercase tracking-wide text-sf-text-muted">{t('civitai.examples.title', undefined, 'Example prompts')}</p>
                      {!examplesForVersion || (!examplesForVersion.loaded && !examplesForVersion.loading) ? (
                        <div className="rounded-lg border border-sf-dark-700 px-2.5 py-2">
                          <p className="text-[10px] text-sf-text-muted">
                            {t('civitai.examples.hint', undefined, 'The example images of this version come with the prompt they were made with, and sometimes the ComfyUI workflow.')}
                          </p>
                          <button
                            type="button"
                            data-testid="civitai-examples-load"
                            onClick={() => { void loadExamples(activeModel, activeVersion) }}
                            className="mt-1.5 inline-flex items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-accent/60 hover:text-sf-text-primary"
                          >
                            <ImageIcon className="h-3 w-3" />
                            {t('civitai.examples.load', undefined, 'Show example prompts')}
                          </button>
                        </div>
                      ) : examplesForVersion.loading ? (
                        <p className="flex items-center gap-1.5 text-[11px] text-sf-text-muted">
                          <Loader2 className="h-3 w-3 animate-spin" />
                          {t('civitai.examples.loading', undefined, 'Loading example prompts…')}
                        </p>
                      ) : examplesForVersion.error ? (
                        <p className="text-[11px] text-amber-200" role="alert">
                          {examplesForVersion.error}{' '}
                          <button type="button" onClick={() => { void loadExamples(activeModel, activeVersion) }} className="underline">
                            {t('civitai.retry', undefined, 'Try again')}
                          </button>
                        </p>
                      ) : examplesForVersion.images.length === 0 ? (
                        <p className="text-[11px] text-sf-text-muted">
                          {nsfwEnabled
                            ? t('civitai.examples.none', undefined, 'None of the example images shares its prompt.')
                            : t('civitai.examples.noneSfw', undefined, 'None of the safe-for-work example images shares its prompt.')}
                        </p>
                      ) : (
                        <ul className="space-y-1.5">
                          {examplesForVersion.images.map((image) => (
                            <ExampleRow
                              key={image.id}
                              image={image}
                              nsfwEnabled={nsfwEnabled}
                              importState={exampleImport}
                              onUsePrompt={reusePromptFromExample}
                              onImportWorkflow={(target) => { void importExampleWorkflow(target) }}
                              t={t}
                            />
                          ))}
                        </ul>
                      )}
                    </div>
                  )}

                  {activeVersion && (activeVersion.trainedWords || []).length > 0 && (
                    <div>
                      <p className="mb-1 text-[10px] uppercase tracking-wide text-sf-text-muted">{t('civitai.triggerWords', undefined, 'Trigger words')}</p>
                      <p className="wrap-break-word text-[10px] text-sf-text-secondary">{activeVersion.trainedWords.join(', ')}</p>
                    </div>
                  )}

                  {description && (
                    <div>
                      <p className="mb-1 text-[10px] uppercase tracking-wide text-sf-text-muted">{t('civitai.description', undefined, 'About')}</p>
                      <p className="max-h-56 overflow-y-auto whitespace-pre-line text-[10px] leading-relaxed text-sf-text-secondary">{description}</p>
                    </div>
                  )}

                  {(activeModel.tags || []).length > 0 && (
                    <p className="flex flex-wrap gap-1">
                      {activeModel.tags.slice(0, 12).map((tag) => (
                        <span key={tag} className="rounded-sm bg-sf-dark-800 px-1.5 py-0.5 text-[9px] text-sf-text-muted">{tag}</span>
                      ))}
                    </p>
                  )}

                  <div className="rounded-lg border border-sf-dark-700 px-2.5 py-2 text-[10px] text-sf-text-muted">
                    <LicenseDetail model={activeModel} t={t} />
                    <a
                      href={`https://civitai.com/models/${activeModel.id}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-1 inline-flex items-center gap-1 text-sf-accent hover:underline"
                    >
                      {t('civitai.openOnCivitai', undefined, 'Open on civitai.com')}
                      <ExternalLink className="h-2.5 w-2.5" />
                    </a>
                  </div>
                </div>
              </aside>
            )}
          </div>

          <footer className="flex shrink-0 items-center justify-between gap-3 border-t border-sf-dark-700 px-4 py-2 text-[10px] text-sf-text-muted">
            <span>{t('civitai.footerNote', undefined, 'Downloads come from civitai.com and are verified with the published SHA-256.')}</span>
            <span>{t('civitai.tokenHint', undefined, 'Gated models need a CivitAI token in Settings › CivitAI.')}</span>
          </footer>
        </div>
      </div>

      <ConfirmDialog
        isOpen={nsfwConfirmOpen}
        tone="accent"
        title={nsfwConfirmText.title}
        message={`${nsfwConfirmText.body} ${t('civitai.nsfwConfirmNote', undefined, 'This is the same switch as Settings › Content. Mature results also depend on your own CivitAI account settings and region.')}`}
        confirmLabel={nsfwConfirmText.action}
        cancelLabel={t('common.cancel', undefined, 'Cancel')}
        onConfirm={() => { setNsfwConfirmOpen(false); applyNsfw(true) }}
        onCancel={() => setNsfwConfirmOpen(false)}
      />
    </>
  )
}
