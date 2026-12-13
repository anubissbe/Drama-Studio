import { create } from 'zustand'
import {
  isCivitaiFavorite,
  readCivitaiFavorites,
  toggleCivitaiFavorite,
  writeCivitaiFavorites,
} from '../utils/civitaiFavorites.mjs'

const settingsApi = () => globalThis.window?.electronAPI || null
let loading = null

/**
 * Local CivitAI favorites as React state. Saved in settings.json, so they need
 * no CivitAI account and survive restarts; the first screen to ask loads them.
 */
export const useCivitaiFavoritesStore = create((set, get) => ({
  favorites: [],
  ready: false,

  // One read shared by every caller, so a late read never overwrites a toggle.
  load: () => {
    if (!loading) {
      loading = readCivitaiFavorites(settingsApi()).then((favorites) => {
        set({ favorites, ready: true })
        return favorites
      })
    }
    return loading
  },

  isFavorite: (id) => isCivitaiFavorite(get().favorites, id),

  /** Optimistic: the heart flips at once and rolls back if the save fails. */
  toggle: async (model) => {
    // Never write before the saved list is in, or an early click would replace it.
    if (!get().ready) await get().load()
    const previous = get().favorites
    const next = toggleCivitaiFavorite(previous, model)
    set({ favorites: next })
    const saved = await writeCivitaiFavorites(settingsApi(), next)
    if (!saved && get().favorites === next) set({ favorites: previous })
    return saved
  },
}))
