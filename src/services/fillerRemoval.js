import useTimelineStore from '../stores/timelineStore'
import useAssetsStore from '../stores/assetsStore'
import useProjectStore from '../stores/projectStore'
import {
  collectCaptionWords, defaultFillerList, planFillerRemoval,
  DEFAULT_HANDLE_SECONDS, DEFAULT_MIN_SILENCE_SECONDS, DEFAULT_SILENCE_THRESHOLD_DB,
} from '../utils/fillerDetection.mjs'
import { getClipTimeScale } from '../utils/transcriptCut.mjs'

// Renderer glue for "Remove fillers and silences": gathers the clip, its
// caption words and (in the desktop app) FFmpeg silence spans, and plans the
// cut list. Shared by the dialog and the assistant's remove_fillers tool.

/** The dialogue clip to work on: a video/audio clip with media. */
export function resolveFillerClip(clipId, state = useTimelineStore.getState()) {
  const clip = (state.clips || []).find((item) => item.id === clipId)
  if (!clip) return { ok: false, reason: `Clip "${clipId}" was not found.` }
  if (clip.type !== 'video' && clip.type !== 'audio') return { ok: false, reason: 'Pick a dialogue video or audio clip.' }
  if (!clip.assetId) return { ok: false, reason: 'This clip has no media.' }
  // Listen to the linked sound when the picture has one (it may be a
  // separately recorded take); the cut still applies to the whole pair.
  const audioTrackIds = new Set((state.tracks || []).filter((track) => track.type === 'audio').map((track) => track.id))
  const partner = clip.linkGroupId && !audioTrackIds.has(clip.trackId)
    ? (state.clips || []).find((item) => item.id !== clip.id && item.linkGroupId === clip.linkGroupId && item.assetId
      && audioTrackIds.has(item.trackId) && item.startTime === clip.startTime && item.duration === clip.duration)
    : null
  return { ok: true, clip: partner || clip, selectedClip: clip }
}

/** Caption words covering the timeline, from the live captions clip. */
export function getTimelineCaptionWords(state = useTimelineStore.getState()) {
  const captionsClip = (state.clips || []).find((item) => item.type === 'captions' && item.captions?.cues?.length)
  return captionsClip ? collectCaptionWords(captionsClip) : []
}

/** Run FFmpeg silencedetect over the clip's source range (desktop only). */
export async function detectClipSilences(clip, { thresholdDb = DEFAULT_SILENCE_THRESHOLD_DB, minSilenceSeconds = DEFAULT_MIN_SILENCE_SECONDS } = {}) {
  const bridge = globalThis.window?.electronAPI || null
  if (typeof bridge?.detectSilence !== 'function') {
    throw new Error('Finding silences in the audio needs the Drama Studio desktop app. Use the transcript gaps instead.')
  }
  const asset = useAssetsStore.getState().getAssetById?.(clip.assetId)
  if (!asset) throw new Error('The media for this clip is missing.')
  const projectPath = useProjectStore.getState().currentProjectHandle
  const scale = getClipTimeScale(clip)
  const response = await bridge.detectSilence({
    source: {
      url: asset.url || '', absolutePath: asset.absolutePath || '', path: asset.path || '',
      projectPath: typeof projectPath === 'string' ? projectPath : '',
    },
    options: {
      startSeconds: Math.max(0, Number(clip.trimStart) || 0),
      durationSeconds: Math.max(0.01, (Number(clip.duration) || 0) * scale),
      thresholdDb: Number(thresholdDb),
      // Source seconds: a sped-up clip needs a longer source silence.
      minSilenceSeconds: Math.min(30, Math.max(0.05, Number(minSilenceSeconds) * scale)),
    },
  })
  if (!response?.success) {
    const error = new Error(response?.error || 'Could not check this clip for silences.')
    if (response?.code) error.code = response.code
    throw error
  }
  return Array.isArray(response.silences) ? response.silences : []
}

/**
 * Find the cut list for a clip. `options`: language, fillers (array or text),
 * removeFillers, removeSilences, silenceSource ('audio' | 'words'),
 * thresholdDb, minSilenceSeconds, handleSeconds.
 */
export async function findFillerRanges(clipId, options = {}) {
  const resolved = resolveFillerClip(clipId)
  if (!resolved.ok) return { ok: false, reason: resolved.reason, ranges: [], totalSeconds: 0 }
  const { clip } = resolved
  const words = getTimelineCaptionWords()
  const removeSilences = options.removeSilences !== false
  const silenceSource = options.silenceSource === 'words' ? 'words' : 'audio'
  const minSilenceSeconds = Number.isFinite(Number(options.minSilenceSeconds)) ? Number(options.minSilenceSeconds) : DEFAULT_MIN_SILENCE_SECONDS
  const audioSilences = removeSilences && silenceSource === 'audio'
    ? await detectClipSilences(clip, { thresholdDb: options.thresholdDb ?? DEFAULT_SILENCE_THRESHOLD_DB, minSilenceSeconds })
    : null
  const plan = planFillerRemoval({
    clip,
    words,
    fillers: options.fillers ?? defaultFillerList(options.language || 'en'),
    removeFillers: options.removeFillers !== false,
    removeSilences,
    silenceSource,
    audioSilences,
    minSilenceSeconds,
    handleSeconds: Number.isFinite(Number(options.handleSeconds)) ? Number(options.handleSeconds) : DEFAULT_HANDLE_SECONDS,
  })
  return { ...plan, clip: { id: clip.id, name: clip.name, startTime: clip.startTime, duration: clip.duration } }
}
