/**
 * "Save as template" dialog: opened from the Drama Studio menu, Ctrl+Shift+P
 * and the Welcome screen project cards. `project` is a recent-project entry
 * ({ name, path }) or null for the open project.
 */
import { create } from 'zustand'

const useProjectTemplateStore = create((set) => ({
  saveDialog: null, // { project: object|null } while open
  openSaveTemplate: (project = null) => set({ saveDialog: { project: project || null } }),
  closeSaveTemplate: () => set({ saveDialog: null }),
}))

export const openSaveProjectTemplate = (project = null) => useProjectTemplateStore.getState().openSaveTemplate(project)

export default useProjectTemplateStore
