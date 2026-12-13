import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, AudioLines, Check, Loader2, X } from 'lucide-react'

function describeMove(deltaSeconds) {
  const amount = Math.abs(deltaSeconds)
  if (amount < 0.0005) return 'already in sync'
  return `moves ${amount.toFixed(2)} s ${deltaSeconds > 0 ? 'later' : 'earlier'}`
}

/**
 * "Sync by sound" dialog. Shows progress while the clips' sound is compared,
 * then one row per clip: how far it moves and whether we are sure. Unsure
 * clips are not moved unless the creator ticks them; they can nudge instead.
 */
export default function AudioSyncDialog({ session, onApply, onNudge, onClose }) {
  const rows = useMemo(() => session?.rows || [], [session?.rows])
  const [accepted, setAccepted] = useState(() => new Set())
  const [muteCameraAudio, setMuteCameraAudio] = useState(true)
  const [linkClips, setLinkClips] = useState(false)

  useEffect(() => {
    setAccepted(new Set(rows.filter((row) => row.status === 'match').map((row) => row.key)))
  }, [rows])

  useEffect(() => {
    if (!session) return undefined
    const onKey = (event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose() } }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [session, onClose])

  if (!session) return null
  const analyzing = session.phase === 'analyzing'
  const hasSeparateAudio = Boolean(session.hasSeparateAudio)
  const unsureCount = rows.filter((row) => row.status === 'unsure').length
  const toggle = (key) => setAccepted((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  return (
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-black/55"
      onMouseDown={(event) => { if (event.target === event.currentTarget && !analyzing) onClose() }}
    >
      <div role="dialog" aria-modal="true" aria-labelledby="audio-sync-title" data-testid="audio-sync-dialog"
        className="w-full max-w-md rounded-lg border border-sf-dark-600 bg-sf-dark-800 shadow-2xl">
        <div className="flex items-start gap-2 border-b border-sf-dark-700 px-4 py-3">
          <AudioLines className="mt-0.5 h-4 w-4 text-sf-accent" />
          <div className="min-w-0 flex-1">
            <h3 id="audio-sync-title" className="text-sm font-medium text-sf-text-primary">Sync by sound</h3>
            <p className="mt-1 text-xs text-sf-text-muted">
              {session.referenceName ? <>Lining up with <span className="text-sf-text-secondary">{session.referenceName}</span>.</> : 'Lining up the selected clips.'}
            </p>
          </div>
          <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 text-sf-text-muted hover:bg-sf-dark-700 hover:text-sf-text-primary">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-3 px-4 py-3">
          {analyzing && (
            <div className="flex items-center gap-2 text-xs text-sf-text-secondary" role="status">
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
              Listening to {rows.length || session.clipCount || 'the'} clips… this can take a moment for long takes.
            </div>
          )}

          {session.phase === 'error' && (
            <p role="alert" className="text-xs text-sf-error">{session.error}</p>
          )}

          {session.phase === 'review' && (
            <>
              <ul className="space-y-1.5">
                {rows.map((row) => (
                  <li key={row.key} className="rounded border border-sf-dark-700 bg-sf-dark-900 px-2.5 py-2">
                    <div className="flex items-center gap-2">
                      {row.status === 'error' ? (
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-sf-error" />
                      ) : (
                        <input
                          type="checkbox"
                          aria-label={`Move ${row.name}`}
                          checked={accepted.has(row.key)}
                          onChange={() => toggle(row.key)}
                          className="h-3.5 w-3.5 shrink-0 accent-sf-accent"
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate text-xs text-sf-text-primary" title={row.name}>{row.name}</span>
                      {row.status === 'match' && (
                        <span className="flex items-center gap-1 text-[11px] text-sf-text-secondary">
                          <Check className="h-3 w-3 text-sf-accent" />{describeMove(row.deltaSeconds)}
                        </span>
                      )}
                      {row.status === 'unsure' && (
                        <span className="text-[11px] text-sf-warning">not sure</span>
                      )}
                    </div>
                    {row.status === 'unsure' && (
                      <div className="mt-1.5 flex items-center gap-2 pl-5">
                        <p className="flex-1 text-[11px] text-sf-text-muted">
                          Best guess: {describeMove(row.deltaSeconds)}. Check by ear, or nudge it by hand.
                        </p>
                        <button type="button" onClick={() => onNudge(row)}
                          className="rounded bg-sf-dark-700 px-2 py-1 text-[11px] text-sf-text-secondary hover:bg-sf-dark-600">
                          Nudge…
                        </button>
                      </div>
                    )}
                    {row.status === 'error' && (
                      <p className="mt-1 pl-5 text-[11px] text-sf-text-muted">{row.error}</p>
                    )}
                  </li>
                ))}
              </ul>

              {unsureCount > 0 && (
                <p className="flex items-start gap-1.5 text-[11px] text-sf-warning">
                  <AlertTriangle className="mt-px h-3 w-3 shrink-0" />
                  {unsureCount === 1 ? 'One clip' : `${unsureCount} clips`} did not match clearly and will stay put unless you tick {unsureCount === 1 ? 'it' : 'them'}.
                </p>
              )}

              {session.skipped?.length > 0 && (
                <p className="text-[11px] text-sf-text-muted">
                  Skipped: {session.skipped.map((entry) => `${entry.name} (${entry.reason})`).join(', ')}.
                </p>
              )}

              <div className="space-y-1.5 border-t border-sf-dark-700 pt-2">
                {hasSeparateAudio && (
                  <label className="flex items-center gap-2 text-xs text-sf-text-secondary">
                    <input type="checkbox" checked={muteCameraAudio} onChange={(event) => setMuteCameraAudio(event.target.checked)} className="h-3.5 w-3.5 accent-sf-accent" />
                    Mute the camera sound (keep the separate recording)
                  </label>
                )}
                <label className="flex items-center gap-2 text-xs text-sf-text-secondary">
                  <input type="checkbox" checked={linkClips} onChange={(event) => setLinkClips(event.target.checked)} className="h-3.5 w-3.5 accent-sf-accent" />
                  Link the synced clips so they move together
                </label>
              </div>
            </>
          )}
        </div>

        <div className="flex items-center justify-end gap-2 border-t border-sf-dark-700 px-4 py-3">
          <button type="button" onClick={onClose}
            className="rounded bg-sf-dark-700 px-3 py-1.5 text-xs text-sf-text-secondary transition-colors hover:bg-sf-dark-600">
            Cancel
          </button>
          {session.phase === 'review' && (
            <button type="button" data-testid="audio-sync-apply"
              disabled={accepted.size === 0}
              onClick={() => onApply({ acceptedKeys: accepted, muteCameraAudio: hasSeparateAudio && muteCameraAudio, linkClips })}
              className="rounded bg-sf-accent px-3 py-1.5 text-xs font-medium text-sf-dark-950 transition-colors hover:bg-sf-accent/90 disabled:cursor-default disabled:opacity-50">
              Line up
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
