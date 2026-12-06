import { create } from 'zustand'
import {
  MATURE_CONTENT_CHANGED_EVENT,
  acknowledgeMatureContent,
  hasAcknowledgedMatureContent,
  readMatureContentEnabled,
  writeMatureContentEnabled,
} from '../services/matureContent'

/**
 * The mature-content preference as React state, so Settings, the CivitAI
 * browser, Idea Pad, Motion Studio and Generate all follow one toggle without
 * each of them reading settings.json on their own.
 */
export const useMatureContentStore = create((set, get) => ({
  enabled: false,
  ready: false,
  acknowledged: false,

  load: async () => {
    const enabled = await readMatureContentEnabled()
    set({ enabled, ready: true, acknowledged: hasAcknowledgedMatureContent() })
    return enabled
  },

  /** `confirmed` records the 18+ acknowledgement that was just shown. */
  setEnabled: async (next, { confirmed = false } = {}) => {
    if (next === true && confirmed) {
      acknowledgeMatureContent()
      set({ acknowledged: true })
    }
    set({ enabled: next === true })
    const saved = await writeMatureContentEnabled(next === true)
    if (saved !== (next === true)) set({ enabled: saved })
    return saved
  },

  /** Re-read after another surface changed the setting. */
  sync: async () => {
    const enabled = await readMatureContentEnabled()
    if (enabled !== get().enabled) set({ enabled })
    return enabled
  },
}))

/** Subscribe once per window: any write keeps other surfaces honest. */
if (typeof window !== 'undefined') {
  window.addEventListener(MATURE_CONTENT_CHANGED_EVENT, (event) => {
    const next = event?.detail?.enabled
    if (typeof next === 'boolean' && next !== useMatureContentStore.getState().enabled) {
      useMatureContentStore.setState({ enabled: next })
    }
  })
}
