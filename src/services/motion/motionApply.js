// Motion Studio: runs the steps from utils/motion/editPlanToSteps.mjs through
// the app's own timeline actions (the same ones the Assistant and agents use),
// after a checkpoint, on a NEW timeline, so the user's current edit is never
// touched. The runner itself is utils/motion/runMotionSteps.mjs.

import { runMcpAction } from '../mcpActions'
import useProjectStore from '../../stores/projectStore'
import useTimelineStore from '../../stores/timelineStore'
import { runMotionSteps } from '../../utils/motion/runMotionSteps.mjs'

function uniqueTimelineName(name) {
  const existing = new Set((useProjectStore.getState().currentProject?.timelines || []).map((t) => String(t.name || '')))
  if (!existing.has(name)) return name
  for (let n = 2; n < 100; n += 1) if (!existing.has(`${name} (${n})`)) return `${name} (${n})`
  return `${name} (${Date.now()})`
}

/**
 * Make the build one Undo step. Each placed clip, track and title wrote its
 * own entry to the new timeline's undo history, so Undo took the build apart
 * piece by piece and never removed the timeline. Dropping that history (it
 * only holds the half-built states of a timeline that did not exist before)
 * leaves the project-level "new timeline" entry as the next Undo, which
 * removes the timeline and switches back, as restore_project_checkpoint would.
 */
function finishBuild({ timelineId }) {
  if (!timelineId || useProjectStore.getState().currentTimelineId !== timelineId) return
  if (useTimelineStore.getState().compoundEditContext) return
  useTimelineStore.getState().clearHistory?.()
}

/**
 * @param {{ steps: object[] }} built  from editPlanToSteps
 * @param {(progress: { index: number, total: number, label: string }) => void} [onProgress]
 */
export function applyMotionSteps(built, { onProgress = () => {}, run = runMcpAction, waitForCaptions = true } = {}) {
  return runMotionSteps(built, {
    run,
    onProgress,
    waitForCaptions,
    uniqueTimelineName,
    isCurrentTimeline: (timelineId) => useProjectStore.getState().currentTimelineId === timelineId,
    findMainTrackId: () => (useTimelineStore.getState().tracks || []).find((track) => track.type === 'video' && !track.locked)?.id || null,
    finishBuild,
  })
}
