// Motion Studio: the step runner behind services/motion/motionApply.js. Runs
// the steps from editPlanToSteps.mjs through the app's own timeline actions
// (the same ones the Assistant and agents use), after a checkpoint, on a NEW
// timeline. Optional steps (ducking, captions) never fail the whole apply.
// Pure: run() and the store lookups come in as options, so node --test can
// drive it.

/**
 * @param {{ steps: object[] }} built  from editPlanToSteps
 * @param {(progress: { index: number, total: number, label: string }) => void} [onProgress]
 */
export async function runMotionSteps(built, {
  run,
  onProgress = () => {},
  uniqueTimelineName = (name) => name,
  findMainTrackId = () => null,
  finishBuild = () => {},
  isCurrentTimeline = () => true,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  captionPollMs = 1500,
  captionTimeoutMs = 15 * 60 * 1000,
  // false: only start the transcription and report it in `pending` (agents
  // whose action bridge times out long before a transcription ends).
  waitForCaptions = true,
} = {}) {
  const steps = built?.steps || []
  const tracks = {}
  const clips = {}
  const skipped = []
  const pending = []
  let timelineId = null
  let timelineName = null
  let checkpointId = null

  const need = (map, key, what) => {
    if (!map[key]) throw new Error(`Motion Studio lost track of the ${what} "${key}".`)
    return map[key]
  }

  // Caption tools are background jobs: start one, then poll until it ends.
  const runCaptionJob = async (action, payload) => {
    const started = await run(action, { ...payload, previewOnly: false })
    const jobId = started?.jobId
    if (!jobId) throw new Error(started?.message || `${action} did not start.`)
    const deadline = Date.now() + captionTimeoutMs
    for (;;) {
      const status = await run('get_caption_status', { jobId, includeCues: false })
      const job = status?.job
      if (job?.status === 'done') return job
      if (job?.status === 'error') throw new Error(job.error || job.message || 'The caption job failed.')
      if (Date.now() > deadline) throw new Error('Captions took too long. Make them in the Captions tab.')
      await sleep(captionPollMs)
    }
  }

  for (const [index, step] of steps.entries()) {
    onProgress({ index, total: steps.length, label: step.op })
    try {
      switch (step.op) {
        case 'checkpoint': {
          const result = await run('create_project_checkpoint', { label: step.label, previewOnly: false })
          checkpointId = result?.checkpoint?.id || result?.checkpointId || null
          break
        }
        case 'createTimeline': {
          // The name the timeline really gets ("… (2)" next to an older build).
          timelineName = uniqueTimelineName(step.name)
          const result = await run('create_timeline', {
            name: timelineName, width: step.width, height: step.height, switchToTimeline: true, previewOnly: false,
          })
          timelineId = result?.timeline?.id || result?.currentTimelineId || null
          if (result?.timeline?.name) timelineName = String(result.timeline.name)
          break
        }
        case 'useMainTrack': {
          const mainId = findMainTrackId()
          if (!mainId) throw new Error('The new timeline has no video track.')
          tracks[step.key] = mainId
          break
        }
        case 'addTrack': {
          const result = await run('add_track', { trackType: step.type, name: step.name, ...(step.type === 'audio' ? { channels: 'stereo' } : {}), previewOnly: false })
          const id = result?.track?.id
          if (!id) throw new Error(`Could not add the ${step.name} track.`)
          tracks[step.key] = id
          if (step.mixRole) await run('set_track_mix_role', { trackId: id, role: step.mixRole, previewOnly: false })
          break
        }
        case 'placeClip': {
          const result = await run('add_asset_to_timeline', {
            assetId: step.assetId,
            trackId: need(tracks, step.track, 'track'),
            startSeconds: step.startSeconds,
            ...(Number.isFinite(step.inSeconds) && step.inSeconds > 0 ? { sourceInSeconds: step.inSeconds } : {}),
            ...(step.audio === false ? { includeAudio: false } : {}),
            durationSeconds: step.seconds,
            selectAfterAdd: false,
            previewOnly: false,
          })
          const id = result?.clip?.id
          if (!id) throw new Error('A shot could not be placed on the timeline.')
          clips[step.key] = id
          break
        }
        case 'addText': {
          const result = await run('add_text_clip', {
            text: step.text,
            trackId: need(tracks, step.track, 'track'),
            startSeconds: step.startSeconds,
            durationSeconds: step.seconds,
            previewOnly: false,
          })
          if (result?.clip?.id) clips[step.key] = result.clip.id
          break
        }
        case 'transition':
          await run('add_transition', {
            clipAId: need(clips, step.between[0], 'shot'),
            clipBId: need(clips, step.between[1], 'shot'),
            transitionType: step.type === 'dip-to-black' ? 'dip-to-black' : 'dissolve',
            durationSeconds: step.seconds,
            previewOnly: false,
          })
          break
        case 'audioLevel':
          await run('set_clip_audio', {
            clipId: need(clips, step.clip, 'clip'),
            gainDb: step.gainDb,
            fadeInSeconds: step.fadeInSeconds,
            fadeOutSeconds: step.fadeOutSeconds,
            previewOnly: false,
          })
          break
        case 'duck':
          await run('auto_duck_music', { previewOnly: false })
          break
        case 'captions': {
          // transcribe_captions only writes a cue draft; generate_captions
          // puts it on the timeline. Both must run on the new timeline.
          if (timelineId && !isCurrentTimeline(timelineId)) throw new Error('Another timeline was opened before captions could be made.')
          if (!waitForCaptions) {
            const started = await run('transcribe_captions', { scope: 'timeline', previewOnly: false })
            if (!started?.jobId) throw new Error(started?.message || 'transcribe_captions did not start.')
            pending.push({ op: 'captions', jobId: started.jobId, next: 'Poll get_caption_status until the job is done, then call generate_captions (previewOnly false) to place the captions on this timeline.' })
            break
          }
          await runCaptionJob('transcribe_captions', { scope: 'timeline' })
          if (timelineId && !isCurrentTimeline(timelineId)) throw new Error('Another timeline was opened before captions could be placed.')
          await runCaptionJob('generate_captions', { placeOnTimeline: true })
          break
        }
        default:
          throw new Error(`Unknown Motion Studio step "${step.op}".`)
      }
    } catch (error) {
      // Transitions and level tweaks are nice to have; a missing shot is not.
      if (step.optional || step.op === 'transition' || step.op === 'audioLevel') {
        skipped.push({ op: step.op, reason: error?.message || String(error) })
        continue
      }
      const failure = new Error(error?.message || String(error))
      failure.stepIndex = index
      failure.checkpointId = checkpointId
      failure.timelineId = timelineId
      throw failure
    }
  }
  // The build is one edit: one Undo takes the whole new timeline away (see
  // finishBuild in services/motion/motionApply.js), not one clip at a time.
  if (timelineId) await finishBuild({ timelineId, checkpointId })
  onProgress({ index: steps.length, total: steps.length, label: 'done' })
  return { timelineId, timelineName, checkpointId, clipCount: Object.keys(clips).length, trackCount: Object.keys(tracks).length, skipped, pending }
}
