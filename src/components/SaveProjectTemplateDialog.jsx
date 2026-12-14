import { useState } from 'react'
import { Loader2 } from 'lucide-react'
import ModalShell, { buttonClass, fieldClass, primaryButtonClass } from './audio/ModalShell'
import useProjectTemplateStore from '../stores/projectTemplateStore'
import useProjectStore from '../stores/projectStore'
import { useI18n } from '../i18n/I18nContext'
import { MAX_TEMPLATE_DESCRIPTION_LENGTH, MAX_TEMPLATE_NAME_LENGTH } from '../utils/projectTemplates.mjs'
import packageJson from '../../package.json'

/** Save a project as a template: name, short description, and whether its media comes along. */
function SaveProjectTemplateForm({ project, onClose }) {
  const { t } = useI18n()
  const currentName = useProjectStore((state) => state.currentProject?.name || '')
  const saveProjectAsTemplate = useProjectStore((state) => state.saveProjectAsTemplate)
  const projectName = project?.name || currentName
  const [name, setName] = useState(projectName)
  const [description, setDescription] = useState('')
  const [includeMedia, setIncludeMedia] = useState(false)
  const [state, setState] = useState({ busy: false, done: null, error: '' })

  const ready = name.trim().length > 0 && !state.busy

  const save = async () => {
    if (!ready) return
    setState({ busy: true, done: null, error: '' })
    try {
      const template = await saveProjectAsTemplate({
        project,
        name: name.trim(),
        description,
        includeMedia,
        appVersion: String(packageJson.version || ''),
      })
      setState({ busy: false, done: template, error: '' })
    } catch (error) {
      setState({ busy: false, done: null, error: error?.message || t('projectTemplates.saveFailed', undefined, 'The template could not be saved.') })
    }
  }

  const label = 'block text-xs font-medium text-sf-text-secondary mb-1'
  const footer = state.done ? (
    <button type="button" className={primaryButtonClass} onClick={onClose}>{t('projectTemplates.done', undefined, 'Done')}</button>
  ) : (
    <>
      <button type="button" className={buttonClass} onClick={onClose} disabled={state.busy}>{t('common.cancel', undefined, 'Cancel')}</button>
      <button type="button" className={`${primaryButtonClass} inline-flex items-center gap-1.5`} disabled={!ready} onClick={save} data-testid="save-template-confirm">
        {state.busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />}
        {state.busy ? t('projectTemplates.saving', undefined, 'Saving…') : t('projectTemplates.save', undefined, 'Save template')}
      </button>
    </>
  )

  return (
    <ModalShell
      title={t('projectTemplates.saveTitle', undefined, 'Save project as template')}
      titleId="save-project-template-title"
      onClose={() => { if (!state.busy) onClose() }}
      footer={footer}
      testId="save-project-template-dialog"
    >
      {state.done ? (
        <div className="space-y-2 text-sm" role="status">
          <p className="text-sf-text-primary">{t('projectTemplates.savedTitle', { name: state.done.name }, '"{{name}}" is saved as a template.')}</p>
          <p className="text-xs text-sf-text-muted">{t('projectTemplates.savedDetail', undefined, 'Pick it under "Start from" when you make a new project.')}</p>
        </div>
      ) : (
        <>
          <p className="text-xs text-sf-text-muted">
            {t('projectTemplates.saveIntro', { project: projectName }, 'Reuse the setup of "{{project}}": timelines, tracks, titles, shapes, looks, captions style, Idea Pad and Cast.')}
          </p>
          <div>
            <label className={label} htmlFor="template-name">{t('projectTemplates.name', undefined, 'Template name')}</label>
            <input
              id="template-name"
              type="text"
              className={fieldClass}
              value={name}
              maxLength={MAX_TEMPLATE_NAME_LENGTH}
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => { if (event.key === 'Enter') save() }}
              disabled={state.busy}
            />
          </div>
          <div>
            <label className={label} htmlFor="template-description">{t('projectTemplates.description', undefined, 'Description (optional)')}</label>
            <input
              id="template-description"
              type="text"
              className={fieldClass}
              value={description}
              maxLength={MAX_TEMPLATE_DESCRIPTION_LENGTH}
              placeholder={t('projectTemplates.descriptionPlaceholder', undefined, 'For example: vertical teaser with title and end card')}
              onChange={(event) => setDescription(event.target.value)}
              disabled={state.busy}
            />
          </div>
          <label className="flex items-start gap-2 text-xs text-sf-text-primary cursor-pointer">
            <input
              type="checkbox"
              className="mt-0.5 accent-sf-accent"
              checked={includeMedia}
              onChange={(event) => setIncludeMedia(event.target.checked)}
              disabled={state.busy}
              data-testid="save-template-include-media"
            />
            <span>
              {t('projectTemplates.includeMedia', undefined, 'Include media used in the project')}
              <span className="block text-sf-text-muted mt-0.5">
                {includeMedia
                  ? t('projectTemplates.includeMediaOn', undefined, 'Videos, photos and audio that were imported into the project are copied into the template.')
                  : t('projectTemplates.includeMediaOff', undefined, 'Off: video, photo and audio clips are left out and leave gaps, so the template holds none of your footage.')}
              </span>
            </span>
          </label>
          {state.error && (
            <div className="rounded-sm border border-sf-error/40 bg-sf-error/10 px-3 py-2 text-xs text-sf-error" role="alert">{state.error}</div>
          )}
        </>
      )}
    </ModalShell>
  )
}

export default function SaveProjectTemplateDialog() {
  const saveDialog = useProjectTemplateStore((state) => state.saveDialog)
  const close = useProjectTemplateStore((state) => state.closeSaveTemplate)
  if (!saveDialog) return null
  return <SaveProjectTemplateForm project={saveDialog.project} onClose={close} />
}
