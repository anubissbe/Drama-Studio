import { Suspense, lazy, useEffect, useState } from 'react'
import { useI18n } from '../i18n/I18nContext'
import {
  OPEN_CIVITAI_BROWSER_EVENT,
  isCivitaiBrowserAvailable,
  subscribeCivitaiProgress,
} from '../services/civitai'

const CivitaiBrowserModal = lazy(() => import('./civitai/CivitaiBrowserModal'))

/**
 * App-wide entry for the CivitAI browser: mounted once in <App />, opened from
 * Generate and Settings through OPEN_CIVITAI_BROWSER_EVENT. The modal itself is
 * a lazy chunk so the browser costs nothing until someone browses.
 *
 * Downloads started by the assistant (chat panel or an external MCP client)
 * have no open browser to report to, so the same progress events surface as a
 * small pill over the app: a multi-GB fetch must never be invisible.
 */
export default function CivitaiBrowserHost() {
  const { t } = useI18n()
  const [isOpen, setIsOpen] = useState(false)
  const [progress, setProgress] = useState(null)

  useEffect(() => {
    const onOpen = () => {
      if (isCivitaiBrowserAvailable()) setIsOpen(true)
    }
    window.addEventListener(OPEN_CIVITAI_BROWSER_EVENT, onOpen)
    return () => window.removeEventListener(OPEN_CIVITAI_BROWSER_EVENT, onOpen)
  }, [])

  useEffect(() => {
    if (isOpen) return undefined
    const unsubscribe = subscribeCivitaiProgress((event) => {
      if (!event) return
      setProgress({ ...event, active: event.status === 'active' })
    })
    return () => unsubscribe()
  }, [isOpen])

  // A finished or failed download stays readable for a few seconds.
  useEffect(() => {
    if (!progress || progress.active) return undefined
    const timeout = setTimeout(() => setProgress(null), 6000)
    return () => clearTimeout(timeout)
  }, [progress])

  if (isOpen) {
    return (
      <Suspense fallback={null}>
        <CivitaiBrowserModal isOpen onClose={() => setIsOpen(false)} />
      </Suspense>
    )
  }

  if (!progress) return null
  const percent = Number(progress.overallPercent)
  const barPercent = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0
  const failed = progress.level === 'error'

  return (
    <div
      className="pointer-events-none fixed bottom-6 right-6 z-40 w-72"
      role="status"
      aria-live="polite"
      data-testid="civitai-download-pill"
    >
      <div className="rounded-xl border border-sf-dark-600 bg-sf-dark-800/95 px-3 py-2 shadow-lg">
        <div className="mb-1 flex items-center justify-between gap-2 text-[11px] text-sf-text-secondary">
          <span className="truncate">{progress.message || t('civitai.downloading', undefined, 'Downloading from CivitAI…')}</span>
          <span className="shrink-0">{barPercent}%</span>
        </div>
        <div className="h-1 overflow-hidden rounded-full bg-sf-dark-600">
          <div
            className={`h-full transition-[width] duration-300 ${failed ? 'bg-amber-400' : 'bg-sf-accent'}`}
            style={{ width: `${barPercent}%` }}
          />
        </div>
      </div>
    </div>
  )
}
