import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, Loader2, RotateCcw } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import {
  WORKFLOW_MODEL_OVERRIDES_CHANGED_EVENT,
  clearWorkflowModelOverrides,
  getWorkflowModelOverrides,
  listModelFilesForSlots,
  loadBundledWorkflowModelSlots,
  setWorkflowModelOverride,
  supportsModelOverrides,
} from '../../services/workflowModelOverrides'
import { compatibleModelFiles } from '../../utils/workflowModelSlots.mjs'

const KIND_FALLBACK_LABELS = {
  checkpoint: 'Checkpoint',
  unet: 'Diffusion model',
  lora: 'LoRA',
  clip: 'Text encoder',
}

// "Advanced: models" for a bundled local workflow: one dropdown per model
// slot, filled from the files in the user's ComfyUI folder. Collapsed by
// default; nothing is read from disk until it is opened.
export default function WorkflowModelSlots({ workflow }) {
  const { t } = useI18n()
  const workflowId = workflow?.workflowId || ''
  const enabled = supportsModelOverrides(workflow)
  const [open, setOpen] = useState(false)
  const [state, setState] = useState({ status: 'idle', slots: [], listings: {}, error: '' })
  const [overrides, setOverrides] = useState(() => (enabled ? getWorkflowModelOverrides(workflowId) : {}))

  useEffect(() => {
    setOpen(false)
    setState({ status: 'idle', slots: [], listings: {}, error: '' })
    setOverrides(enabled ? getWorkflowModelOverrides(workflowId) : {})
  }, [enabled, workflowId])

  useEffect(() => {
    if (!enabled) return undefined
    const refresh = () => setOverrides(getWorkflowModelOverrides(workflowId))
    window.addEventListener(WORKFLOW_MODEL_OVERRIDES_CHANGED_EVENT, refresh)
    return () => window.removeEventListener(WORKFLOW_MODEL_OVERRIDES_CHANGED_EVENT, refresh)
  }, [enabled, workflowId])

  const load = useCallback(async () => {
    setState((prev) => ({ ...prev, status: 'loading', error: '' }))
    try {
      const slots = await loadBundledWorkflowModelSlots(workflowId)
      if (slots.length === 0) {
        setState({ status: 'ready', slots, listings: {}, error: '' })
        return
      }
      const listing = await listModelFilesForSlots(slots)
      setState({
        status: listing.success ? 'ready' : (listing.error === 'no-root' || listing.error === 'no-desktop' ? 'no-root' : 'error'),
        slots,
        listings: listing.listings || {},
        error: listing.success ? '' : String(listing.error || ''),
      })
    } catch (error) {
      setState({ status: 'error', slots: [], listings: {}, error: error?.message || String(error) })
    }
  }, [workflowId])

  useEffect(() => {
    if (open && state.status === 'idle') void load()
  }, [open, state.status, load])

  if (!enabled) return null

  const changedCount = Object.keys(overrides).filter((key) => state.slots.length === 0 || state.slots.some((slot) => slot.key === key)).length

  return (
    <div className="mt-4 rounded-lg border border-sf-dark-700 bg-sf-dark-800/40">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-[11px] font-medium text-sf-text-secondary transition-colors hover:text-sf-text-primary"
      >
        <span className="flex items-center gap-2">
          {t('generate.modelSlots.title', undefined, 'Advanced: models')}
          {changedCount > 0 && (
            <span className="rounded-full bg-sf-accent/15 px-1.5 py-0.5 text-[10px] font-semibold text-sf-accent">
              {t('generate.modelSlots.changedCount', { count: changedCount }, `${changedCount} changed`)}
            </span>
          )}
        </span>
        <ChevronDown className={`h-3.5 w-3.5 transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="space-y-2 border-t border-sf-dark-700 px-3 pb-3 pt-2">
          <p className="text-[10px] leading-relaxed text-sf-text-muted">
            {t('generate.modelSlots.intro')}
          </p>

          {state.status === 'loading' && (
            <div className="flex items-center gap-2 text-[11px] text-sf-text-muted" role="status">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              {t('generate.modelSlots.loading')}
            </div>
          )}

          {state.status === 'no-root' && (
            <div className="rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 p-2 text-[11px] text-sf-text-secondary">
              {t('generate.modelSlots.noRoot')}
            </div>
          )}

          {state.status === 'error' && (
            <div className="rounded-lg border border-sf-error/30 bg-sf-error/10 p-2 text-[11px] text-sf-error" role="alert">
              {t('generate.modelSlots.loadError', { error: state.error })}
            </div>
          )}

          {state.status === 'ready' && state.slots.length === 0 && (
            <div className="text-[11px] text-sf-text-muted">{t('generate.modelSlots.noSlots')}</div>
          )}

          {(state.status === 'ready' || state.status === 'no-root') && state.slots.map((slot) => {
            const files = compatibleModelFiles(state.listings[slot.folder], slot)
            const current = overrides[slot.key] || ''
            const currentMissing = current && !files.some((file) => file.toLowerCase() === current.toLowerCase())
            const kindLabel = t(`generate.modelSlots.kinds.${slot.kind}`, undefined, KIND_FALLBACK_LABELS[slot.kind])
            const selectId = `model-slot-${workflowId}-${slot.key}`
            return (
              <div key={slot.key}>
                <label htmlFor={selectId} className="mb-1 block text-[10px] font-semibold uppercase tracking-[0.12em] text-sf-text-muted">
                  {kindLabel}
                  {slot.title ? <span className="ml-1 normal-case tracking-normal text-sf-text-muted/80">· {slot.title}</span> : null}
                </label>
                <select
                  id={selectId}
                  value={current}
                  onChange={(event) => setWorkflowModelOverride(workflowId, slot.key, event.target.value)}
                  className="w-full rounded-lg border border-sf-dark-700 bg-sf-dark-800 px-3 py-2 text-xs text-sf-text-primary outline-hidden transition-colors focus:border-sf-accent"
                >
                  <option value="">
                    {t('generate.modelSlots.defaultOption', { name: slot.defaultValue })}
                  </option>
                  {currentMissing && (
                    <option value={current}>
                      {t('generate.modelSlots.notOnDisk', { name: current })}
                    </option>
                  )}
                  {files
                    .filter((file) => file !== slot.defaultValue)
                    .map((file) => (
                      <option key={file} value={file}>{file}</option>
                    ))}
                </select>
              </div>
            )
          })}

          {state.slots.length > 0 && (
            <div className="flex items-center justify-between gap-2 pt-1">
              <span className="text-[10px] text-sf-text-muted">{t('generate.modelSlots.localOnly')}</span>
              {changedCount > 0 && (
                <button
                  type="button"
                  onClick={() => clearWorkflowModelOverrides(workflowId)}
                  className="inline-flex shrink-0 items-center gap-1 rounded-sm px-2 py-1 text-[10px] text-sf-text-muted transition-colors hover:text-sf-text-primary"
                >
                  <RotateCcw className="h-3 w-3" />
                  {t('generate.modelSlots.reset')}
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
