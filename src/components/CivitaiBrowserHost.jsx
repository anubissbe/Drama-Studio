import { Suspense, lazy, useEffect, useState } from 'react'
import { OPEN_CIVITAI_BROWSER_EVENT, isCivitaiBrowserAvailable } from '../services/civitai'

const CivitaiBrowserModal = lazy(() => import('./civitai/CivitaiBrowserModal'))

/**
 * App-wide entry for the CivitAI browser: mounted once in <App />, opened from
 * Generate and Settings through OPEN_CIVITAI_BROWSER_EVENT. The modal itself is
 * a lazy chunk so the browser costs nothing until someone browses.
 */
export default function CivitaiBrowserHost() {
  const [isOpen, setIsOpen] = useState(false)

  useEffect(() => {
    const onOpen = () => {
      if (isCivitaiBrowserAvailable()) setIsOpen(true)
    }
    window.addEventListener(OPEN_CIVITAI_BROWSER_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_CIVITAI_BROWSER_EVENT, onOpen)
  }, [])

  if (!isOpen) return null
  return (
    <Suspense fallback={null}>
      <CivitaiBrowserModal isOpen onClose={() => setIsOpen(false)} />
    </Suspense>
  )
}
