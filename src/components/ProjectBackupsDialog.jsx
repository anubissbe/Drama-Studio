import { useEffect, useState } from 'react'
import { History, Loader2, X } from 'lucide-react'
import { useI18n } from '../i18n/I18nContext'
import useProjectStore from '../stores/projectStore'

export const formatBackupSize = (bytes) => {
  const size = Number(bytes) || 0
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

const formatBackupTime = (iso) => {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
}

/**
 * Welcome screen › Restore a backup: the automatic backups saveProject keeps in
 * the project's autosave folder. "Open as copy" leaves the project alone;
 * "Replace project" asks first and keeps the current version as a backup.
 */
export default function ProjectBackupsDialog({ project, onClose }) {
  const { t } = useI18n()
  const openProject = useProjectStore((state) => state.openProject)
  const addRecentProject = useProjectStore((state) => state.addRecentProject)
  const [backups, setBackups] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const [confirmReplace, setConfirmReplace] = useState(null)

  useEffect(() => {
    let cancelled = false
    window.electronAPI?.projectBackups?.list(project.path).then((result) => {
      if (cancelled) return
      if (result?.ok) setBackups(result.backups || [])
      else { setBackups([]); setError(result?.error || t('backups.listFailed', undefined, 'The backups could not be read.')) }
    })
    return () => { cancelled = true }
  }, [project.path, t])

  const restore = async (backup, mode) => {
    setBusy(backup.name)
    setError('')
    try {
      const result = await window.electronAPI.projectBackups.restore(project.path, backup.name, mode)
      if (!result?.ok) throw new Error(result?.error || t('backups.restoreFailed', undefined, 'The backup could not be restored.'))
      addRecentProject({ name: result.name, path: result.path })
      onClose()
      await openProject(result.path)
    } catch (err) {
      setError(err?.message || String(err))
      setBusy('')
      setConfirmReplace(null)
    }
  }

  return (
    <div className="fixed inset-0 z-[90] flex items-center justify-center bg-black/70" onClick={() => !busy && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="project-backups-title"
        className="w-full max-w-lg mx-4 rounded-xl border border-sf-dark-600 bg-sf-dark-900 shadow-xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-4 py-3 border-b border-sf-dark-700">
          <h3 id="project-backups-title" className="flex items-center gap-2 text-sm font-medium text-sf-text-primary">
            <History className="w-4 h-4 text-sf-accent" />
            {t('backups.title', { project: project.name }, 'Restore a backup of {{project}}')}
          </h3>
          <button
            type="button"
            onClick={onClose}
            disabled={Boolean(busy)}
            className="p-1 rounded-sm hover:bg-sf-dark-700 text-sf-text-muted disabled:opacity-50"
            title={t('common.close', undefined, 'Close')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div className="px-4 py-3 space-y-2">
          <p className="text-[11px] text-sf-text-muted">
            {t('backups.help', undefined, 'Drama Studio keeps the last 10 saves, at least 5 minutes apart. Open one as a copy to look first, or replace the project with it; the current version is kept as a backup.')}
          </p>
          {error && (
            <div className="rounded-sm border border-sf-error/40 bg-sf-error/10 px-3 py-2 text-[11px] text-sf-error">{error}</div>
          )}
          {backups === null ? (
            <div className="flex items-center gap-2 py-4 text-xs text-sf-text-muted">
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
              {t('backups.loading', undefined, 'Looking for backups...')}
            </div>
          ) : backups.length === 0 ? (
            <p className="py-4 text-xs text-sf-text-secondary">
              {t('backups.none', undefined, 'There are no backups for this project yet. They appear after the project has been saved.')}
            </p>
          ) : (
            <ul className="max-h-80 overflow-y-auto divide-y divide-sf-dark-800 rounded-lg border border-sf-dark-700">
              {backups.map((backup) => (
                <li key={backup.name} className="px-3 py-2">
                  <div className="flex items-center gap-3">
                    <div className="flex-1 min-w-0">
                      <p className="text-xs text-sf-text-primary tabular-nums">{formatBackupTime(backup.modified)}</p>
                      <p className="text-[10px] text-sf-text-muted tabular-nums">{formatBackupSize(backup.size)}</p>
                    </div>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => restore(backup, 'copy')}
                      className="px-2.5 py-1 rounded-sm bg-sf-dark-700 hover:bg-sf-dark-600 text-[11px] text-sf-text-primary disabled:opacity-50"
                    >
                      {busy === backup.name && !confirmReplace ? <Loader2 className="w-3 h-3 animate-spin" /> : t('backups.openCopy', undefined, 'Open as copy')}
                    </button>
                    <button
                      type="button"
                      disabled={Boolean(busy)}
                      onClick={() => setConfirmReplace(backup.name)}
                      className="px-2.5 py-1 rounded-sm bg-sf-dark-700 hover:bg-sf-dark-600 text-[11px] text-sf-text-secondary disabled:opacity-50"
                    >
                      {t('backups.replace', undefined, 'Replace project')}
                    </button>
                  </div>
                  {confirmReplace === backup.name && (
                    <div className="mt-2 rounded-sm border border-sf-dark-600 bg-sf-dark-800/70 px-3 py-2">
                      <p className="text-[11px] text-sf-text-primary">
                        {t('backups.confirmReplace', undefined, 'Replace the project with this backup? The current version is kept as a backup, so you can go back.')}
                      </p>
                      <div className="mt-2 flex justify-end gap-2">
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => setConfirmReplace(null)}
                          className="px-2.5 py-1 rounded-sm bg-sf-dark-700 hover:bg-sf-dark-600 text-[11px] text-sf-text-secondary disabled:opacity-50"
                        >
                          {t('common.cancel', undefined, 'Cancel')}
                        </button>
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => restore(backup, 'replace')}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-sm bg-sf-accent hover:bg-sf-accent-hover text-[11px] font-medium text-sf-accent-on disabled:opacity-50"
                        >
                          {busy === backup.name && <Loader2 className="w-3 h-3 animate-spin" />}
                          {t('backups.replaceConfirm', undefined, 'Replace and open')}
                        </button>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </div>
  )
}
