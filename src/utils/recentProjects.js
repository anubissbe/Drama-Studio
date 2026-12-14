/**
 * Recent-project list rules. Entries are keyed by folder path: two projects
 * can share a name (a copied folder keeps the name inside project.comfystudio),
 * and both must stay in Recents. Web-mode entries have no path and fall back
 * to the name.
 */

export const RECENT_PROJECTS_LIMIT = 10

const normalizeProjectPath = (value) => String(value || '')
  .trim()
  .replace(/[\\/]+/g, '/')
  .replace(/\/+$/, '')
  .toLowerCase()

export function getRecentProjectKey(project) {
  const path = normalizeProjectPath(project?.path)
  if (path) return `path:${path}`
  return `name:${String(project?.name || '')}`
}

export function isSameRecentProject(a, b) {
  if (!a || !b) return false
  return getRecentProjectKey(a) === getRecentProjectKey(b)
}

/** Put `entry` first, dropping only the entry for the same folder. */
export function upsertRecentProject(list, entry, limit = RECENT_PROJECTS_LIMIT) {
  const rest = (Array.isArray(list) ? list : []).filter((project) => !isSameRecentProject(project, entry))
  return [entry, ...rest].slice(0, limit)
}

/** Apply `patch` to the entry for the same folder as `target`. */
export function patchRecentProject(list, target, patch) {
  return (Array.isArray(list) ? list : []).map((project) => (
    isSameRecentProject(project, target) ? { ...project, ...patch } : project
  ))
}

/**
 * Match a recent entry to a project found in the projects folder: by path
 * when the entry has one (so a copy elsewhere is not re-pointed at a
 * same-named project), by name otherwise.
 */
export function findListedProjectForRecent(listedProjects, recent) {
  const listed = Array.isArray(listedProjects) ? listedProjects : []
  if (normalizeProjectPath(recent?.path)) {
    return listed.find((project) => isSameRecentProject(project, recent)) || null
  }
  return listed.find((project) => project?.name === recent?.name) || null
}

/** User-facing reason a project folder could not be opened. */
export function describeUnavailableProjectFolder(projectPath, { exists } = {}) {
  const where = projectPath ? ` (${projectPath})` : ''
  if (exists === false) {
    return `Project folder not found${where}. It may have been moved, renamed or deleted. Remove it from Recents or open it from its new location.`
  }
  return `Project folder is not accessible${where}. Check that it is a folder you have permission to open.`
}
