/**
 * Small pure helpers for the Archive project dialog (the archiving itself
 * runs in Electron main: electron/projectArchive.cjs).
 */

export const ARCHIVE_FORMATS = ['zip', 'folder']

/** "512 KB", "12.4 MB", "3.1 GB": archive sizes, which are often small. */
export function formatArchiveSize(bytes) {
  const value = Number(bytes)
  if (!Number.isFinite(value) || value < 0) return '—'
  if (value < 1024) return `${Math.round(value)} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let size = value / 1024
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  const digits = size >= 100 || unit === 0 ? 0 : 1
  return `${size.toFixed(digits).replace(/\.0$/, '')} ${units[unit]}`
}

/** Whole percent 0..100 from a project:archive:progress event. */
export function archiveProgressPercent(progress) {
  const total = Number(progress?.totalBytes)
  const done = Number(progress?.processedBytes)
  if (progress?.phase === 'done') return 100
  if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(done) || done <= 0) return 0
  return Math.max(0, Math.min(99, Math.floor((done / total) * 100)))
}

/** Up to `max` missing file names plus how many more there are. */
export function listMissingNames(missing = [], totalCount = null, max = 5) {
  const names = (Array.isArray(missing) ? missing : [])
    .map((item) => String(item?.name || item?.path || '').trim())
    .filter(Boolean)
  const total = Number.isFinite(Number(totalCount)) && Number(totalCount) > 0 ? Number(totalCount) : names.length
  const shown = names.slice(0, max)
  return { shown, more: Math.max(0, total - shown.length) }
}

/** The project the dialog should archive, from a recent-project card or the open project. */
export function archiveTargetFrom(project, fallbackPath = '') {
  const projectPath = typeof project?.path === 'string' && project.path.trim()
    ? project.path.trim()
    : (typeof fallbackPath === 'string' ? fallbackPath.trim() : '')
  if (!projectPath) return null
  return { name: String(project?.name || '').trim() || projectPath.split(/[\\/]/).filter(Boolean).pop() || 'Project', path: projectPath }
}
