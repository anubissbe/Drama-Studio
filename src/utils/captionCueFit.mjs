// Keep timeline captions inside the program they were transcribed from.
//
// Whisper decodes in 30 s windows and can stamp the last words of a timeline
// mix past the end of the audio (seen: "Thanks for watching." at 28.6-29.25 s
// on a 27.9 s mix). A cue there is impossible: nothing plays after the
// program ends. Left alone, generate_captions sizes the captions clip to the
// last cue, so the timeline grows by a stretch of black with a caption on it,
// and Motion Studio's cut check reports dead air that only the captions made.
//
// fitCuesToDuration pulls the overrunning tail back inside the program,
// keeping each cue's length and order: the last cue ends at the program end,
// and earlier cues move only as far as needed to stay before the next one.
// Cues that already fit are not touched. Pure, so node --test can pin it.

const MIN_CUE_SECONDS = 0.2

const round3 = (value) => Math.round(value * 1000) / 1000

/**
 * @param {{ start: number, end: number }[]} cues  sorted by start
 * @param {number} duration  program (mix) length in seconds; <= 0 leaves cues as they are
 * @returns the cues, with the ones past `duration` moved back inside it
 */
export function fitCuesToDuration(cues = [], duration = 0) {
  const list = Array.isArray(cues) ? cues : []
  const limit = Number(duration)
  if (!(limit > 0) || !list.length) return list
  if (!list.some((cue) => (Number(cue?.end) || 0) > limit + 1e-6)) return list

  const out = list.map((cue) => ({ ...cue }))
  let ceiling = limit
  for (let i = out.length - 1; i >= 0; i -= 1) {
    const cue = out[i]
    const start = Number(cue.start) || 0
    const end = Number(cue.end) || start
    if (end <= ceiling + 1e-6) break
    const length = Math.max(MIN_CUE_SECONDS, end - start)
    const nextEnd = ceiling
    const nextStart = Math.max(0, nextEnd - length)
    cue.start = round3(nextStart)
    cue.end = round3(Math.max(nextEnd, nextStart + Math.min(MIN_CUE_SECONDS, limit)))
    ceiling = cue.start
  }
  return out
}
