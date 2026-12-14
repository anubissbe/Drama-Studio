import { useCallback, useEffect, useMemo, useState } from 'react'
import { Cloud, ImagePlus, LayoutGrid, Loader2, Package, Pencil, RefreshCw, Search, Sparkles, Tag, Trash2, X } from 'lucide-react'
import {
  GENERATE_WORKFLOW_CATEGORY_LABELS,
  GENERATE_WORKFLOW_FILTERS,
  GENERATE_WORKFLOW_ROUTES,
} from '../../config/generateWorkflowCatalog'
import { getWorkflowGoalSearchText, getWorkflowGoals, groupWorkflowsByGoal } from '../../config/workflowGoals.mjs'
import { useComfyTemplateCatalog } from '../../hooks/useComfyTemplateCatalog'
import { useCustomWorkflowLibrary } from '../../hooks/useCustomWorkflowLibrary'
import {
  deleteCustomLibraryWorkflow,
  openCustomLibraryWorkflow,
  renameCustomLibraryWorkflow,
  setCustomLibraryWorkflowCategory,
  setCustomLibraryWorkflowThumbnail,
} from '../../services/customWorkflowLibrary'
import WorkflowCard from './WorkflowCard'
import TemplateCard from './TemplateCard'
import { useI18n } from '../../i18n/I18nContext'
import { isPackImportAvailable, requestPackImport } from '../../services/packImport'
import { importComfyUiWorkflow, listComfyUiWorkflows } from '../../services/comfyUiWorkflows'
import { useMatureContent } from '../../hooks/useMatureContent'
import { isCivitaiBrowserAvailable, requestCivitaiBrowser } from '../../services/civitai'
import {
  cancelComfyCloudJob,
  isComfyCloudAvailable,
  isImportedWorkflowCloudReady,
  readComfyCloudSettings,
  runImportedWorkflowInCloud,
} from '../../services/comfyCloud'
import { cloudRunStateFromError, cloudRunStateFromProgress } from '../../utils/comfyCloudRun.mjs'
import { IMPORTED_WORKFLOWS_CHANGED_EVENT, loadImportedWorkflowsFromDisk } from '../../config/importedWorkflowRegistry'
import { comfyFolderItemWorkflowId } from '../../utils/importedWorkflowCloud.mjs'
import { importAsset } from '../../services/fileSystem'
import DirectGeneratePanel from './DirectGeneratePanel'
import ComfyConnectionSettingsButton from './ComfyConnectionSettingsButton'
import useProjectStore from '../../stores/projectStore'
import useAssetsStore from '../../stores/assetsStore'

// Browser tabs are a presentation layer over manifest routes: "featured"
// shows the curated local+cloud manifests (Create mode and the Set up flow
// key off those data-level routes, so the data keeps local/cloud).
const BROWSER_TABS = ['featured', 'custom', 'templates', 'direct']
const ROUTE_LABELS = {
  featured: 'Featured',
  custom: 'My Workflows',
  templates: 'Templates',
  direct: 'Direct',
}

const CUSTOM_WORKFLOW_FILTERS = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'image', label: 'Image' },
  { id: 'video', label: 'Video' },
])

// Featured can be read by technical type (the filter chips' categories) or
// by what the creator wants to make. Goal view shows a workflow under every
// goal it serves; the type chips keep filtering in both views.
const FEATURED_VIEW_OPTIONS = Object.freeze([
  { id: 'type', label: 'By type' },
  { id: 'goal', label: 'By goal' },
])
// Kept for the session so opening a workflow and coming back keeps the view.
let lastFeaturedView = 'type'

// translateGoal(id) gives the goal label in the UI language, so a search in
// Japanese finds goals too; the English labels always match as well.
function matchesWorkflow(workflow, query, filterId, translateGoal = null) {
  if (filterId !== 'all' && workflow.category !== filterId) return false
  if (!query) return true

  const haystack = [
    workflow.title,
    workflow.subtitle,
    workflow.description,
    workflow.provider,
    workflow.category,
    getWorkflowGoalSearchText(workflow),
    ...(translateGoal ? getWorkflowGoals(workflow).map(translateGoal) : []),
    ...(workflow.tags || []),
  ].join(' ').toLowerCase()

  return haystack.includes(query)
}

function matchesTemplate(template, query, filterId, sourceId) {
  if (filterId !== 'all' && template.categoryId !== filterId) return false
  if (sourceId === 'local' && !template.openSource) return false
  if (sourceId === 'cloud' && template.openSource) return false
  if (!query) return true

  const haystack = [
    template.title,
    template.description,
    template.name,
    ...(template.tags || []),
    ...(template.models || []),
  ].join(' ').toLowerCase()

  return haystack.includes(query)
}

const TEMPLATE_SOURCE_OPTIONS = Object.freeze([
  { id: 'all', label: 'All' },
  { id: 'local', label: 'Local' },
  { id: 'cloud', label: 'Cloud' },
])

const TEMPLATE_SORT_OPTIONS = Object.freeze([
  { id: 'popular', label: 'Most used' },
  { id: 'newest', label: 'Newest' },
])

const TEMPLATE_COLLAPSE_LIMIT = 10

function compareTemplates(a, b, sortId) {
  if (sortId === 'newest') {
    // Dates are ISO strings, so plain string compare orders correctly.
    const byDate = String(b.date || '').localeCompare(String(a.date || ''))
    if (byDate !== 0) return byDate
  }
  return (b.usage || 0) - (a.usage || 0)
}

function formatFetchedAt(timestamp) {
  const numeric = Number(timestamp)
  if (!Number.isFinite(numeric) || numeric <= 0) return ''
  try {
    return new Date(numeric).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
  } catch {
    return ''
  }
}

export default function WorkflowBrowser({
  workflows = [],
  selectedWorkflowId = '',
  route = 'featured',
  variant = 'default',
  onRouteChange,
  onSelectWorkflow,
  onSelectTemplate,
  selectedTemplateName = '',
  // { goalId, nonce } from a guided entry point: open goal view at that goal.
  goalRequest = null,
  onGoalRequestHandled,
}) {
  const { t } = useI18n()
  const [query, setQuery] = useState('')
  const [filterId, setFilterId] = useState('all')
  const [templateSort, setTemplateSort] = useState('popular')
  const [templateSource, setTemplateSource] = useState('all')
  const [expandedTemplateCategories, setExpandedTemplateCategories] = useState(() => new Set())
  const isCreateLauncher = variant === 'create-launcher'
  const isTemplatesRoute = !isCreateLauncher && route === GENERATE_WORKFLOW_ROUTES.templates
  const isCustomRoute = !isCreateLauncher && route === GENERATE_WORKFLOW_ROUTES.custom
  const isFeaturedRoute = !isCreateLauncher && route === 'featured'
  // Direct: your own provider keys, no workflow list (DirectGeneratePanel).
  const isDirectRoute = !isCreateLauncher && route === GENERATE_WORKFLOW_ROUTES.direct
  const [featuredSource, setFeaturedSource] = useState('all')
  const [featuredView, setFeaturedViewState] = useState(lastFeaturedView)
  const setFeaturedView = useCallback((view) => {
    lastFeaturedView = view
    setFeaturedViewState(view)
  }, [])
  const [focusedGoalId, setFocusedGoalId] = useState('')
  const isGoalView = isFeaturedRoute && featuredView === 'goal'
  const templateCatalog = useComfyTemplateCatalog(isTemplatesRoute)
  const customLibrary = useCustomWorkflowLibrary(isCustomRoute)
  const [openingLibraryId, setOpeningLibraryId] = useState(null)
  const [libraryHint, setLibraryHint] = useState({ message: '', error: '' })
  // Workflow files that already sit in ComfyUI's own folder (CivitAI installs
  // them there) are not in the library until one is imported.
  const [comfyFolder, setComfyFolder] = useState({ dir: '', available: false, items: [], error: '' })
  const matureContent = useMatureContent()
  // Comfy Cloud is the other place an imported workflow can run. Every folder
  // file that was imported with a saved graph gets the button, also after a
  // restart: the registry reloads imports from disk.
  const cloudLaneAvailable = isComfyCloudAvailable()
  const [cloudState, setCloudState] = useState({ hasKey: false })
  const [cloudRun, setCloudRun] = useState({ busy: false, workflowId: '', phase: '', jobId: '', canceling: false, message: '', error: '', outputs: [] })
  const [, setImportedWorkflowsVersion] = useState(0)
  const [importingComfyWorkflow, setImportingComfyWorkflow] = useState('')
  const [comfyImportMessage, setComfyImportMessage] = useState('')

  const refreshComfyFolder = useCallback(async () => {
    setComfyFolder(await listComfyUiWorkflows())
  }, [])

  useEffect(() => {
    if (!isCustomRoute) return undefined
    let cancelled = false
    void listComfyUiWorkflows().then((listing) => { if (!cancelled) setComfyFolder(listing) })
    return () => { cancelled = true }
  }, [isCustomRoute])

  useEffect(() => {
    if (!cloudLaneAvailable) return undefined
    let cancelled = false
    void readComfyCloudSettings().then((settings) => { if (!cancelled) setCloudState({ hasKey: settings.hasKey === true }) })
    return () => { cancelled = true }
  }, [cloudLaneAvailable])

  useEffect(() => {
    if (!isCustomRoute || typeof window === 'undefined') return undefined
    const handleChanged = () => setImportedWorkflowsVersion((version) => version + 1)
    window.addEventListener(IMPORTED_WORKFLOWS_CHANGED_EVENT, handleChanged)
    void loadImportedWorkflowsFromDisk()
    return () => window.removeEventListener(IMPORTED_WORKFLOWS_CHANGED_EVENT, handleChanged)
  }, [isCustomRoute])

  const cloudTargetForItem = (item) => {
    if (!cloudLaneAvailable) return null
    const workflowId = comfyFolderItemWorkflowId(item)
    return isImportedWorkflowCloudReady(workflowId) ? { workflowId, title: item.title } : null
  }

  const handleImportComfyWorkflow = async (item) => {
    if (importingComfyWorkflow) return
    setImportingComfyWorkflow(item.path)
    setLibraryHint({ message: '', error: '' })
    setComfyImportMessage('')
    try {
      const result = await importComfyUiWorkflow(item, {
        onProgress: (_step, message) => setComfyImportMessage(String(message || '')),
      })
      // An import lands in the Generate catalog (Local), not in the saved
      // library, and it has to say so plainly when the graph cannot run yet.
      const missingNodes = result.analysis?.unknownNodeTypes?.length || 0
      const missingModels = result.analysis?.modelsMissingUrl?.length || 0
      const gaps = [
        missingNodes ? `${missingNodes} node ${missingNodes === 1 ? 'type is' : 'types are'} not installed in this ComfyUI` : '',
        missingModels ? `${missingModels} model ${missingModels === 1 ? 'file is' : 'files are'} missing` : '',
      ].filter(Boolean)
      if (gaps.length) {
        setLibraryHint({ message: '', error: `Imported "${result.title}" into Generate, but it cannot run yet: ${gaps.join(' and ')}. Open it in Generate to install them.` })
      } else {
        setLibraryHint({ message: `Imported "${result.title}". It is now a workflow in Generate › Local.`, error: '' })
      }
      customLibrary.refresh()
      await refreshComfyFolder()
    } catch (error) {
      setLibraryHint({ message: '', error: error?.message || String(error) })
    } finally {
      setImportingComfyWorkflow('')
      setComfyImportMessage('')
    }
  }

  /** Run an imported graph on cloud.comfy.org and keep the outputs. */
  const handleRunInCloud = async (target) => {
    if (!target?.workflowId || cloudRun.busy) return
    setCloudRun({ busy: true, workflowId: target.workflowId, phase: 'submitting', jobId: '', canceling: false, message: '', error: '', outputs: [] })
    try {
      const result = await runImportedWorkflowInCloud(target.workflowId, {
        onProgress: (event) => {
          setCloudRun((current) => cloudRunStateFromProgress(current, event))
        },
      })
      const handle = useProjectStore.getState().currentProjectHandle
      const added = []
      for (const output of result.outputs) {
        const type = output.type === 'video' ? 'video' : output.type === 'audio' ? 'audio' : 'images'
        const assetType = type === 'images' ? 'image' : type
        if (handle) {
          try {
            const info = await importAsset(handle, output.path, type)
            useAssetsStore.getState().addAsset({ ...info, type: assetType, url: info.url })
            added.push(info.name || output.name)
          } catch {
            added.push(`${output.name} (kept at ${output.path})`)
          }
        } else {
          added.push(`${output.name} (${output.path})`)
        }
      }
      setCloudRun({
        busy: false,
        workflowId: target.workflowId,
        phase: 'succeeded',
        jobId: '',
        canceling: false,
        message: result.outputs.length
          ? `Comfy Cloud finished "${target.title}". ${added.length} output${added.length === 1 ? '' : 's'}: ${added.join(', ')}`
          : `Comfy Cloud finished "${target.title}" without a media output.`,
        error: '',
        outputs: result.outputs,
      })
    } catch (error) {
      setCloudRun({ ...cloudRunStateFromError(error), workflowId: target.workflowId, outputs: [] })
    }
  }

  /** Stop the running cloud job; the run then ends as "Comfy Cloud job cancelled." */
  const handleCancelCloudRun = async () => {
    if (!cloudRun.busy || !cloudRun.jobId || cloudRun.canceling) return
    setCloudRun((current) => ({ ...current, canceling: true }))
    try {
      await cancelComfyCloudJob(cloudRun.jobId)
    } catch (error) {
      setCloudRun((current) => ({ ...current, canceling: false, error: error?.message || String(error) }))
    }
  }

  const handleOpenLibraryWorkflow = async (workflow) => {
    if (openingLibraryId) return
    setOpeningLibraryId(workflow.id)
    setLibraryHint({ message: '', error: '' })
    const result = await openCustomLibraryWorkflow(workflow.id)
    setOpeningLibraryId(null)
    setLibraryHint(result.success
      ? { message: `Opened "${workflow.title}" in the ComfyUI tab.`, error: '' }
      : { message: '', error: result.error })
  }

  const handleDeleteLibraryWorkflow = async (event, workflow) => {
    event.stopPropagation()
    if (!window.confirm(`Remove "${workflow.title}" from your library?`)) return
    await deleteCustomLibraryWorkflow(workflow.id)
  }

  const [renamingLibraryId, setRenamingLibraryId] = useState(null)
  const [renameValue, setRenameValue] = useState('')
  const startRenameLibraryWorkflow = (event, workflow) => {
    event.stopPropagation()
    setRenamingLibraryId(workflow.id)
    setRenameValue(workflow.title)
  }
  const confirmRenameLibraryWorkflow = async () => {
    if (!renamingLibraryId) return
    setRenamingLibraryId(null)
    const result = await renameCustomLibraryWorkflow(renamingLibraryId, renameValue)
    if (!result.success) setLibraryHint({ message: '', error: result.error })
  }

  const [categorizingLibraryId, setCategorizingLibraryId] = useState(null)
  const [categoryValue, setCategoryValue] = useState('')
  const libraryCategories = useMemo(() => (
    Array.from(new Set(customLibrary.workflows.map((workflow) => workflow.category).filter(Boolean))).sort()
  ), [customLibrary.workflows])
  const startCategorizeLibraryWorkflow = (event, workflow) => {
    event.stopPropagation()
    setCategorizingLibraryId(workflow.id)
    setCategoryValue(workflow.category || '')
  }
  const confirmCategorizeLibraryWorkflow = async () => {
    if (!categorizingLibraryId) return
    const id = categorizingLibraryId
    setCategorizingLibraryId(null)
    const result = await setCustomLibraryWorkflowCategory(id, categoryValue)
    if (!result.success) setLibraryHint({ message: '', error: result.error })
  }

  const handlePickLibraryThumbnail = async (event, workflow) => {
    event.stopPropagation()
    const api = window.electronAPI
    if (!api?.selectFile || !api?.readFileAsBuffer) return
    const picked = await api.selectFile({
      title: 'Choose a thumbnail image',
      filters: [{ name: 'Images', extensions: ['jpg', 'jpeg', 'png', 'webp', 'gif'] }],
    })
    if (!picked) return
    try {
      const read = await api.readFileAsBuffer(picked)
      if (!read?.success || !read.data) throw new Error(read?.error || 'Could not read the image.')
      const bitmap = await createImageBitmap(new Blob([read.data]))
      // Downscale so the data URL stays small enough to live in the entry JSON.
      const scale = Math.min(1, 512 / bitmap.width)
      const canvas = document.createElement('canvas')
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const result = await setCustomLibraryWorkflowThumbnail(workflow.id, canvas.toDataURL('image/jpeg', 0.82))
      if (!result.success) setLibraryHint({ message: '', error: result.error })
    } catch (error) {
      setLibraryHint({ message: '', error: error instanceof Error ? error.message : 'Could not set the thumbnail.' })
    }
  }

  const routeFilters = useMemo(() => {
    if (isTemplatesRoute) {
      return [
        { id: 'all', label: 'All' },
        ...templateCatalog.categories.map((category) => ({ id: category.id, label: category.label })),
      ]
    }
    // Custom route: chips are the user's own library categories.
    return route === GENERATE_WORKFLOW_ROUTES.custom
      ? [
        { id: 'all', label: 'All' },
        ...libraryCategories.map((category) => ({ id: `cat:${category}`, label: category })),
      ]
      : GENERATE_WORKFLOW_FILTERS
  }, [isTemplatesRoute, route, templateCatalog.categories, libraryCategories])

  useEffect(() => {
    if (routeFilters.some((filter) => filter.id === filterId)) return
    setFilterId('all')
  }, [filterId, routeFilters])

  useEffect(() => {
    if (!goalRequest?.goalId) return
    setFeaturedView('goal')
    setFocusedGoalId(goalRequest.goalId)
    setFilterId('all')
    setFeaturedSource('all')
    setQuery('')
    onGoalRequestHandled?.()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one request per nonce
  }, [goalRequest?.nonce])

  const normalizedQuery = isCreateLauncher ? '' : query.trim().toLowerCase()
  const activeFilterId = isCreateLauncher || !routeFilters.some((filter) => filter.id === filterId)
    ? 'all'
    : filterId

  const translateGoal = useCallback((goalId) => t(`generate.browser.goals.${goalId}`, {}, ''), [t])

  const filteredWorkflows = useMemo(() => (
    isTemplatesRoute
      ? []
      : workflows.filter((workflow) => (
        (!isFeaturedRoute || featuredSource === 'all' || workflow.route === featuredSource)
        && matchesWorkflow(workflow, normalizedQuery, activeFilterId, translateGoal)
      ))
  ), [activeFilterId, isTemplatesRoute, isFeaturedRoute, featuredSource, normalizedQuery, workflows, translateGoal])

  const groupedWorkflows = useMemo(() => {
    if (isGoalView) {
      return groupWorkflowsByGoal(filteredWorkflows)
        .filter((group) => !focusedGoalId || group.goal.id === focusedGoalId)
        .map((group) => [group.goal.id, group.workflows, translateGoal(group.goal.id) || group.goal.label])
    }
    const groups = new Map()
    filteredWorkflows.forEach((workflow) => {
      // My Workflows keeps imports together under their own heading.
      const key = isCustomRoute && workflow.imported ? 'imported' : (workflow.category || 'utility')
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(workflow)
    })
    return Array.from(groups.entries()).map(([key, items]) => [
      key,
      items,
      key === 'imported' && isCustomRoute
        ? t('generate.browser.importedGroup', undefined, 'Imported workflows')
        : GENERATE_WORKFLOW_CATEGORY_LABELS[key] || key,
    ])
  }, [filteredWorkflows, focusedGoalId, isCustomRoute, isGoalView, t, translateGoal])
  const importedOnCustomCount = isCustomRoute ? filteredWorkflows.filter((workflow) => workflow.imported).length : 0

  // With one goal in focus the count is that goal's workflows, not the tab's.
  const shownWorkflowCount = isGoalView && focusedGoalId
    ? new Set(groupedWorkflows.flatMap(([, items]) => items)).size
    : filteredWorkflows.length

  const filteredTemplates = useMemo(() => (
    isTemplatesRoute
      ? templateCatalog.templates.filter((template) => (
        matchesTemplate(template, normalizedQuery, activeFilterId, templateSource)
      ))
      : []
  ), [activeFilterId, isTemplatesRoute, normalizedQuery, templateCatalog.templates, templateSource])

  const groupedTemplates = useMemo(() => {
    const groups = new Map()
    filteredTemplates.forEach((template) => {
      if (!groups.has(template.categoryLabel)) groups.set(template.categoryLabel, [])
      groups.get(template.categoryLabel).push(template)
    })
    for (const items of groups.values()) {
      items.sort((a, b) => compareTemplates(a, b, templateSort))
    }
    return Array.from(groups.entries())
  }, [filteredTemplates, templateSort])

  const toggleTemplateCategoryExpanded = (categoryLabel) => {
    setExpandedTemplateCategories((prev) => {
      const next = new Set(prev)
      if (next.has(categoryLabel)) next.delete(categoryLabel)
      else next.add(categoryLabel)
      return next
    })
  }

  const templatesLoading = isTemplatesRoute
    && (templateCatalog.status === 'loading' || templateCatalog.status === 'idle')
  const fetchedAtLabel = formatFetchedAt(templateCatalog.fetchedAt)

  const tabHeader = isCreateLauncher ? null : (
    <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
      <div className="flex items-center gap-1 rounded-lg border border-sf-dark-700 bg-sf-dark-800 p-1">
        {BROWSER_TABS.map((routeId) => (
          <button
            key={routeId}
            type="button"
            onClick={() => onRouteChange?.(routeId)}
            className={`rounded-md px-3.5 py-2 text-sm font-semibold transition-colors ${
              route === routeId
                ? 'bg-sf-accent text-white'
                : 'text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary'
            }`}
          >
            {t(`generate.browser.tabs.${routeId}`)}
          </button>
        ))}
      </div>
      {!isDirectRoute && <div className="relative min-w-0 flex-1 md:max-w-md">
        <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-sf-text-muted" />
        <input
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={isTemplatesRoute
            ? t('generate.browser.searchTemplates')
            : t('generate.browser.searchWorkflows')}
          className="w-full rounded-lg border border-sf-dark-700 bg-sf-dark-800 py-2 pl-9 pr-3 text-xs text-sf-text-primary outline-hidden transition-colors placeholder:text-sf-text-muted focus:border-sf-accent"
        />
      </div>}
    </div>
  )

  if (isDirectRoute) {
    return (
      <div className="rounded-2xl border border-sf-dark-700 bg-sf-dark-900/80 p-3 shadow-lg shadow-black/10">
        {tabHeader}
        <div className="mt-4 max-w-2xl">
          <DirectGeneratePanel />
        </div>
      </div>
    )
  }

  return (
    <div className="rounded-2xl border border-sf-dark-700 bg-sf-dark-900/80 p-3 shadow-lg shadow-black/10">
      {tabHeader}

      {isFeaturedRoute && (
        <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="workflow-browser-view">
          <div className="flex items-center gap-1 rounded-lg border border-sf-dark-700 bg-sf-dark-800 p-0.5">
            {FEATURED_VIEW_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                data-testid={`workflow-browser-view-${option.id}`}
                aria-pressed={featuredView === option.id}
                onClick={() => {
                  setFeaturedView(option.id)
                  setFocusedGoalId('')
                }}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  featuredView === option.id
                    ? 'bg-sf-dark-600 text-sf-text-primary'
                    : 'text-sf-text-muted hover:text-sf-text-primary'
                }`}
              >
                {t(`generate.browser.view.${option.id}`, {}, option.label)}
              </button>
            ))}
          </div>
          {isGoalView && focusedGoalId && (
            <button
              type="button"
              data-testid="workflow-browser-all-goals"
              onClick={() => setFocusedGoalId('')}
              className="rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
            >
              {t('generate.browser.showAllGoals', {}, 'Show all goals')}
            </button>
          )}
        </div>
      )}

      {!isCreateLauncher && (routeFilters.length > 1 || isFeaturedRoute) && (
        <div className="mt-3 flex flex-wrap items-center gap-1.5">
          {routeFilters.length > 1 && routeFilters.map((filter) => (
            <button
              key={filter.id}
              type="button"
              onClick={() => setFilterId(filter.id)}
              className={`rounded-full border px-2.5 py-1 text-[11px] transition-colors ${
                filterId === filter.id
                  ? 'border-sf-accent/60 bg-sf-accent/15 text-sf-accent'
                  : 'border-sf-dark-700 bg-sf-dark-800 text-sf-text-muted hover:border-sf-dark-500 hover:text-sf-text-primary'
              }`}
            >
              {t(`generate.browser.filters.${filter.id}`, {}, filter.label)}
            </button>
          ))}
          {isFeaturedRoute && (
            <div className="ml-auto flex items-center gap-1 rounded-lg border border-sf-dark-700 bg-sf-dark-800 p-0.5">
              {TEMPLATE_SOURCE_OPTIONS.map((option) => (
                <button
                  key={option.id}
                  type="button"
                  onClick={() => setFeaturedSource(option.id)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                    featuredSource === option.id
                      ? 'bg-sf-dark-600 text-sf-text-primary'
                      : 'text-sf-text-muted hover:text-sf-text-primary'
                  }`}
                >
                  {t(`generate.browser.sources.${option.id}`)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {isTemplatesRoute && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-sf-dark-700 bg-sf-dark-800 p-0.5">
            {TEMPLATE_SOURCE_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setTemplateSource(option.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  templateSource === option.id
                    ? 'bg-sf-dark-600 text-sf-text-primary'
                    : 'text-sf-text-muted hover:text-sf-text-primary'
                }`}
              >
                {t(`generate.browser.sources.${option.id}`)}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-sf-dark-700 bg-sf-dark-800 p-0.5">
            {TEMPLATE_SORT_OPTIONS.map((option) => (
              <button
                key={option.id}
                type="button"
                onClick={() => setTemplateSort(option.id)}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  templateSort === option.id
                    ? 'bg-sf-dark-600 text-sf-text-primary'
                    : 'text-sf-text-muted hover:text-sf-text-primary'
                }`}
              >
                {t(`generate.browser.sort.${option.id}`)}
              </button>
            ))}
          </div>
        </div>
      )}

      <div className={`${isCreateLauncher ? 'mt-0' : 'mt-3'} flex items-center justify-between gap-2 text-[11px] text-sf-text-muted`}>
        <span>
          {isCreateLauncher
            ? 'Choose a creator workflow'
            : isTemplatesRoute
              ? (templatesLoading
                ? 'Loading the ComfyUI template catalog...'
                : `Showing ${filteredTemplates.length} of ${templateCatalog.templates.length} ComfyUI templates`)
              : isCustomRoute
              ? `Showing ${customLibrary.workflows.length} saved workflow${customLibrary.workflows.length === 1 ? '' : 's'}${importedOnCustomCount ? ` and ${importedOnCustomCount} imported` : ''}`
              : t('generate.browser.showingWorkflows', { count: shownWorkflowCount, tab: t(`generate.browser.tabs.${route}`) })}
        </span>
        {!isCreateLauncher && !isTemplatesRoute && isCivitaiBrowserAvailable() && (
          <button
            type="button"
            data-testid="workflow-browser-civitai"
            onClick={() => requestCivitaiBrowser()}
            title={t('civitai.browserButtonTitle', undefined, 'Browse CivitAI models, LoRAs and workflows')}
            className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-sf-dark-600 px-1.5 py-0.5 text-[10px] text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
          >
            <Sparkles className="h-2.5 w-2.5" />
            {t('civitai.browserButton', undefined, 'Browse CivitAI')}
          </button>
        )}
        {isTemplatesRoute && !templatesLoading && (
          <span className="inline-flex shrink-0 items-center gap-2">
            {fetchedAtLabel && (
              <span>
                Updated {fetchedAtLabel}{templateCatalog.fromCache ? ' (cached)' : ''}
              </span>
            )}
            <button
              type="button"
              onClick={() => { void templateCatalog.refresh() }}
              className="inline-flex items-center gap-1 rounded-sm border border-sf-dark-600 px-1.5 py-0.5 text-[10px] text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
            >
              <RefreshCw className="h-2.5 w-2.5" />
              Refresh
            </button>
          </span>
        )}
        {!isCreateLauncher && !isTemplatesRoute && filterId !== 'all' && (
          <span>{GENERATE_WORKFLOW_CATEGORY_LABELS[filterId]}</span>
        )}
      </div>

      {isTemplatesRoute && templateCatalog.staleError && (
        <div className="mt-2 rounded-lg border border-yellow-400/25 bg-yellow-400/10 px-3 py-2 text-[11px] text-yellow-200">
          Couldn't reach GitHub for a fresh catalog ({templateCatalog.staleError}) — showing the last cached copy.
        </div>
      )}

      {!isCreateLauncher && !isTemplatesRoute && (
        <p className="mt-2 text-[10.5px] text-sf-text-muted" data-testid="generate-mature-hint">
          {matureContent.enabled
            ? t('generate.browser.matureOn', undefined, 'Mature content is on: workflows you run with your own checkpoints and LoRAs are badged 18+, and CivitAI shows mature models.')
            : t('generate.browser.matureOff', undefined, 'Mature content is off. Turn it on in Settings › Content to install mature CivitAI models and badge local 18+ workflows.')}
        </p>
      )}

      <div className="mt-3 space-y-5">
        {isCustomRoute && (
          <section className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-sf-text-muted">
                My ComfyUI Workflows
                <span className="ml-1.5 normal-case tracking-normal text-sf-text-muted/70">({customLibrary.workflows.length})</span>
              </h3>
              {isPackImportAvailable() && (
                <button
                  type="button"
                  data-testid="workflow-browser-import-pack"
                  onClick={() => requestPackImport()}
                  title={t('packImport.browserButtonTitle')}
                  className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
                >
                  <Package className="h-3 w-3" />
                  {t('packImport.browserButton')}
                </button>
              )}
            </div>
            <datalist id="drama-studio-library-categories">
              {libraryCategories.map((category) => (
                <option key={category} value={category} />
              ))}
            </datalist>
            {(libraryHint.message || libraryHint.error) && (
              <div className={`text-[11px] ${libraryHint.error ? 'text-sf-error' : 'text-emerald-300/90'}`}>
                {libraryHint.error || libraryHint.message}
              </div>
            )}
            {comfyFolder.items.length > 0 && (
              <div className="rounded-xl border border-sf-dark-600 bg-sf-dark-800/60 px-3 py-2" data-testid="comfy-folder-list">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-semibold text-sf-text-secondary">
                    {t('generate.browser.comfyFolderTitle', undefined, 'In your ComfyUI folder')}
                    <span className="ml-1.5 font-normal text-sf-text-muted">({comfyFolder.items.length})</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => { void refreshComfyFolder() }}
                    title={t('generate.browser.comfyFolderRescan', undefined, 'Rescan the folder')}
                    className="inline-flex shrink-0 items-center gap-1 rounded-sm border border-sf-dark-600 px-2 py-1 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
                  >
                    <RefreshCw className="h-3 w-3" />
                    {t('generate.browser.comfyFolderRescan', undefined, 'Rescan the folder')}
                  </button>
                </div>
                <p className="mt-0.5 text-[10px] text-sf-text-muted">
                  {t('generate.browser.comfyFolderHint', undefined, 'CivitAI and ComfyUI save workflows here. Import one to run it from My Workflows.')}
                </p>
                <ul className="mt-1.5 space-y-1">
                  {comfyFolder.items.slice(0, 8).map((item) => {
                    const cloudTarget = cloudTargetForItem(item)
                    const runningThis = cloudRun.busy && cloudRun.workflowId === cloudTarget?.workflowId
                    return (
                      <li key={item.path} className="flex items-center justify-between gap-2">
                        <span className="min-w-0 truncate text-[11px] text-sf-text-secondary" title={item.name}>{item.title}</span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {cloudTarget && cloudState.hasKey && (
                            <button
                              type="button"
                              data-testid={`comfy-cloud-run-${item.name}`}
                              onClick={() => { void handleRunInCloud(cloudTarget) }}
                              disabled={cloudRun.busy}
                              title={t('generate.browser.cloudRunTitle', undefined, 'Run the imported workflow on comfy.org')}
                              className="inline-flex items-center gap-1 rounded-sm border border-sf-dark-500 px-2 py-1 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-accent hover:text-sf-text-primary disabled:opacity-50"
                            >
                              {runningThis ? <Loader2 className="h-3 w-3 animate-spin" /> : <Cloud className="h-3 w-3" />}
                              {t('generate.browser.cloudRun', undefined, 'Run in Comfy Cloud')}
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`comfy-folder-import-${item.name}`}
                            onClick={() => { void handleImportComfyWorkflow(item) }}
                            disabled={Boolean(importingComfyWorkflow)}
                            className="inline-flex shrink-0 items-center gap-1 rounded-sm bg-sf-accent px-2 py-1 text-[11px] font-medium text-sf-accent-on disabled:opacity-50"
                          >
                            {importingComfyWorkflow === item.path ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
                            {cloudTarget
                              ? t('generate.browser.comfyFolderReimport', undefined, 'Import again')
                              : t('generate.browser.comfyFolderImport', undefined, 'Import')}
                          </button>
                        </span>
                      </li>
                    )
                  })}
                </ul>
                {comfyImportMessage && <p className="mt-1 text-[10px] text-sf-text-muted">{comfyImportMessage}</p>}
                {!cloudState.hasKey && comfyFolder.items.slice(0, 8).some((item) => cloudTargetForItem(item)) && (
                  <p className="mt-1.5 text-[10px] text-sf-text-muted" data-testid="comfy-cloud-hint">
                    {t('generate.browser.cloudNoKey', undefined, 'To run this in Comfy Cloud instead, add a Comfy Cloud API key in Settings › ComfyUI Connection.')}
                  </p>
                )}
                {!cloudState.hasKey && comfyFolder.items.slice(0, 8).some((item) => cloudTargetForItem(item)) && (
                  <ComfyConnectionSettingsButton code="CLOUD_NO_KEY" className="mt-1" />
                )}
                {cloudRun.busy && (cloudRun.phase || cloudRun.jobId) && (
                  <div className="mt-1 flex flex-wrap items-center gap-2">
                    {cloudRun.phase && (
                      <span className="text-[10px] text-sf-text-muted" role="status">{cloudRun.phase}</span>
                    )}
                    {cloudRun.jobId && (
                      <button
                        type="button"
                        data-testid="comfy-cloud-cancel"
                        onClick={() => { void handleCancelCloudRun() }}
                        disabled={cloudRun.canceling}
                        className="inline-flex items-center gap-1 rounded border border-sf-dark-500 px-2 py-1 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-error/60 hover:text-sf-text-primary disabled:opacity-50"
                      >
                        <X className="h-3 w-3" />
                        {cloudRun.canceling
                          ? t('generate.browser.cloudCanceling', undefined, 'Cancelling…')
                          : t('generate.browser.cloudCancel', undefined, 'Cancel cloud job')}
                      </button>
                    )}
                  </div>
                )}
                {cloudRun.error && <p className="mt-1 text-[10px] text-sf-error" role="alert">{cloudRun.error}</p>}
                {cloudRun.error && <ComfyConnectionSettingsButton message={cloudRun.error} className="mt-1" />}
                {cloudRun.message && <p className="mt-1 text-[10px] text-emerald-300/90" role="status">{cloudRun.message}</p>}
              </div>
            )}
            {customLibrary.workflows.length === 0 ? (
              <div className="rounded-xl border border-dashed border-sf-dark-600 bg-sf-dark-800/60 px-4 py-6 text-center text-xs text-sf-text-muted">
                Open any workflow in the ComfyUI tab and hit "Save to Drama Studio" — it will show up here
                as a one-click launcher.
                <span className="mt-1 block">{t('packImport.browserEmptyHint')}</span>
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                {customLibrary.workflows
                  .filter((workflow) => (
                    (!activeFilterId.startsWith('cat:') || workflow.category === activeFilterId.slice(4))
                    && (!normalizedQuery
                      || workflow.title.toLowerCase().includes(normalizedQuery)
                      || workflow.category.toLowerCase().includes(normalizedQuery))
                  ))
                  .map((workflow) => (
                    <div
                      key={workflow.id}
                      role="button"
                      tabIndex={0}
                      onClick={() => { void handleOpenLibraryWorkflow(workflow) }}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') {
                          event.preventDefault()
                          void handleOpenLibraryWorkflow(workflow)
                        }
                      }}
                      className="group cursor-pointer overflow-hidden rounded-xl border border-sf-dark-700 bg-sf-dark-900 transition-all hover:-translate-y-0.5 hover:border-sf-dark-400 hover:shadow-lg hover:shadow-black/20"
                    >
                      {workflow.thumbnail && (
                        <div className="aspect-video overflow-hidden bg-sf-dark-800">
                          <img
                            src={workflow.thumbnail}
                            alt=""
                            className="h-full w-full object-cover transition-transform duration-500 group-hover:scale-105"
                          />
                        </div>
                      )}
                      <div className="flex items-start gap-2.5 p-3">
                        {!workflow.thumbnail && (
                          <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sky-400/10 text-sky-300">
                            {openingLibraryId === workflow.id
                              ? <Loader2 className="h-4 w-4 animate-spin" />
                              : <LayoutGrid className="h-4 w-4" />}
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          {renamingLibraryId === workflow.id ? (
                            <input
                              type="text"
                              value={renameValue}
                              autoFocus
                              onClick={(event) => event.stopPropagation()}
                              onChange={(event) => setRenameValue(event.target.value)}
                              onKeyDown={(event) => {
                                event.stopPropagation()
                                if (event.key === 'Enter') void confirmRenameLibraryWorkflow()
                                if (event.key === 'Escape') setRenamingLibraryId(null)
                              }}
                              onBlur={() => { void confirmRenameLibraryWorkflow() }}
                              className="w-full rounded-sm border border-sf-accent/60 bg-sf-dark-800 px-1.5 py-0.5 text-[13px] font-semibold text-sf-text-primary outline-hidden"
                            />
                          ) : (
                            <div className="line-clamp-2 text-[13px] font-semibold leading-snug text-sf-text-primary">
                              {workflow.thumbnail && openingLibraryId === workflow.id && (
                                <Loader2 className="mr-1 inline h-3.5 w-3.5 animate-spin text-sky-300" />
                              )}
                              {workflow.title}
                            </div>
                          )}
                          <div className="mt-0.5 text-[10px] text-sf-text-muted">
                            Saved {workflow.updatedAt ? new Date(workflow.updatedAt).toLocaleDateString() : ''}
                            {workflow.nodeCount > 0 ? ` · ${workflow.nodeCount} nodes` : ''}
                            {workflow.category ? (
                              <span className="ml-1.5 rounded-full border border-sf-dark-600 bg-sf-dark-800 px-1.5 py-0.5 text-[9px] text-sf-text-secondary">
                                {workflow.category}
                              </span>
                            ) : null}
                          </div>
                          {categorizingLibraryId === workflow.id ? (
                            <input
                              type="text"
                              value={categoryValue}
                              autoFocus
                              list="drama-studio-library-categories"
                              placeholder="Category (e.g. text-to-video)"
                              onClick={(event) => event.stopPropagation()}
                              onChange={(event) => setCategoryValue(event.target.value)}
                              onKeyDown={(event) => {
                                event.stopPropagation()
                                if (event.key === 'Enter') void confirmCategorizeLibraryWorkflow()
                                if (event.key === 'Escape') setCategorizingLibraryId(null)
                              }}
                              onBlur={() => { void confirmCategorizeLibraryWorkflow() }}
                              className="mt-1.5 w-full rounded-sm border border-sf-accent/60 bg-sf-dark-800 px-1.5 py-0.5 text-[10px] text-sf-text-primary outline-hidden placeholder:text-sf-text-muted"
                            />
                          ) : (
                            <div className="mt-1.5 text-[10px] text-sf-text-muted/80">
                              Click to open in the ComfyUI tab
                            </div>
                          )}
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100">
                          <button
                            type="button"
                            onClick={(event) => startRenameLibraryWorkflow(event, workflow)}
                            className="rounded-sm p-1 text-sf-text-muted transition-colors hover:bg-sf-dark-700 hover:text-sf-text-primary"
                            title="Rename"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(event) => startCategorizeLibraryWorkflow(event, workflow)}
                            className="rounded-sm p-1 text-sf-text-muted transition-colors hover:bg-sf-dark-700 hover:text-sf-text-primary"
                            title="Set category"
                          >
                            <Tag className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(event) => { void handlePickLibraryThumbnail(event, workflow) }}
                            className="rounded-sm p-1 text-sf-text-muted transition-colors hover:bg-sf-dark-700 hover:text-sf-text-primary"
                            title="Set thumbnail image"
                          >
                            <ImagePlus className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={(event) => { void handleDeleteLibraryWorkflow(event, workflow) }}
                            className="rounded-sm p-1 text-sf-text-muted transition-colors hover:bg-sf-dark-700 hover:text-sf-error"
                            title="Remove from library"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </section>
        )}
        {isTemplatesRoute ? (
          templatesLoading ? (
            <div className="flex items-center justify-center gap-2 rounded-xl border border-sf-dark-600 bg-sf-dark-800/60 px-4 py-10 text-xs text-sf-text-muted">
              <Loader2 className="h-4 w-4 animate-spin text-sf-accent" />
              Fetching the live template catalog from ComfyUI...
            </div>
          ) : templateCatalog.status === 'error' ? (
            <div className="rounded-xl border border-dashed border-sf-dark-600 bg-sf-dark-800/60 px-4 py-8 text-center text-xs text-sf-text-muted">
              <div>Could not load the ComfyUI template catalog.</div>
              <div className="mt-1 text-[11px] text-sf-error">{templateCatalog.error}</div>
              <button
                type="button"
                onClick={() => { void templateCatalog.refresh() }}
                className="mt-3 inline-flex items-center gap-1.5 rounded-lg border border-sf-dark-500 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
              >
                <RefreshCw className="h-3 w-3" />
                Try again
              </button>
            </div>
          ) : groupedTemplates.length === 0 ? (
            <div className="rounded-xl border border-dashed border-sf-dark-600 bg-sf-dark-800/60 px-4 py-8 text-center text-xs text-sf-text-muted">
              No templates match that search yet.
            </div>
          ) : groupedTemplates.map(([categoryLabel, items]) => {
            // Searching means the user is hunting — show every match. Otherwise
            // keep each category to its head and expand on demand.
            const isExpanded = Boolean(normalizedQuery) || expandedTemplateCategories.has(categoryLabel)
            const visibleItems = isExpanded ? items : items.slice(0, TEMPLATE_COLLAPSE_LIMIT)
            const hiddenCount = items.length - visibleItems.length
            return (
              <section key={categoryLabel} className="space-y-2">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-sf-text-muted">
                  {categoryLabel}
                  <span className="ml-1.5 normal-case tracking-normal text-sf-text-muted/70">({items.length})</span>
                </h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                  {visibleItems.map((template) => (
                    <TemplateCard
                      key={template.name}
                      template={template}
                      selected={selectedTemplateName === template.name}
                      onSelect={onSelectTemplate}
                    />
                  ))}
                </div>
                {(hiddenCount > 0 || (isExpanded && !normalizedQuery && items.length > TEMPLATE_COLLAPSE_LIMIT)) && (
                  <button
                    type="button"
                    onClick={() => toggleTemplateCategoryExpanded(categoryLabel)}
                    className="w-full rounded-lg border border-dashed border-sf-dark-600 bg-sf-dark-800/40 px-3 py-2 text-[11px] text-sf-text-secondary transition-colors hover:border-sf-dark-400 hover:text-sf-text-primary"
                  >
                    {hiddenCount > 0
                      ? `Show all ${items.length} ${categoryLabel.toLowerCase()} templates`
                      : 'Show fewer'}
                  </button>
                )}
              </section>
            )
          })
        ) : groupedWorkflows.length === 0 ? (
          // The custom route's content is the library section above — no
          // curated manifests there is the normal state, not a failed search.
          isCustomRoute ? null : (
            <div className="rounded-xl border border-dashed border-sf-dark-600 bg-sf-dark-800/60 px-4 py-8 text-center text-xs text-sf-text-muted">
              No workflows match that search yet.
            </div>
          )
        ) : groupedWorkflows.map(([groupId, items, groupLabel]) => (
          <section key={groupId} className="space-y-2" data-testid={isGoalView ? `workflow-goal-${groupId}` : undefined}>
            <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-sf-text-muted">
              {groupLabel}
              {isGoalView && (
                <span className="ml-1.5 normal-case tracking-normal text-sf-text-muted/70">({items.length})</span>
              )}
            </h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
              {items.map((workflow) => (
                <WorkflowCard
                  key={workflow.id}
                  workflow={workflow}
                  selected={selectedWorkflowId === workflow.id || selectedWorkflowId === workflow.workflowId}
                  onSelect={onSelectWorkflow}
                  showRouteBadge={!isCreateLauncher}
                  showMature={matureContent.enabled === true}
                />
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
