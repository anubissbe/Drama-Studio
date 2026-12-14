/**
 * State of Settings › Projects & Storage › Sync folder that must outlive the
 * panel. Get or Take theirs on the open project closes and reopens it, which
 * unmounts the whole editor (and the Settings modal in it) and mounts a fresh
 * panel; component state set after the reopen would be lost, so the result
 * message ("Updated … kept as a backup") never showed.
 */
import { create } from 'zustand'

const useProjectSyncPanelStore = create((set, get) => ({
  // '' | 'send' | <sync folder name>: what is running.
  busy: '',
  // { text, error? } | null
  message: null,
  // { kind: 'send' | 'get', folder?, name, machine, status, entry? } | null
  conflict: null,
  setBusy: (busy) => set({ busy: busy || '' }),
  setMessage: (message) => set({ message: message || null }),
  setConflict: (conflict) => set({ conflict: conflict || null }),
  /** A panel unmounting: forget old results, unless a sync is still running (it remounts the panel). */
  releasePanel: () => {
    if (get().busy) return
    set({ message: null, conflict: null })
  },
}))

export default useProjectSyncPanelStore
