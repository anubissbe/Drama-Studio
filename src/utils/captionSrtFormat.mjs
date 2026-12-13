// Pure SRT formatting for caption cues ({ start, end, text } in seconds).
// Shared by the caption transcription seam and music-video lyric timing so
// both can run in node tests without pulling in the ComfyUI client.

export function formatSecondsAsSrtTimestamp(seconds) {
  const totalMs = Math.max(0, Math.round(Number(seconds || 0) * 1000))
  const ms = totalMs % 1000
  const totalSeconds = Math.floor(totalMs / 1000)
  const ss = totalSeconds % 60
  const totalMinutes = Math.floor(totalSeconds / 60)
  const mm = totalMinutes % 60
  const hh = Math.floor(totalMinutes / 60)
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}:${String(ss).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

export function formatCaptionCuesAsSrt(cues = []) {
  if (!Array.isArray(cues) || cues.length === 0) return ''
  return cues
    .map((cue, index) => {
      const start = Number(cue?.start) || 0
      const endRaw = Number(cue?.end)
      const end = Number.isFinite(endRaw) && endRaw > start ? endRaw : start + 0.4
      const text = String(cue?.text || '')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .join('\n')
      if (!text) return null
      return [
        String(index + 1),
        `${formatSecondsAsSrtTimestamp(start)} --> ${formatSecondsAsSrtTimestamp(end)}`,
        text,
      ].join('\n')
    })
    .filter(Boolean)
    .join('\n\n')
}
