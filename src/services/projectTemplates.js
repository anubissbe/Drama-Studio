/**
 * Project templates on disk: <userData>/project-templates/<slug>/
 *   project.json   the cleaned project document (no absolute paths)
 *   template.json  { name, description, created, appVersion, thumbnail? }
 *   assets/...     only when the template was saved with its media
 *
 * What goes into a template, and how a new project is made from one, is
 * decided by the pure module src/utils/projectTemplates.mjs. This file only
 * moves files through the desktop bridge (window.electronAPI).
 */
import {
  isElectron,
  loadProject,
  saveProject,
  remapDuplicatedProjectPaths,
} from './fileSystem'
import {
  TEMPLATE_META_FILENAME,
  TEMPLATE_PROJECT_FILENAME,
  TEMPLATE_THUMBNAIL_FILENAME,
  TEMPLATES_DIRNAME,
  buildTemplateMeta,
  buildTemplateProject,
  cleanTemplateDescription,
  cleanTemplateName,
  instantiateTemplateProject,
  isValidProjectName,
  isValidTemplateSlug,
  normalizeTemplateMeta,
  uniqueTemplateSlug,
} from '../utils/projectTemplates.mjs'

// Folders every new project gets (same as createProjectFolder).
const PROJECT_SUBFOLDERS = [['assets'], ['assets', 'video'], ['assets', 'audio'], ['assets', 'images'], ['renders'], ['autosave'], ['cache']]

const api = () => {
  const electronAPI = globalThis.window?.electronAPI
  if (!isElectron() || !electronAPI) {
    throw new Error('Project templates are only available in the desktop app.')
  }
  return electronAPI
}

const ensureOk = (result, fallback) => {
  if (!result?.success) throw new Error(result?.error || fallback)
  return result
}

const readJson = async (filePath) => {
  const electron = api()
  if (!(await electron.exists(filePath))) return null
  const result = await electron.readFile(filePath, { encoding: 'utf8' })
  if (!result?.success) return null
  try {
    return JSON.parse(String(result.data || '').trim() || 'null')
  } catch {
    return null
  }
}

const writeJson = async (filePath, value) => {
  ensureOk(await api().writeFile(filePath, JSON.stringify(value, null, 2)), 'Could not write the template file.')
}

/** <userData>/project-templates, created on first use. */
export const getTemplatesRoot = async () => {
  const electron = api()
  const userData = await electron.getAppPath('userData')
  if (!userData) throw new Error('The app data folder is not available.')
  const root = await electron.pathJoin(userData, TEMPLATES_DIRNAME)
  await electron.createDirectory(root)
  return root
}

const templateDirFor = async (templateId) => {
  if (!isValidTemplateSlug(templateId)) throw new Error('That template could not be found.')
  const root = await getTemplatesRoot()
  return api().pathJoin(root, templateId)
}

/**
 * Saved templates, newest first. A folder with a project.json but no (or an
 * older) template.json still lists.
 */
export const listProjectTemplates = async () => {
  const electron = api()
  const root = await getTemplatesRoot()
  const listing = await electron.listDirectory(root, { includeStats: true })
  if (!listing?.success) return []
  const templates = []
  for (const entry of listing.items || []) {
    if (!entry?.isDirectory || !isValidTemplateSlug(entry.name)) continue
    const dir = await electron.pathJoin(root, entry.name)
    if (!(await electron.exists(await electron.pathJoin(dir, TEMPLATE_PROJECT_FILENAME)))) continue
    const raw = await readJson(await electron.pathJoin(dir, TEMPLATE_META_FILENAME))
    const meta = normalizeTemplateMeta(raw, { id: entry.name, fallbackName: entry.name })
    if (!meta.created) meta.created = entry.created || entry.modified || null
    templates.push({ ...meta, path: dir })
  }
  templates.sort((a, b) => String(b.created || '').localeCompare(String(a.created || '')) || a.name.localeCompare(b.name))
  return templates
}

/**
 * Save the project folder `projectDir` (already saved to disk) as a template.
 * @returns {Promise<object>} the new template's metadata (with id and path)
 */
export const saveProjectFolderAsTemplate = async (projectDir, { name, description = '', includeMedia = false, appVersion = '' } = {}) => {
  const electron = api()
  if (!projectDir || typeof projectDir !== 'string') throw new Error('This project does not have a folder path available.')
  const templateName = cleanTemplateName(name)
  if (!templateName) throw new Error('Give the template a name.')

  const projectData = await loadProject(projectDir)
  const { project, mediaFiles } = buildTemplateProject(projectData, { projectDir, includeMedia })

  const root = await getTemplatesRoot()
  const listing = await electron.listDirectory(root, {})
  const taken = (listing?.items || []).map((item) => item.name)
  const id = uniqueTemplateSlug(templateName, taken)
  const templateDir = await electron.pathJoin(root, id)
  ensureOk(await electron.createDirectory(templateDir), 'Could not create the template folder.')

  try {
    const copiedMedia = []
    for (const relativePath of mediaFiles) {
      const parts = relativePath.split('/')
      const from = await electron.pathJoin(projectDir, ...parts)
      if (!(await electron.exists(from))) continue
      const to = await electron.pathJoin(templateDir, ...parts)
      ensureOk(await electron.copyFile(from, to), `Could not copy ${relativePath}.`)
      copiedMedia.push(relativePath)
    }

    let thumbnail = null
    if (includeMedia && project.thumbnail) {
      const from = await electron.pathJoin(projectDir, ...project.thumbnail.split('/'))
      if (await electron.exists(from)) {
        const to = await electron.pathJoin(templateDir, TEMPLATE_THUMBNAIL_FILENAME)
        const copied = await electron.copyFile(from, to)
        if (copied?.success) thumbnail = TEMPLATE_THUMBNAIL_FILENAME
      }
    }
    project.thumbnail = thumbnail

    const meta = buildTemplateMeta({
      name: templateName,
      description,
      appVersion,
      thumbnail,
      settings: project.settings,
      includesMedia: includeMedia,
    })
    await writeJson(await electron.pathJoin(templateDir, TEMPLATE_PROJECT_FILENAME), project)
    await writeJson(await electron.pathJoin(templateDir, TEMPLATE_META_FILENAME), meta)
    return { ...normalizeTemplateMeta(meta, { id }), path: templateDir, copiedMedia }
  } catch (error) {
    try { await electron.deleteDirectory(templateDir, { recursive: true }) } catch { /* keep the first error */ }
    throw error
  }
}

/**
 * Create a new project folder in `baseDir` from a template and write its
 * project file. The template folder is not changed.
 * @returns {Promise<{ path: string, name: string, projectData: object }>}
 */
export const createProjectFromTemplate = async (templateId, baseDir, projectName, { now = new Date() } = {}) => {
  const electron = api()
  const name = String(projectName || '').trim()
  if (!isValidProjectName(name)) throw new Error('Choose a project name without < > : " / \\ | ? *')
  if (!baseDir || typeof baseDir !== 'string') throw new Error('No projects location set. Please select a projects folder first.')

  const templateDir = await templateDirFor(templateId)
  const templateProject = await readJson(await electron.pathJoin(templateDir, TEMPLATE_PROJECT_FILENAME))
  if (!templateProject || typeof templateProject !== 'object') throw new Error('This template is damaged or missing its project file.')
  const meta = normalizeTemplateMeta(await readJson(await electron.pathJoin(templateDir, TEMPLATE_META_FILENAME)), { id: templateId, fallbackName: templateId })

  const projectPath = await electron.pathJoin(baseDir, name)
  if (await electron.exists(projectPath)) throw new Error(`A folder named "${name}" already exists in your projects folder.`)

  // Same route as Duplicate project: copy the folder, then rewrite the
  // project document for its new home.
  ensureOk(await electron.copyDirectory(templateDir, projectPath), 'Could not create the project folder.')
  try {
    await electron.deleteFile(await electron.pathJoin(projectPath, TEMPLATE_PROJECT_FILENAME))
    await electron.deleteFile(await electron.pathJoin(projectPath, TEMPLATE_META_FILENAME))
    for (const parts of PROJECT_SUBFOLDERS) {
      await electron.createDirectory(await electron.pathJoin(projectPath, ...parts))
    }
    const instantiated = instantiateTemplateProject(templateProject, { name, now, template: meta })
    const projectData = remapDuplicatedProjectPaths(instantiated, templateDir, projectPath)
    await saveProject(projectPath, projectData)
    return { path: projectPath, name, projectData }
  } catch (error) {
    try { await electron.deleteDirectory(projectPath, { recursive: true }) } catch { /* keep the first error */ }
    throw error
  }
}

export const renameProjectTemplate = async (templateId, { name, description } = {}) => {
  const electron = api()
  const templateDir = await templateDirFor(templateId)
  const metaPath = await electron.pathJoin(templateDir, TEMPLATE_META_FILENAME)
  if (!(await electron.exists(await electron.pathJoin(templateDir, TEMPLATE_PROJECT_FILENAME)))) {
    throw new Error('That template could not be found.')
  }
  const raw = (await readJson(metaPath)) || {}
  const nextName = cleanTemplateName(name)
  if (!nextName) throw new Error('Give the template a name.')
  const next = { ...raw, name: nextName }
  if (description !== undefined) next.description = cleanTemplateDescription(description)
  await writeJson(metaPath, next)
  return { ...normalizeTemplateMeta(next, { id: templateId }), path: templateDir }
}

export const deleteProjectTemplate = async (templateId) => {
  const electron = api()
  const templateDir = await templateDirFor(templateId)
  if (!(await electron.exists(templateDir))) return true
  ensureOk(await electron.deleteDirectory(templateDir, { recursive: true }), 'Could not delete the template.')
  return true
}
