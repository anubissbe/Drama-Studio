/**
 * Scroll a track into view on the timeline, for example the "Dub (<language>)"
 * track the dubbing wizard just added below the visible tracks.
 *
 * Layout matches Timeline.jsx: video tracks first, a 20 px "Audio" spacer,
 * then the audio tracks, all inside one vertically scrolling container.
 */

export const REVEAL_TIMELINE_TRACK_EVENT = 'drama-studio-reveal-timeline-track'
export const AUDIO_SECTION_HEIGHT = 20

export function requestTimelineTrackReveal(trackId, target = globalThis.window) {
  if (!trackId || !target?.dispatchEvent || typeof CustomEvent !== 'function') return false
  target.dispatchEvent(new CustomEvent(REVEAL_TIMELINE_TRACK_EVENT, { detail: { trackId } }))
  return true
}

/**
 * The scrollTop that brings the track fully into view (top-aligned when it is
 * taller than the viewport), or null when it is already visible or unknown.
 */
export function revealTrackScrollTop({
  trackId, videoTracks = [], audioTracks = [], getTrackHeight, scrollTop = 0, clientHeight = 0,
  audioSectionHeight = AUDIO_SECTION_HEIGHT,
} = {}) {
  const heightOf = (track) => Math.max(0, Number(getTrackHeight?.(track)) || 0)
  let top = 0
  let found = null
  for (const track of videoTracks) {
    if (track?.id === trackId) { found = track; break }
    top += heightOf(track)
  }
  if (!found) {
    top += audioSectionHeight
    for (const track of audioTracks) {
      if (track?.id === trackId) { found = track; break }
      top += heightOf(track)
    }
  }
  if (!found) return null
  const bottom = top + heightOf(found)
  const viewTop = Math.max(0, Number(scrollTop) || 0)
  const viewHeight = Math.max(0, Number(clientHeight) || 0)
  if (top >= viewTop && bottom <= viewTop + viewHeight) return null
  if (top < viewTop || bottom - top >= viewHeight) return top
  return bottom - viewHeight
}
