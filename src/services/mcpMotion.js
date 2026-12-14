/**
 * Motion Studio tools for AI agents, wired to the real stores. The rules live
 * in utils/motion/mcpMotion.mjs; the timeline is built by the same
 * applyMotionSteps the Motion Studio workspace uses (checkpoint first, then a
 * NEW timeline, so the user's current edit is never touched).
 */

import useProjectStore from '../stores/projectStore'
import useAssetsStore from '../stores/assetsStore'
import { readMatureContentEnabled } from './matureContent'
import { applyMotionSteps } from './motion/motionApply'
import { createMotionMcpHandlers } from '../utils/motion/mcpMotion.mjs'

const handlers = createMotionMcpHandlers({
  getProject: () => useProjectStore.getState().currentProject || null,
  getAssets: () => useAssetsStore.getState().assets || [],
  setMotionData: (motion) => useProjectStore.getState().setMotionData?.(motion),
  isMatureEnabled: () => readMatureContentEnabled(),
  // The MCP bridge times out long before a transcription ends: start the
  // captions and report the job (result.pending) instead of waiting.
  applySteps: (built) => applyMotionSteps(built, { waitForCaptions: false }),
})

export const handleMotionListRecipes = (payload = {}) => handlers.motion_list_recipes(payload)
export const handleMotionStart = (payload = {}) => handlers.motion_start(payload)
export const handleMotionGetState = (payload = {}) => handlers.motion_get_state(payload)
export const handleMotionApprove = (payload = {}) => handlers.motion_approve(payload)
export const handleMotionApplyEdit = (payload = {}) => handlers.motion_apply_edit(payload)
