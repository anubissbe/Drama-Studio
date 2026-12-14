// Assets › sequence cards: how many clips and tracks a timeline has.
//
// The project keeps a copy of every timeline (currentProject.timelines), but
// the active one is edited in the timeline store and its project copy is only
// written back on save or when another timeline is opened. So the card for the
// active timeline reads the live counts; the others read their saved copy.
// While a compound clip is open the live store holds the compound's content,
// not the timeline's, so the saved copy is used then.

const count = (list) => (Array.isArray(list) ? list.length : 0)

/**
 * @param {{ clips?: unknown[], tracks?: unknown[] }} timeline  the project copy
 * @param {{ isCurrent?: boolean, live?: { clipCount: number, trackCount: number, inCompound?: boolean } | null }} [options]
 * @returns {{ clipCount: number, trackCount: number }}
 */
export function sequenceCardCounts(timeline, { isCurrent = false, live = null } = {}) {
  if (isCurrent && live && !live.inCompound && Number.isFinite(live.clipCount) && Number.isFinite(live.trackCount)) {
    return { clipCount: live.clipCount, trackCount: live.trackCount }
  }
  return { clipCount: count(timeline?.clips), trackCount: count(timeline?.tracks) }
}
