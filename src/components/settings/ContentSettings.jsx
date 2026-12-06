import { useState } from 'react'
import { AlertTriangle, CheckCircle2, Lock } from 'lucide-react'
import { useI18n } from '../../i18n/I18nContext'
import { useMatureContent } from '../../hooks/useMatureContent'

/**
 * Settings › Content: the one opt-in switch for mature content, and the honest
 * account of what it changes (CivitAI results, Idea Pad suggestions, the Motion
 * Studio adult recipe, 18+ badges in Generate). Off by default; turning it on
 * asks once whether the user is an adult.
 */
export default function ContentSettings() {
  const { t } = useI18n()
  const { enabled, acknowledged, setEnabled } = useMatureContent()
  const [confirming, setConfirming] = useState(false)

  const toggle = () => {
    if (enabled) {
      setConfirming(false)
      void setEnabled(false)
      return
    }
    if (acknowledged) {
      void setEnabled(true)
      return
    }
    setConfirming(true)
  }

  const rows = [
    t('settings.content.affectsCivitai', undefined, 'CivitAI: mature models, LoRAs and workflows appear in the browser and in the assistant\'s CivitAI tools.'),
    t('settings.content.affectsIdeaPad', undefined, 'Idea Pad: the AI collaborator may suggest adult themes for your story.'),
    t('settings.content.affectsMotion', undefined, 'Motion Studio: the 18+ Adult drama recipe becomes available.'),
    t('settings.content.affectsGenerate', undefined, 'Generate: workflows you can run with your own mature models are badged 18+.'),
  ]

  return (
    <div className="space-y-4" data-testid="content-settings">
      <div className="flex items-center justify-between rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3">
        <div className="min-w-0 pr-3">
          <label htmlFor="mature-content-toggle" className="text-sm text-sf-text-primary">
            {t('settings.content.label', undefined, 'Mature content (18+)')}
          </label>
          <p className="mt-0.5 text-[11px] text-sf-text-muted">
            {t('settings.content.help', undefined, 'Off by default. Nothing mature is hidden from files you already have; Drama Studio simply stops offering it. Your own CivitAI account settings and region still apply.')}
          </p>
        </div>
        <button
          id="mature-content-toggle"
          type="button"
          role="switch"
          aria-checked={enabled}
          data-testid="mature-content-toggle"
          onClick={toggle}
          className={`h-5 w-10 shrink-0 rounded-full transition-colors ${enabled ? 'bg-sf-accent' : 'bg-sf-dark-600'}`}
        >
          <span className={`block h-4 w-4 rounded-full bg-white transition-transform ${enabled ? 'translate-x-5' : 'translate-x-0.5'}`} />
        </button>
      </div>

      {confirming && !enabled && (
        <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-3" role="alertdialog" aria-labelledby="mature-content-confirm-title">
          <p id="mature-content-confirm-title" className="flex items-center gap-1.5 text-sm font-medium text-amber-100">
            <AlertTriangle className="h-3.5 w-3.5" />
            {t('settings.content.confirmTitle', undefined, 'Turn on mature content?')}
          </p>
          <p className="mt-1 text-[11px] text-amber-100/80">
            {t('settings.content.confirmBody', undefined, 'This is an 18+ setting. Drama Studio will offer adult themes, mature CivitAI results and an adult Motion Studio recipe. Only adults who agree to see that material should turn it on, and you are responsible for what you make and share. Adult content involving minors is never allowed.')}
          </p>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="mature-content-confirm"
              onClick={() => { setConfirming(false); void setEnabled(true, { confirmed: true }) }}
              className="inline-flex items-center gap-1.5 rounded bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-dark-950 transition-colors hover:bg-sf-accent-hover"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              {t('settings.content.confirmAction', undefined, 'I am 18 or older — turn it on')}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              className="rounded bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:bg-sf-dark-600"
            >
              {t('common.cancel', undefined, 'Cancel')}
            </button>
          </div>
        </div>
      )}

      <div className="rounded-lg border border-sf-dark-700 bg-sf-dark-900/60 px-3 py-3">
        <p className="text-xs font-medium text-sf-text-primary">
          {t('settings.content.affectsTitle', undefined, 'What it changes')}
        </p>
        <ul className="mt-1.5 space-y-1">
          {rows.map((row) => (
            <li key={row} className={`flex items-start gap-1.5 text-[11px] ${enabled ? 'text-sf-text-secondary' : 'text-sf-text-muted'}`}>
              <span className={`mt-1 h-1 w-1 shrink-0 rounded-full ${enabled ? 'bg-sf-accent' : 'bg-sf-dark-500'}`} />
              {row}
            </li>
          ))}
        </ul>
      </div>

      <p className="flex items-start gap-1.5 text-[11px] text-sf-text-muted">
        <Lock className="mt-0.5 h-3 w-3 shrink-0" />
        {t('settings.content.localNote', undefined, 'This preference is stored on this computer only. Downloads still use your own CivitAI account, and Drama Studio does not host or redistribute models.')}
      </p>
    </div>
  )
}
