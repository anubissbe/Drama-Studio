import { useEffect } from 'react'
import { useMatureContentStore } from '../stores/matureContentStore'

/**
 * The mature-content preference for a screen: `enabled`, plus `setEnabled`
 * which saves it. The first screen to ask loads it from settings.json.
 */
export function useMatureContent() {
  const enabled = useMatureContentStore((state) => state.enabled)
  const ready = useMatureContentStore((state) => state.ready)
  const acknowledged = useMatureContentStore((state) => state.acknowledged)
  const setEnabled = useMatureContentStore((state) => state.setEnabled)

  useEffect(() => {
    if (!useMatureContentStore.getState().ready) void useMatureContentStore.getState().load()
  }, [])

  return { enabled, ready, acknowledged, setEnabled }
}
