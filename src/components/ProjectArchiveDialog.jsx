import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Archive, FolderOpen, Loader2 } from 'lucide-react'
import ModalShell, { buttonClass, primaryButtonClass } from './audio/ModalShell'
import useProjectArchiveStore from '../stores/projectArchiveStore'
import useProjectStore from '../stores/projectStore'
import { useI18n } from '../i18n/I18nContext'
import { archiveProgressPercent, formatArchiveSize, listMissingNames } from '../utils/projectArchive.mjs'

const choiceClass = (active) => `flex-1 rounded-sm border px-3 py-2 text-xs text-left transition-colors ${
  active
    ? 'border-sf-accent bg-sf-accent/10 text-sf-text-primary'
    : 'border-sf-dark-600 bg-sf-dark-800 text-sf-text-secondary hover:bg-sf-dark-700'
}`

/** Archive project: one .zip or folder with the project and all of its media. The original is not changed. */
function ProjectArchiveForm({ target, onClose }) {
  const { t } = useI18n()
  const api = typeof window !== 'undefined' ? window.electronAPI : null
  const [format, setFormat] = useState('zip')
  const [destinationDir, setDestinationDir] = useState('')
  const [collectExternal, setCollectExternal] = useState(true)
  const [includeCaches, setIncludeCaches] = useState(false)
  const [preview, setPreview] = useState({ loading: true, summary: null, error: '' })
  const [run, setRun] = useState({ state: 'idle', progress: null, result: null, error: '' })
  const running = run.state === 'running'
  const runningRef = useRef(false)
  runningRef.current = running

  useEffect(() => {
    let alive = true
    api?.pathDirname?.(target.path).then((parent) => { if (alive && parent) setDestinationDir((current) => current || parent) }).catch(() => {})
    return () => { alive = false }
  }, [api, target.path])

  useEffect(() => {
    let alive = true
    setPreview((current) => ({ ...current, loading: true, error: '' }))
    Promise.resolve(api?.projectArchive?.preview(target.path, { collectExternal, includeCaches }))
      .then((result) => {
        if (!alive) return
        if (result?.ok) setPreview({ loading: false, summary: result.summary, error: '' })
        else setPreview({ loading: false, summary: null, error: result?.error || t('projectArchive.previewFailed', undefined, 'This project could not be read.') })
      })
      .catch((error) => { if (alive) setPreview({ loading: false, summary: null, error: error?.message || String(error) }) })
    return () => { alive = false }
  }, [api, target.path, collectExternal, includeCaches, t])

  useEffect(() => api?.projectArchive?.onProgress?.((progress) => {
    if (runningRef.current) setRun((current) => ({ ...current, progress }))
  }), [api])

  const chooseDestination = async () => {
    const picked = await api?.selectDirectory?.({ title: t('projectArchive.chooseTitle', undefined, 'Where should the archive go?'), defaultPath: destinationDir || undefined })
    if (picked) setDestinationDir(picked)
  }

  const cancelRequestedRef = useRef(false)
  const cancel = () => {
    cancelRequestedRef.current = true
    api?.projectArchive?.cancel()
  }

  const start = async () => {
    setRun({ state: 'running', progress: null, result: null, error: '' })
    runningRef.current = true
    cancelRequestedRef.current = false
    const failed = (error) => setRun({ state: 'error', progress: null, result: null, error })
    try {
      // Archive what the user sees: save the open project first.
      const projectState = useProjectStore.getState()
      if (projectState.currentProject && projectState.currentProjectHandle === target.path) {
        const saved = await projectState.saveProject()
        if (!saved) {
          failed(t('projectArchive.saveFailed', undefined, 'The project could not be saved first, so it was not archived.'))
          return
        }
      }
      if (cancelRequestedRef.current) {
        setRun({ state: 'canceled', progress: null, result: null, error: '' })
        return
      }
      const result = await api.projectArchive.start({ projectPath: target.path, destinationDir, format, collectExternal, includeCaches })
      if (result?.ok) setRun({ state: 'done', progress: { phase: 'done' }, result, error: '' })
      else if (result?.code === 'CANCELED') setRun({ state: 'canceled', progress: null, result: null, error: '' })
      else failed(result?.error || t('projectArchive.failed', undefined, 'The archive could not be written.'))
    } catch (error) {
      failed(error?.message || t('projectArchive.failed', undefined, 'The archive could not be written.'))
    }
  }

  const close = () => {
    if (runningRef.current) return
    onClose()
  }

  const summary = preview.summary
  const missing = listMissingNames(summary?.missing, summary?.missingCount)
  const percent = archiveProgressPercent(run.progress)

  let footer
  if (run.state === 'done') {
    footer = (
      <>
        <button type="button" className={`${buttonClass} inline-flex items-center gap-1.5`} onClick={() => api?.showItemInFolder?.(run.result.outputPath)}>
          <FolderOpen className="h-3.5 w-3.5" aria-hidden /> {t('projectArchive.showInFolder', undefined, 'Show in folder')}
        </button>
        <button type="button" className={primaryButtonClass} onClick={onClose}>{t('projectArchive.done', undefined, 'Done')}</button>
      </>
    )
  } else if (running) {
    footer = (
      <button type="button" className={buttonClass} onClick={cancel}>{t('projectArchive.cancelRun', undefined, 'Cancel')}</button>
    )
  } else {
    footer = (
      <>
        <button type="button" className={buttonClass} onClick={onClose}>{t('projectArchive.close', undefined, 'Close')}</button>
        <button type="button" className={`${primaryButtonClass} inline-flex items-center gap-1.5`} disabled={!summary || !destinationDir || preview.loading} onClick={start}>
          <Archive className="h-3.5 w-3.5" aria-hidden /> {t('projectArchive.start', undefined, 'Archive')}
        </button>
      </>
    )
  }

  return (
    <ModalShell title={t('projectArchive.title', undefined, 'Archive project')} titleId="project-archive-title" onClose={close} footer={footer} testId="project-archive-dialog">
      {run.state === 'done' ? (
        <div className="space-y-2 text-sm" role="status">
          <p className="text-sf-text-primary">{t('projectArchive.doneTitle', undefined, 'The archive is ready.')}</p>
          <p className="break-all text-xs text-sf-text-muted">{run.result.outputPath}</p>
          <p className="text-xs text-sf-text-muted">
            {t('projectArchive.doneDetail', { count: run.result.fileCount, size: formatArchiveSize(run.result.totalBytes) }, '{{count}} files, {{size}}. Open it on any computer with Drama Studio: unzip it if needed, then open the folder as a project.')}
          </p>
          {run.result.missingCount > 0 && (
            <p className="text-xs text-sf-warning">{t('projectArchive.doneMissing', { count: run.result.missingCount }, '{{count}} missing media files are not in the archive.')}</p>
          )}
        </div>
      ) : running ? (
        <div className="space-y-2" role="status" aria-live="polite">
          <p className="flex items-center gap-2 text-sm text-sf-text-primary">
            <Loader2 className="h-4 w-4 animate-spin text-sf-text-muted" aria-hidden />
            {t('projectArchive.running', { name: target.name }, 'Archiving “{{name}}”…')}
          </p>
          <div className="h-2 w-full overflow-hidden rounded-sm bg-sf-dark-700" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
            <div className="h-full bg-sf-accent transition-[width] duration-150" style={{ width: `${percent}%` }} />
          </div>
          <p className="text-xs text-sf-text-muted tabular-nums">
            {run.progress?.totalBytes
              ? t('projectArchive.progress', { percent, done: formatArchiveSize(run.progress.processedBytes), total: formatArchiveSize(run.progress.totalBytes) }, '{{percent}}% · {{done}} of {{total}}')
              : t('projectArchive.saving', undefined, 'Saving the project…')}
          </p>
        </div>
      ) : (
        <>
          <p className="text-xs text-sf-text-muted">
            {t('projectArchive.intro', { name: target.name }, 'Saves a copy of “{{name}}” with all of its media in one place, ready to back up or move to another computer. Your project is not changed.')}
          </p>

          <div>
            <p className="mb-1 text-xs font-medium text-sf-text-secondary">{t('projectArchive.formatLabel', undefined, 'Save as')}</p>
            <div className="flex gap-2" role="radiogroup" aria-label={t('projectArchive.formatLabel', undefined, 'Save as')}>
              <button type="button" role="radio" aria-checked={format === 'zip'} className={choiceClass(format === 'zip')} onClick={() => setFormat('zip')}>
                <span className="block font-medium">{t('projectArchive.formatZip', undefined, '.zip file')}</span>
                <span className="block text-[11px] text-sf-text-muted">{t('projectArchive.formatZipHint', undefined, 'One file, easy to send or upload')}</span>
              </button>
              <button type="button" role="radio" aria-checked={format === 'folder'} className={choiceClass(format === 'folder')} onClick={() => setFormat('folder')}>
                <span className="block font-medium">{t('projectArchive.formatFolder', undefined, 'Folder')}</span>
                <span className="block text-[11px] text-sf-text-muted">{t('projectArchive.formatFolderHint', undefined, 'Opens straight away as a project')}</span>
              </button>
            </div>
          </div>

          <div>
            <p className="mb-1 text-xs font-medium text-sf-text-secondary">{t('projectArchive.destinationLabel', undefined, 'Save to')}</p>
            <div className="flex items-center gap-2">
              <p className="min-w-0 flex-1 truncate rounded-sm border border-sf-dark-600 bg-sf-dark-800 px-2 py-2 text-xs text-sf-text-primary" title={destinationDir}>
                {destinationDir || t('projectArchive.noDestination', undefined, 'Choose a folder')}
              </p>
              <button type="button" className={buttonClass} onClick={chooseDestination}>{t('projectArchive.choose', undefined, 'Choose…')}</button>
            </div>
          </div>

          <label className="flex items-start gap-2 text-xs text-sf-text-secondary">
            <input type="checkbox" className="mt-0.5" checked={collectExternal} onChange={(event) => setCollectExternal(event.target.checked)} />
            <span>
              {t('projectArchive.collectExternal', undefined, 'Collect media from outside the project folder')}
              <span className="block text-[11px] text-sf-text-muted">{t('projectArchive.collectExternalHint', undefined, 'Copies it into Media/External inside the archive, so nothing is left behind.')}</span>
            </span>
          </label>
          <label className="flex items-start gap-2 text-xs text-sf-text-secondary">
            <input type="checkbox" className="mt-0.5" checked={includeCaches} onChange={(event) => setIncludeCaches(event.target.checked)} />
            <span>
              {t('projectArchive.includeCaches', undefined, 'Include caches')}
              <span className="block text-[11px] text-sf-text-muted">{t('projectArchive.includeCachesHint', undefined, 'Proxies, previews and thumbnails. They rebuild by themselves, so leaving them out keeps the archive small.')}</span>
            </span>
          </label>

          <div className="space-y-1.5 rounded-sm border border-sf-dark-700 bg-sf-dark-950/60 px-3 py-2 text-xs" aria-live="polite">
            {preview.loading && !summary ? (
              <p className="flex items-center gap-2 text-sf-text-muted"><Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> {t('projectArchive.checking', undefined, 'Checking the project…')}</p>
            ) : preview.error ? (
              <p className="text-sf-error" role="alert">{preview.error}</p>
            ) : summary ? (
              <>
                <p className="text-sf-text-primary tabular-nums">
                  {t('projectArchive.totals', { count: summary.fileCount, size: formatArchiveSize(summary.totalBytes) }, '{{count}} files · {{size}}')}
                </p>
                {summary.externalCount > 0 && (
                  <p className="text-sf-text-muted">
                    {t('projectArchive.externalCount', { count: summary.externalCount, size: formatArchiveSize(summary.externalBytes) }, '{{count}} media files from outside the project folder will be collected ({{size}}).')}
                  </p>
                )}
                {summary.notCollectedCount > 0 && (
                  <p className="text-sf-warning">
                    {t('projectArchive.notCollected', { count: summary.notCollectedCount }, '{{count}} media files outside the project folder stay where they are. The archive needs them to play.')}
                  </p>
                )}
                {summary.missingCount > 0 && (
                  <div className="text-sf-warning">
                    <p className="flex items-center gap-1.5">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden />
                      {t('projectArchive.missing', { count: summary.missingCount }, '{{count}} media files are missing and will not be in the archive:')}
                    </p>
                    <ul className="ml-5 mt-0.5 list-disc text-[11px] text-sf-text-muted">
                      {missing.shown.map((name, index) => <li key={`${name}-${index}`} className="break-all">{name}</li>)}
                    </ul>
                    {missing.more > 0 && <p className="ml-5 text-[11px] text-sf-text-muted">{t('projectArchive.missingMore', { count: missing.more }, 'and {{count}} more')}</p>}
                  </div>
                )}
              </>
            ) : null}
          </div>

          {run.state === 'canceled' && <p className="text-xs text-sf-text-muted" role="status">{t('projectArchive.canceled', undefined, 'Canceled. Nothing was saved.')}</p>}
          {run.state === 'error' && <p className="text-xs text-sf-error" role="alert">{run.error}</p>}
        </>
      )}
    </ModalShell>
  )
}

export default function ProjectArchiveDialog() {
  const target = useProjectArchiveStore((state) => state.target)
  const close = useProjectArchiveStore((state) => state.closeArchive)
  if (!target) return null
  return <ProjectArchiveForm key={target.path} target={target} onClose={close} />
}
