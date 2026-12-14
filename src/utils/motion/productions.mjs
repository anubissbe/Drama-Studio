// Motion Studio: pure helpers for the production list and revisions in
// MotionStudioWorkspace.jsx. No React, so node --test can pin them.

/**
 * Which production opens when Motion Studio mounts: the one the user had
 * open last (remembered across tab switches) when it still exists, else the
 * first in the list.
 */
export function pickActiveProductionId(productions = [], rememberedId = null) {
  if (rememberedId && productions.some((item) => item?.id === rememberedId)) return rememberedId
  return productions[0]?.id || null
}

/** Remove a production; `removed` keeps what restoreProduction needs to put it back. */
export function removeProduction(productions = [], id) {
  const index = productions.findIndex((item) => item?.id === id)
  if (index < 0) return { productions, removed: null }
  return {
    productions: productions.filter((item) => item?.id !== id),
    removed: { item: productions[index], index },
  }
}

/** Put a removed production back where it was (unless one with that id is there again). */
export function restoreProduction(productions = [], removed) {
  if (!removed?.item?.id || productions.some((item) => item?.id === removed.item.id)) return productions
  const next = [...productions]
  next.splice(Math.max(0, Math.min(next.length, Number(removed.index) || 0)), 0, removed.item)
  return next
}

/**
 * Where the current edit came from. Saved by the workspace as editSource;
 * older productions without it count as the AI / storyboard path when they
 * have a plan, since rebuilding those without it would throw the plan away.
 */
export function editSourceOf(production) {
  if (production?.editSource === 'quick' || production?.editSource === 'plan') return production.editSource
  return production?.plan ? 'plan' : 'quick'
}

/**
 * The "Check the finished cut" result that belongs on screen for this
 * production: only one made on the timeline it points at now. Create timeline
 * builds a new version (a new timelineId), which starts unchecked.
 */
export function cutCheckFor(cutCheck, production) {
  const idle = { status: 'idle', findings: [], progress: null, error: '' }
  if (!cutCheck || !production?.id || cutCheck.productionId !== production.id) return idle
  if ((cutCheck.timelineId || null) !== (production.applied?.timelineId || null)) return idle
  return cutCheck
}

/** Which revision note fits revisionStrategy(): 'quick', 'replace' (no model) or 'plan'. */
export function revisionNoteKind(strategy) {
  if (strategy === 'confirm') return 'replace'
  return strategy === 'ai' ? 'plan' : 'quick'
}

/**
 * How "Make it tighter / calmer" rebuilds the edit:
 *   'quick'   the edit was a quick assembly: assemble again at the new pace
 *   'ai'      the edit follows the approved storyboard: ask the AI again from
 *             that plan at the new pace, so shot order, removed shots and
 *             overlays are kept
 *   'confirm' it follows the storyboard but no AI model is set: a quick
 *             assembly would replace it, so the user has to agree first
 */
export function revisionStrategy(production, { hasModel = false } = {}) {
  if (editSourceOf(production) !== 'plan' || !production?.plan) return 'quick'
  return hasModel ? 'ai' : 'confirm'
}

/**
 * Keep the footer's AI model current: load it now and again whenever
 * Settings changes the chat backend (`eventName` on `target`), so choosing a
 * model while Motion Studio is open enables the AI buttons at once. Returns
 * the unsubscribe function.
 */
export function watchChatModel({ target, eventName, load, onModel }) {
  let alive = true
  let request = 0
  const refresh = () => {
    const mine = ++request
    Promise.resolve().then(load).then((model) => { if (alive && mine === request) onModel(model) }).catch(() => {})
  }
  refresh()
  target?.addEventListener?.(eventName, refresh)
  return () => {
    alive = false
    target?.removeEventListener?.(eventName, refresh)
  }
}
