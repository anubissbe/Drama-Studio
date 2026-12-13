import { create } from 'zustand'
import { DEFAULT_MIN_SHOT_SECONDS, DEFAULT_SHOT_SENSITIVITY } from '../utils/shotDetection.mjs'

/**
 * Which media the "Detect shots" dialog is open for. `clipId` is set when it
 * was opened from a timeline clip; from the media bin only `assetId` is set.
 * The sensitivity and minimum shot length are remembered for the session.
 */
export const useShotDetectionStore = create((set) => ({
  request: null,
  sensitivity: DEFAULT_SHOT_SENSITIVITY,
  minShotSeconds: DEFAULT_MIN_SHOT_SECONDS,
  openShotDetection: ({ assetId, clipId = null } = {}) => {
    if (!assetId) return
    set({ request: { assetId, clipId } })
  },
  closeShotDetection: () => set({ request: null }),
  setSensitivity: (value) => set({ sensitivity: Math.max(0, Math.min(100, Number(value) || 0)) }),
  setMinShotSeconds: (value) => set({ minShotSeconds: Math.max(0, Math.min(10, Number(value) || 0)) }),
}))

export default useShotDetectionStore
