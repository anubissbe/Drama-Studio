import { useState, useEffect, useCallback } from 'react'
import { X, Loader2, Pencil, Trash2, Check, FileText, LayoutTemplate } from 'lucide-react'
import useProjectStore, { RESOLUTION_PRESETS, FPS_PRESETS } from '../stores/projectStore'
import { isElectron } from '../services/fileSystem'
import { listProjectTemplates, renameProjectTemplate, deleteProjectTemplate } from '../services/projectTemplates'
import { MAX_TEMPLATE_NAME_LENGTH } from '../utils/projectTemplates.mjs'
import { useI18n } from '../i18n/I18nContext'
import Hint from './ui/Hint'
import { resolutionHintKey, fpsHintKey } from '../config/beginnerHints'

function NewProjectDialog({ isOpen, onClose }) {
  const { t } = useI18n()
  const { createProject, createProjectFromTemplate, defaultResolution, defaultFps } = useProjectStore()
  const [projectName, setProjectName] = useState('')
  const [selectedResolution, setSelectedResolution] = useState(() => {
    const preset = RESOLUTION_PRESETS.find(p => p.name === (defaultResolution || 'HD 1080p'))
    return preset || RESOLUTION_PRESETS[0]
  })
  const [customWidth, setCustomWidth] = useState(1920)
  const [customHeight, setCustomHeight] = useState(1080)
  const [isCustomResolution, setIsCustomResolution] = useState(false)
  const [selectedFps, setSelectedFps] = useState(() => {
    const preset = FPS_PRESETS.find(f => f.value === (defaultFps ?? 24))
    return preset || FPS_PRESETS[2]
  })
  const [isCreating, setIsCreating] = useState(false)
  const [error, setError] = useState(null)
  // "Start from": null is Blank, otherwise a saved template id.
  const [templates, setTemplates] = useState([])
  const [selectedTemplateId, setSelectedTemplateId] = useState(null)
  const [renaming, setRenaming] = useState(null) // { id, name }
  const [confirmDeleteId, setConfirmDeleteId] = useState(null)
  const templatesAvailable = isElectron()

  const refreshTemplates = useCallback(async () => {
    if (!templatesAvailable) return
    try {
      const list = await listProjectTemplates()
      setTemplates(list)
      setSelectedTemplateId((current) => (current && list.some((item) => item.id === current) ? current : null))
    } catch (err) {
      console.warn('Could not list project templates:', err)
      setTemplates([])
    }
  }, [templatesAvailable])

  useEffect(() => {
    if (isOpen) refreshTemplates()
  }, [isOpen, refreshTemplates])

  // Sync with store defaults when dialog opens
  useEffect(() => {
    if (isOpen) {
      const resPreset = RESOLUTION_PRESETS.find(p => p.name === (defaultResolution || 'HD 1080p')) || RESOLUTION_PRESETS[0]
      const fpsPreset = FPS_PRESETS.find(f => f.value === (defaultFps ?? 24)) || FPS_PRESETS[2]
      setSelectedResolution(resPreset)
      setSelectedFps(fpsPreset)
    }
  }, [isOpen, defaultResolution, defaultFps])
  
  if (!isOpen) return null
  
  // Validate project name
  const isValidName = projectName.trim().length > 0 && 
    !/[<>:"/\\|?*]/.test(projectName) // No invalid filename characters
  
  // Get final resolution values
  const finalWidth = isCustomResolution ? customWidth : selectedResolution.width
  const finalHeight = isCustomResolution ? customHeight : selectedResolution.height
  
  // Calculate aspect ratio for custom resolution
  const gcd = (a, b) => b === 0 ? a : gcd(b, a % b)
  const getAspectRatio = (w, h) => {
    const divisor = gcd(w, h)
    return `${w / divisor}:${h / divisor}`
  }
  
  const selectedTemplate = templates.find((item) => item.id === selectedTemplateId) || null

  const handleCreate = async () => {
    if (!isValidName) return
    
    setIsCreating(true)
    setError(null)
    
    try {
      const result = selectedTemplate
        ? await createProjectFromTemplate({ templateId: selectedTemplate.id, name: projectName.trim() })
        : await createProject({
          name: projectName.trim(),
          width: finalWidth,
          height: finalHeight,
          fps: selectedFps.value,
        })
      
      if (result) {
        // Success - dialog will close as project opens
        onClose()
        resetForm()
      } else {
        setError(useProjectStore.getState().error || t('projectDialog.createFailed'))
      }
    } catch (err) {
      setError(err.message || t('projectDialog.createError'))
    }
    
    setIsCreating(false)
  }
  
  const resetForm = () => {
    setProjectName('')
    const resPreset = RESOLUTION_PRESETS.find(p => p.name === (defaultResolution || 'HD 1080p')) || RESOLUTION_PRESETS[0]
    const fpsPreset = FPS_PRESETS.find(f => f.value === (defaultFps ?? 24)) || FPS_PRESETS[2]
    setSelectedResolution(resPreset)
    setCustomWidth(1920)
    setCustomHeight(1080)
    setIsCustomResolution(false)
    setSelectedFps(fpsPreset)
    setError(null)
    setSelectedTemplateId(null)
    setRenaming(null)
    setConfirmDeleteId(null)
  }

  const commitRename = async () => {
    if (!renaming) return
    const nextName = renaming.name.trim()
    if (!nextName) { setRenaming(null); return }
    try {
      await renameProjectTemplate(renaming.id, { name: nextName })
      setRenaming(null)
      await refreshTemplates()
    } catch (err) {
      setError(err?.message || t('projectTemplates.renameFailed', undefined, 'The template could not be renamed.'))
    }
  }

  const handleDeleteTemplate = async (id) => {
    try {
      await deleteProjectTemplate(id)
      setConfirmDeleteId(null)
      if (selectedTemplateId === id) setSelectedTemplateId(null)
      await refreshTemplates()
    } catch (err) {
      setError(err?.message || t('projectTemplates.deleteFailed', undefined, 'The template could not be deleted.'))
    }
  }

  const chipClass = (active) => `px-3 py-2 rounded-lg text-left transition-colors ${
    active
      ? 'bg-sf-accent text-sf-accent-on'
      : 'bg-sf-dark-800 border border-sf-dark-600 text-sf-text-primary hover:border-sf-dark-500'
  } disabled:opacity-50`
  
  const handleClose = () => {
    if (!isCreating) {
      resetForm()
      onClose()
    }
  }
  
  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-sf-dark-900 border border-sf-dark-700 rounded-xl w-full max-w-lg mx-4 max-h-[calc(100vh-2rem)] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-sf-dark-700">
          <h2 className="text-lg font-semibold text-sf-text-primary">{t('projectDialog.title')}</h2>
          <button
            onClick={handleClose}
            disabled={isCreating}
            className="p-1.5 hover:bg-sf-dark-700 rounded-lg transition-colors disabled:opacity-50"
          >
            <X className="w-5 h-5 text-sf-text-muted" />
          </button>
        </div>
        
        {/* Content */}
        <div className="p-5 space-y-5 overflow-y-auto min-h-0">
          {/* Error Display */}
          {error && (
            <div className="p-3 bg-sf-error/20 border border-sf-error/50 rounded-lg">
              <p className="text-sm text-sf-error">{error}</p>
            </div>
          )}
          
          {/* Project Name */}
          <div>
            <label className="block text-sm font-medium text-sf-text-primary mb-2">
              {t('projectDialog.name')}
            </label>
            <input
              type="text"
              value={projectName}
              onChange={(e) => setProjectName(e.target.value)}
              placeholder={t('projectDialog.namePlaceholder')}
              disabled={isCreating}
              className="w-full bg-sf-dark-800 border border-sf-dark-600 rounded-lg px-4 py-2.5 text-sm text-sf-text-primary placeholder-sf-text-muted focus:outline-hidden focus:border-sf-accent disabled:opacity-50"
              autoFocus
            />
            {projectName && !isValidName && (
              <p className="text-xs text-sf-error mt-1">
                {t('projectDialog.invalidName')} {'< > : " / \\ | ? *'}
              </p>
            )}
          </div>
          
          {/* Start from: Blank or a saved template */}
          {templatesAvailable && (
            <div>
              <label className="block text-sm font-medium text-sf-text-primary">
                {t('projectTemplates.startFrom', undefined, 'Start from')}
              </label>
              <Hint className="mt-0.5 mb-2">
                {templates.length
                  ? t('projectTemplates.startFromHint', undefined, 'A template brings its timelines, titles, looks and settings. Media is only included when it was saved with the template.')
                  : t('projectTemplates.noTemplates', undefined, 'No templates yet. Use "Save project as template" in the Drama Studio menu, or on a project card, to make one.')}
              </Hint>
              <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t('projectTemplates.startFrom', undefined, 'Start from')}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={!selectedTemplate}
                  onClick={() => setSelectedTemplateId(null)}
                  disabled={isCreating}
                  className={chipClass(!selectedTemplate)}
                  data-testid="new-project-start-blank"
                >
                  <p className="text-xs font-medium flex items-center gap-1.5"><FileText className="w-3.5 h-3.5" aria-hidden />{t('projectTemplates.blank', undefined, 'Blank')}</p>
                  <p className={`text-[11px] ${!selectedTemplate ? 'opacity-80' : 'text-sf-text-secondary'}`}>{t('projectTemplates.blankHint', undefined, 'An empty project')}</p>
                </button>
                {templates.map((template) => {
                  const active = selectedTemplate?.id === template.id
                  const isRenaming = renaming?.id === template.id
                  const isConfirmingDelete = confirmDeleteId === template.id
                  const size = template.settings?.width && template.settings?.height
                    ? `${template.settings.width}×${template.settings.height}${template.settings.fps ? ` · ${template.settings.fps} fps` : ''}`
                    : ''
                  return (
                    <div key={template.id} className="relative group">
                      {isRenaming ? (
                        <div className="flex items-center gap-1 px-2 py-2 rounded-lg bg-sf-dark-800 border border-sf-accent">
                          <input
                            type="text"
                            value={renaming.name}
                            maxLength={MAX_TEMPLATE_NAME_LENGTH}
                            onChange={(e) => setRenaming({ id: template.id, name: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') { e.preventDefault(); commitRename() }
                              if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setRenaming(null) }
                            }}
                            className="flex-1 min-w-0 bg-transparent text-xs text-sf-text-primary focus:outline-hidden"
                            aria-label={t('projectTemplates.rename', undefined, 'Rename template')}
                            autoFocus
                          />
                          <button type="button" onClick={commitRename} className="p-1 rounded-sm hover:bg-sf-dark-700 text-sf-text-muted hover:text-sf-text-primary" title={t('common.save', undefined, 'Save')}>
                            <Check className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ) : isConfirmingDelete ? (
                        <div className="px-3 py-2 rounded-lg bg-sf-dark-800 border border-sf-error/60 text-xs">
                          <p className="text-sf-text-primary truncate">{t('projectTemplates.deleteConfirm', { name: template.name }, 'Delete "{{name}}"?')}</p>
                          <div className="mt-1 flex gap-2">
                            <button type="button" onClick={() => handleDeleteTemplate(template.id)} className="text-sf-error hover:underline">{t('projectTemplates.delete', undefined, 'Delete')}</button>
                            <button type="button" onClick={() => setConfirmDeleteId(null)} className="text-sf-text-muted hover:underline">{t('common.cancel')}</button>
                          </div>
                        </div>
                      ) : (
                        <>
                          <button
                            type="button"
                            role="radio"
                            aria-checked={active}
                            onClick={() => setSelectedTemplateId(template.id)}
                            disabled={isCreating}
                            className={`w-full pr-12 ${chipClass(active)}`}
                            title={template.description || template.name}
                          >
                            <p className="text-xs font-medium flex items-center gap-1.5 truncate"><LayoutTemplate className="w-3.5 h-3.5 shrink-0" aria-hidden /><span className="truncate">{template.name}</span></p>
                            <p className={`text-[11px] truncate ${active ? 'opacity-80' : 'text-sf-text-secondary'}`}>
                              {template.description || size || t('projectTemplates.template', undefined, 'Template')}
                            </p>
                          </button>
                          <div className="absolute top-1 right-1 flex gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                            <button
                              type="button"
                              onClick={() => { setConfirmDeleteId(null); setRenaming({ id: template.id, name: template.name }) }}
                              disabled={isCreating}
                              className="p-1 rounded-sm bg-sf-dark-900/90 hover:bg-sf-dark-700 text-sf-text-muted hover:text-sf-text-primary"
                              title={t('projectTemplates.rename', undefined, 'Rename template')}
                              aria-label={t('projectTemplates.rename', undefined, 'Rename template')}
                            >
                              <Pencil className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => { setRenaming(null); setConfirmDeleteId(template.id) }}
                              disabled={isCreating}
                              className="p-1 rounded-sm bg-sf-dark-900/90 hover:bg-sf-error/80 text-sf-text-muted hover:text-sf-text-primary"
                              title={t('projectTemplates.deleteTitle', undefined, 'Delete template')}
                              aria-label={t('projectTemplates.deleteTitle', undefined, 'Delete template')}
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {!selectedTemplate && (<>
          {/* Resolution */}
          <div>
            <label className="block text-sm font-medium text-sf-text-primary">
              {t('projectDialog.resolution')}
            </label>
            <Hint className="mt-0.5 mb-2">{t('hints.projectDialog.resolutionIntro')}</Hint>
            
            {/* Preset buttons */}
            <div className="grid grid-cols-2 gap-2 mb-3">
              {RESOLUTION_PRESETS.map((preset) => (
                <button
                  key={preset.name}
                  onClick={() => {
                    setSelectedResolution(preset)
                    setIsCustomResolution(false)
                  }}
                  disabled={isCreating}
                  className={`px-3 py-2 rounded-lg text-left transition-colors ${
                    !isCustomResolution && selectedResolution.name === preset.name
                      ? 'bg-sf-accent text-white'
                      : 'bg-sf-dark-800 border border-sf-dark-600 text-sf-text-primary hover:border-sf-dark-500'
                  } disabled:opacity-50`}
                >
                  <p className="text-xs font-medium">{preset.name}</p>
                  <p className="text-[11px] text-sf-text-secondary">
                    {preset.width}×{preset.height} ({preset.aspect})
                  </p>
                  {resolutionHintKey(preset.width, preset.height) && (
                    <Hint className="mt-1">{t(resolutionHintKey(preset.width, preset.height))}</Hint>
                  )}
                </button>
              ))}
              
              {/* Custom option */}
              <button
                onClick={() => setIsCustomResolution(true)}
                disabled={isCreating}
                className={`px-3 py-2 rounded-lg text-left transition-colors ${
                  isCustomResolution
                    ? 'bg-sf-accent text-white'
                    : 'bg-sf-dark-800 border border-sf-dark-600 text-sf-text-primary hover:border-sf-dark-500'
                } disabled:opacity-50`}
              >
                <p className="text-xs font-medium">{t('common.custom')}</p>
                <p className="text-[11px] text-sf-text-secondary">
                  {isCustomResolution ? `${customWidth}×${customHeight}` : t('projectDialog.enterDimensions')}
                </p>
                <Hint className="mt-1">{t('hints.resolution.custom')}</Hint>
              </button>
            </div>
            
            {/* Custom inputs */}
            {isCustomResolution && (
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  value={customWidth}
                  onChange={(e) => setCustomWidth(Math.max(1, parseInt(e.target.value) || 1))}
                  min="1"
                  max="7680"
                  disabled={isCreating}
                  className="flex-1 bg-sf-dark-800 border border-sf-dark-600 rounded-lg px-3 py-2 text-sm text-sf-text-primary focus:outline-hidden focus:border-sf-accent disabled:opacity-50"
                  placeholder={t('projectDialog.width')}
                />
                <span className="text-sf-text-muted">×</span>
                <input
                  type="number"
                  value={customHeight}
                  onChange={(e) => setCustomHeight(Math.max(1, parseInt(e.target.value) || 1))}
                  min="1"
                  max="4320"
                  disabled={isCreating}
                  className="flex-1 bg-sf-dark-800 border border-sf-dark-600 rounded-lg px-3 py-2 text-sm text-sf-text-primary focus:outline-hidden focus:border-sf-accent disabled:opacity-50"
                  placeholder={t('projectDialog.height')}
                />
                <span className="text-xs text-sf-text-muted w-16 text-right">
                  {getAspectRatio(customWidth, customHeight)}
                </span>
              </div>
            )}
          </div>
          
          {/* Frame Rate */}
          <div>
            <label className="block text-sm font-medium text-sf-text-primary">
              {t('projectDialog.frameRate')}
            </label>
            <Hint className="mt-0.5 mb-2">{t('hints.projectDialog.frameRateIntro')}</Hint>
            <div className="grid grid-cols-3 gap-2">
              {FPS_PRESETS.map((fps) => (
                <button
                  key={fps.value}
                  onClick={() => setSelectedFps(fps)}
                  disabled={isCreating}
                  className={`px-3 py-2 rounded-lg text-center transition-colors ${
                    selectedFps.value === fps.value
                      ? 'bg-sf-accent text-white'
                      : 'bg-sf-dark-800 border border-sf-dark-600 text-sf-text-primary hover:border-sf-dark-500'
                  } disabled:opacity-50`}
                >
                  <p className="text-xs font-medium">{fps.value} fps</p>
                  {fpsHintKey(fps.value) && <Hint className="mt-0.5">{t(fpsHintKey(fps.value) + 'Short')}</Hint>}
                </button>
              ))}
            </div>
          </div>
          
          </>)}

          {/* Summary */}
          {selectedTemplate ? (
            <div className="bg-sf-dark-800 rounded-lg p-3">
              <p className="text-xs text-sf-text-muted mb-1">{t('projectDialog.settings')}</p>
              <p className="text-sm text-sf-text-primary">
                {selectedTemplate.settings?.width && selectedTemplate.settings?.height
                  ? t('projectDialog.summary', { width: selectedTemplate.settings.width, height: selectedTemplate.settings.height, fps: selectedTemplate.settings.fps || 24 })
                  : selectedTemplate.name}
              </p>
              <Hint className="mt-1">
                {selectedTemplate.includesMedia
                  ? t('projectTemplates.withMedia', undefined, 'This template includes its media. It is copied into the new project.')
                  : t('projectTemplates.withoutMedia', undefined, 'This template has no media. Add your own clips to the gaps.')}
              </Hint>
            </div>
          ) : (
          <div className="bg-sf-dark-800 rounded-lg p-3">
            <p className="text-xs text-sf-text-muted mb-1">{t('projectDialog.settings')}</p>
            <p className="text-sm text-sf-text-primary">
              {t('projectDialog.summary', { width: finalWidth, height: finalHeight, fps: selectedFps.value })}
              {isCustomResolution && (
                <span className="text-sf-text-muted"> ({getAspectRatio(finalWidth, finalHeight)})</span>
              )}
              {!isCustomResolution && (
                <span className="text-sf-text-muted"> ({selectedResolution.aspect})</span>
              )}
            </p>
            {fpsHintKey(selectedFps.value) && <Hint className="mt-1">{t(fpsHintKey(selectedFps.value))}</Hint>}
          </div>
          )}
        </div>
        
        {/* Footer */}
        <div className="flex items-center justify-end gap-3 px-5 py-4 border-t border-sf-dark-700 bg-sf-dark-850">
          <button
            onClick={handleClose}
            disabled={isCreating}
            className="px-4 py-2 text-sm text-sf-text-secondary hover:text-sf-text-primary transition-colors disabled:opacity-50"
          >
            {t('common.cancel')}
          </button>
          <button
            onClick={handleCreate}
            disabled={!isValidName || isCreating}
            className="flex items-center gap-2 px-5 py-2 bg-sf-blue hover:bg-sf-blue-hover disabled:bg-sf-dark-700 disabled:cursor-not-allowed rounded-lg text-sm text-white font-medium transition-colors"
          >
            {isCreating ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                {t('projectDialog.creating')}
              </>
            ) : (
              t('projectDialog.create')
            )}
          </button>
        </div>
      </div>
    </div>
  )
}

export default NewProjectDialog
