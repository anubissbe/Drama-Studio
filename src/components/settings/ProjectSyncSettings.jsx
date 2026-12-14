import { useCallback, useEffect, useState } from 'react'
import { Download, Upload, FolderOpen, Loader2, RefreshCcw } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import useProjectStore from '../../stores/projectStore'
import Hint from '../ui/Hint'

const samePath = (a, b) => Boolean(a && b) && String(a).replace(/\\/g, '/').toLowerCase() === String(b).replace(/\\/g, '/').toLowerCase()

const STATUS_LABELS = {
  'remote-only': ['projectSync.status.remoteOnly', 'Not on this PC yet'],
  'remote-newer': ['projectSync.status.remoteNewer', 'Newer in the sync folder'],
  'local-newer': ['projectSync.status.localNewer', 'Newer on this PC'],
  'in-sync': ['projectSync.status.inSync', 'Up to date'],
  conflict: ['projectSync.status.conflict', 'Changed on both PCs'],
}

/**
 * Settings › Projects & Storage › Sync folder. Moves projects between PCs
 * through any folder both can reach (OneDrive, Dropbox, a USB drive). Main does
 * the copying (electron/projectSync.cjs); this panel never overwrites anything
 * on its own: a conflict asks Keep mine / Take theirs / Keep both.
 */
export default function ProjectSyncSettings() {
  const { t } = useI18n()
  const api = typeof window !== 'undefined' ? window.electronAPI?.projectSync : null
  const currentProject = useProjectStore((state) => state.currentProject)
  const currentProjectHandle = useProjectStore((state) => state.currentProjectHandle)
  const defaultProjectsHandle = useProjectStore((state) => state.defaultProjectsHandle)
  const prepareProjectForSync = useProjectStore((state) => state.prepareProjectForSync)
  const closeProject = useProjectStore((state) => state.closeProject)
  const openProject = useProjectStore((state) => state.openProject)
  const addRecentProject = useProjectStore((state) => state.addRecentProject)

  const projectsDir = typeof defaultProjectsHandle === 'string' ? defaultProjectsHandle : ''
  const openPath = typeof currentProjectHandle === 'string' ? currentProjectHandle : ''

  const [folder, setFolder] = useState('')
  const [remote, setRemote] = useState(null)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState(null)
  // { kind: 'send' | 'get', folder?, name, machine, status }
  const [conflict, setConflict] = useState(null)

  const refresh = useCallback(async () => {
    if (!api) return
    const result = await api.list(projectsDir)
    setRemote(result?.ok ? result.projects || [] : null)
    if (!result?.ok && result?.code !== 'NO_SYNC_FOLDER') setMessage({ error: true, text: result?.error })
  }, [api, projectsDir])

  useEffect(() => {
    if (!api) return
    api.getFolder().then((result) => {
      if (result?.ok && result.folder) {
        setFolder(result.folder)
        void refresh()
      }
    })
  }, [api, refresh])

  if (!api) return null

  const chooseFolder = async () => {
    const result = await api.chooseFolder()
    if (!result?.ok) { setMessage({ error: true, text: result?.error }); return }
    if (result.canceled) return
    setFolder(result.folder)
    setMessage(null)
    await refresh()
  }

  const describe = (result) => {
    if (result.action === 'up-to-date') return t('projectSync.upToDate', undefined, 'Already up to date.')
    if (result.action === 'sent') return t('projectSync.sent', undefined, 'Sent to the sync folder.')
    if (result.action === 'kept-mine') return t('projectSync.keptMine', undefined, 'Kept your version. Send it to update the sync folder.')
    if (result.action === 'imported') return t('projectSync.imported', { name: result.name }, 'Got "{{name}}". Open it from the project list.')
    if (result.action === 'replaced') return t('projectSync.replaced', { name: result.name }, 'Updated "{{name}}". Your previous version is kept as a backup.')
    if (result.action === 'kept-both') return t('projectSync.keptBoth', undefined, 'Kept both: their version was added as a separate project.')
    return ''
  }

  const afterResult = async (result, { reopen = false } = {}) => {
    if (result.copy?.path) addRecentProject({ name: result.copy.name, path: result.copy.path })
    if (result.path && result.name && result.action !== 'up-to-date') addRecentProject({ name: result.name, path: result.path })
    if (reopen && result.path) await openProject(result.path)
    setMessage({ text: describe(result) })
    setConflict(null)
    await refresh()
  }

  const send = async (resolution = null) => {
    if (!openPath) return
    setBusy('send')
    setMessage(null)
    try {
      const ready = await prepareProjectForSync()
      if (!ready) throw new Error(t('projectSync.saveFailed', undefined, 'The project could not be saved first, so nothing was synced.'))
      // "Take theirs" replaces this project's folder: close it first, saving
      // only real edits so the comparison stays honest.
      const replacing = resolution === 'take-theirs'
      if (replacing && (await closeProject({ saveIfClean: false })) === false) {
        throw new Error(t('projectSync.closeFailed', undefined, 'The project could not be closed, so nothing was synced.'))
      }
      const result = await api.send(openPath, projectsDir, resolution)
      if (!result?.ok) {
        if (replacing) await openProject(openPath)
        if (result?.code === 'CONFLICT') {
          setConflict({ kind: 'send', name: currentProject?.name, machine: result.remote?.machine, status: result.status, folder: result.remote?.folder })
          return
        }
        throw new Error(result?.error)
      }
      await afterResult(result, { reopen: replacing })
    } catch (err) {
      setMessage({ error: true, text: err?.message || String(err) })
    } finally {
      setBusy('')
    }
  }

  const get = async (entry, resolution = null) => {
    setBusy(entry.folder)
    setMessage(null)
    const touchesOpenProject = samePath(entry.localPath, openPath)
    let closed = false
    try {
      if (touchesOpenProject && (resolution === 'take-theirs' || (!resolution && entry.status === 'remote-newer'))) {
        if ((await closeProject({ saveIfClean: false })) === false) {
          throw new Error(t('projectSync.closeFailed', undefined, 'The project could not be closed, so nothing was synced.'))
        }
        closed = true
      } else if (touchesOpenProject) {
        const ready = await prepareProjectForSync()
        if (!ready) throw new Error(t('projectSync.saveFailed', undefined, 'The project could not be saved first, so nothing was synced.'))
      }
      const result = await api.get(entry.folder, projectsDir, resolution)
      if (!result?.ok) {
        if (closed) await openProject(openPath)
        if (result?.code === 'CONFLICT') {
          setConflict({ kind: 'get', folder: entry.folder, name: entry.name, machine: entry.machine, status: result.status, entry })
          return
        }
        throw new Error(result?.error)
      }
      await afterResult(result, { reopen: closed })
    } catch (err) {
      if (closed && !useProjectStore.getState().currentProject) await openProject(openPath)
      setMessage({ error: true, text: err?.message || String(err) })
    } finally {
      setBusy('')
    }
  }

  const resolve = (resolution) => {
    if (!conflict) return
    if (conflict.kind === 'send') void send(resolution)
    else void get(conflict.entry, resolution)
  }

  const formatTime = (iso) => {
    const date = new Date(iso)
    return Number.isNaN(date.getTime()) ? '' : date.toLocaleString()
  }

  return (
    <div className="rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3 space-y-3" data-testid="project-sync-settings">
      <div>
        <label className="text-sm text-sf-text-primary">{t('projectSync.title', undefined, 'Sync folder')}</label>
        <p className="mt-1 text-[10px] text-sf-text-muted">
          {t('projectSync.help', undefined, 'Move projects between your PCs through a folder both can reach, such as OneDrive, Dropbox or a USB drive. Nothing is overwritten without asking.')}
        </p>
        <div className="mt-2 flex gap-2">
          <div className="flex-1 min-w-0 bg-sf-dark-800 border border-sf-dark-600 rounded-sm px-3 py-2 text-xs text-sf-text-primary truncate">
            {folder || t('common.notSet', undefined, 'Not set')}
          </div>
          <button
            type="button"
            onClick={chooseFolder}
            disabled={Boolean(busy)}
            className="inline-flex items-center gap-1.5 px-3 py-2 bg-sf-dark-700 hover:bg-sf-dark-600 rounded-sm text-xs text-sf-text-secondary transition-colors shrink-0 disabled:opacity-50"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            {folder ? t('common.change', undefined, 'Change') : t('projectSync.choose', undefined, 'Choose folder')}
          </button>
        </div>
      </div>

      {folder && (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => { void send() }}
              disabled={Boolean(busy) || !openPath}
              title={openPath ? undefined : t('projectSync.openFirst', undefined, 'Open a project to send it.')}
              className="inline-flex items-center gap-1.5 rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-accent-on hover:bg-sf-accent-hover disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy === 'send' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
              {t('projectSync.send', undefined, 'Send to sync folder')}
            </button>
            <button
              type="button"
              onClick={() => { void refresh() }}
              disabled={Boolean(busy)}
              className="inline-flex items-center gap-1.5 rounded-sm bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-secondary hover:bg-sf-dark-600 disabled:opacity-50"
            >
              <RefreshCcw className="w-3.5 h-3.5" />
              {t('projectSync.refresh', undefined, 'Refresh')}
            </button>
          </div>
          {!openPath && (
            <Hint>{t('projectSync.openFirst', undefined, 'Open a project to send it.')}</Hint>
          )}

          {conflict && (
            <div className="rounded-sm border border-sf-warning/40 bg-sf-warning/10 px-3 py-3" role="alert">
              <p className="text-xs text-sf-text-primary">
                {conflict.status === 'remote-newer'
                  ? t('projectSync.remoteNewerAsk', { name: conflict.name, machine: conflict.machine || '?' }, 'The sync folder has a newer "{{name}}" from {{machine}}. Sending now would replace it.')
                  : t('projectSync.conflictAsk', { name: conflict.name, machine: conflict.machine || '?' }, '"{{name}}" changed on this PC and on {{machine}} since the last sync. Which version do you want?')}
              </p>
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                <button type="button" onClick={() => setConflict(null)} disabled={Boolean(busy)} className="rounded-sm bg-sf-dark-800 px-3 py-1.5 text-xs text-sf-text-secondary hover:bg-sf-dark-700 disabled:opacity-50">
                  {t('common.cancel', undefined, 'Cancel')}
                </button>
                <button type="button" onClick={() => resolve('keep-mine')} disabled={Boolean(busy)} className="rounded-sm bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-primary hover:bg-sf-dark-600 disabled:opacity-50">
                  {t('projectSync.keepMine', undefined, 'Keep mine')}
                </button>
                <button type="button" onClick={() => resolve('take-theirs')} disabled={Boolean(busy)} className="rounded-sm bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-primary hover:bg-sf-dark-600 disabled:opacity-50">
                  {t('projectSync.takeTheirs', undefined, 'Take theirs')}
                </button>
                <button type="button" onClick={() => resolve('keep-both')} disabled={Boolean(busy)} className="rounded-sm bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-accent-on hover:bg-sf-accent-hover disabled:opacity-50">
                  {t('projectSync.keepBoth', undefined, 'Keep both')}
                </button>
              </div>
            </div>
          )}

          {message?.text && (
            <p className={`text-[11px] ${message.error ? 'text-sf-error' : 'text-sf-text-secondary'}`}>{message.text}</p>
          )}

          <div>
            <p className="text-[11px] text-sf-text-muted mb-1">{t('projectSync.getTitle', undefined, 'Get from sync folder')}</p>
            {remote === null ? (
              <p className="text-[11px] text-sf-text-muted">{t('projectSync.unavailable', undefined, 'The sync folder could not be read.')}</p>
            ) : remote.length === 0 ? (
              <p className="text-[11px] text-sf-text-muted">{t('projectSync.empty', undefined, 'No projects in the sync folder yet.')}</p>
            ) : (
              <ul className="divide-y divide-sf-dark-800 rounded-sm border border-sf-dark-700">
                {remote.map((entry) => {
                  const [labelKey, labelFallback] = STATUS_LABELS[entry.status] || STATUS_LABELS['in-sync']
                  const canGet = entry.status === 'remote-only' || entry.status === 'remote-newer' || entry.status === 'conflict'
                  return (
                    <li key={entry.folder} className="flex items-center gap-3 px-3 py-2">
                      <div className="flex-1 min-w-0">
                        <p className="text-xs text-sf-text-primary truncate">{entry.name}</p>
                        <p className="text-[10px] text-sf-text-muted truncate">
                          {t('projectSync.fromMachine', { machine: entry.machine || '?', time: formatTime(entry.modified) }, '{{machine}} · {{time}}')}
                          {' · '}
                          <span className={entry.status === 'conflict' ? 'text-sf-warning' : undefined}>{t(labelKey, undefined, labelFallback)}</span>
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => { void get(entry) }}
                        disabled={Boolean(busy) || !canGet || !projectsDir}
                        className="inline-flex items-center gap-1.5 rounded-sm bg-sf-dark-700 px-2.5 py-1 text-[11px] text-sf-text-primary hover:bg-sf-dark-600 disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        {busy === entry.folder ? <Loader2 className="w-3 h-3 animate-spin" /> : <Download className="w-3 h-3" />}
                        {t('projectSync.get', undefined, 'Get')}
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  )
}
