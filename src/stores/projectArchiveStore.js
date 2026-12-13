/** Archive project dialog: opened from a Welcome screen project card, the Drama Studio menu and Ctrl+Shift+P. */
import { create } from 'zustand'
import { archiveTargetFrom } from '../utils/projectArchive.mjs'
import useProjectStore from './projectStore'

const useProjectArchiveStore = create((set) => ({
  // { name, path } of the project being archived, or null when closed.
  target: null,
  openArchive: (target) => set({ target }),
  closeArchive: () => set({ target: null }),
}))

/** Open the dialog for a recent-project entry ({ name, path }). Returns false when it has no folder. */
export const openProjectArchive = (project) => {
  const target = archiveTargetFrom(project)
  if (!target) return false
  useProjectArchiveStore.getState().openArchive(target)
  return true
}

/** Open the dialog for the project open in the editor. */
export const openCurrentProjectArchive = () => {
  const { currentProject, currentProjectHandle } = useProjectStore.getState()
  const handlePath = typeof currentProjectHandle === 'string' ? currentProjectHandle : ''
  const target = archiveTargetFrom({ name: currentProject?.name, path: handlePath })
  if (!target) return false
  useProjectArchiveStore.getState().openArchive(target)
  return true
}

export default useProjectArchiveStore
