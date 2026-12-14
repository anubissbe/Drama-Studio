/**
 * One-click dubbing: the real ComfyUI / FFmpeg / project runners behind
 * services/dubbingRun.mjs, and the single-undo-step timeline apply.
 *
 * - Voices: the bundled Qwen3-TTS (local; preset or cloned from the original
 *   speaker) or ElevenLabs (Comfy.org partner node, paid) workflows, one
 *   ComfyUI job per caption line. Each take is imported into the project
 *   under an Assets folder "Dub (<language>)".
 * - Background: the bundled Mel-Band RoFormer vocal-extract workflow, saving
 *   the instruments output instead of the vocals.
 * - Lip-sync: the dub lines in a shot are mixed into one dialogue file
 *   (electron/lipSyncMedia.cjs › media:mixDubWindow) and sent through the
 *   existing sync.so runner (services/lipSync.js, paid, allowCloudSpend).
 *
 * Nothing here changes the timeline until applyDubbingToTimeline, which the
 * wizard calls after the person reviewed the result.
 */

import comfyui, { modifyElevenLabsTextToSpeechWorkflow } from './comfyui'
import { BUILTIN_WORKFLOW_PATHS } from '../config/workflowRegistry'
import { ELEVENLABS_TTS_WORKFLOW_ID } from '../config/shortFilmConfig'
import { VOCAL_EXTRACT_WORKFLOW_ID } from '../config/musicVideoShotConfig'
import { checkWorkflowDependencies } from './workflowDependencies'
import { importAsset, isElectron } from './fileSystem'
import { markPromptHandledByApp } from './comfyPromptGuard'
import { runLipSync } from './lipSync'
import useAssetsStore from '../stores/assetsStore'
import useProjectStore from '../stores/projectStore'
import useTimelineStore from '../stores/timelineStore'
import { ensureComfyFor } from '../stores/comfySetupStore'
import { QWEN3_TTS_WORKFLOW_ID, buildQwen3TtsVoiceWorkflow } from '../utils/qwen3TtsVoiceWorkflow.mjs'
import { QWEN3_TTS_ENGINE_CLASS_TYPE, resolveQwen3TtsWorkflowInputs } from '../utils/qwen3TtsWorkflowCompatibility.mjs'
import { LIPSYNC_WORKFLOW_ID, planLipSync } from '../utils/lipSyncPlan.mjs'
import { addCaptionVersion } from '../utils/subtitles.mjs'
import {
  buildDubMixParts,
  buildInstrumentalExtractWorkflow,
  planOriginalAudioUpdates,
  qwenLanguageFor,
} from '../utils/dubbingPlan.mjs'
import { DubbingCanceledError, runDubbingJob } from './dubbingRun.mjs'
import { audioBufferPeak, takeMaxNewTokens, takeProblem } from '../utils/spokenTake.mjs'
import { requestTimelineTrackReveal } from '../utils/timelineTrackReveal.mjs'

export { DubbingCanceledError }

const POLL_INTERVAL_MS = 1500
const JOB_TIMEOUT_MS = 20 * 60 * 1000
const AUDIO_EXT_RE = /\.(mp3|wav|flac|opus|ogg|m4a)$/i

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function safeToken(value, fallback) {
  const cleaned = String(value || '').replace(/\.[a-zA-Z0-9]{1,8}$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 32)
  return cleaned || fallback
}

function findAudioOutput(entry) {
  for (const nodeOut of Object.values(entry?.outputs || {})) {
    for (const items of Object.values(nodeOut || {})) {
      if (!Array.isArray(items)) continue
      for (const item of items) {
        const filename = String(item?.filename || '')
        if (AUDIO_EXT_RE.test(filename) && String(item?.type || 'output') === 'output') {
          return { filename, subfolder: item.subfolder || '', type: 'output' }
        }
      }
    }
  }
  return null
}

function executionError(entry) {
  if (String(entry?.status?.status_str || '').toLowerCase() !== 'error') return null
  const messages = Array.isArray(entry?.status?.messages) ? entry.status.messages : []
  return messages
    .filter((message) => Array.isArray(message) && message[0] === 'execution_error')
    .map((message) => message?.[1]?.exception_message || '')
    .filter(Boolean)
    .join('; ') || 'ComfyUI reported an execution error.'
}

async function queueAndWaitForAudio(workflow, { signal, label }) {
  const promptId = await comfyui.queuePrompt(workflow)
  if (!promptId) throw new Error(`ComfyUI did not accept the ${label} job.`)
  markPromptHandledByApp(promptId)
  const startedAt = Date.now()
  let failures = 0
  while (Date.now() - startedAt < JOB_TIMEOUT_MS) {
    if (signal?.aborted) throw new DubbingCanceledError()
    await sleep(POLL_INTERVAL_MS)
    if (signal?.aborted) throw new DubbingCanceledError()
    try {
      const history = await comfyui.getHistory(promptId)
      failures = 0
      const entry = history?.[promptId]
      if (!entry) continue
      const error = executionError(entry)
      if (error) throw new Error(`${label}: ${error}`)
      const output = findAudioOutput(entry)
      if (output) return output
      if (entry.status?.completed) throw new Error(`${label}: ComfyUI finished without an audio file.`)
    } catch (error) {
      if (error instanceof Error && !/fetch|network|Failed to/i.test(error.message)) throw error
      failures += 1
      if (failures >= 10) throw new Error('Lost connection to ComfyUI while dubbing.')
    }
  }
  throw new Error(`The ${label} job timed out. It may still finish in ComfyUI; check its queue.`)
}

async function loadBundledWorkflow(workflowId) {
  const response = await fetch(BUILTIN_WORKFLOW_PATHS[workflowId])
  if (!response.ok) throw new Error('Could not load a bundled dubbing workflow.')
  return response.json()
}

function requireProject() {
  if (!isElectron() || !window.electronAPI?.trimAudioSegment) throw new Error('Dubbing needs the Drama Studio desktop app.')
  const projectHandle = useProjectStore.getState().currentProjectHandle
  if (!projectHandle) throw new Error('Open a project before dubbing.')
  return projectHandle
}

function dubFolderId(languageLabel) {
  const name = `Dub (${languageLabel || 'new language'})`
  const store = useAssetsStore.getState()
  const existing = (store.folders || []).find((folder) => folder.name === name && !folder.parentId)
  return (existing || store.addFolder({ name })).id
}

// Dubbing samples a little cooler than the engine default (0.9): fewer takes
// that wander off into repeated words.
const DUB_QWEN3_TEMPERATURE = 0.75

/**
 * Loudest sample and length of a downloaded take, or nulls when it cannot be
 * decoded here (then the take is kept; only a decoded bad take is retried).
 */
async function measureTake(file) {
  const Ctor = typeof window !== 'undefined' && (window.AudioContext || window.webkitAudioContext)
  if (!Ctor || typeof file?.arrayBuffer !== 'function') return { peak: null, durationSeconds: null }
  const context = new Ctor()
  try {
    const buffer = await context.decodeAudioData(await file.arrayBuffer())
    const duration = Number(buffer?.duration)
    return { peak: audioBufferPeak(buffer), durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null }
  } catch {
    return { peak: null, durationSeconds: null }
  } finally {
    try { await context.close?.() } catch { /* the measurement does not depend on teardown */ }
  }
}

async function importTake(projectHandle, file, { name, folderId, dubbing }) {
  const info = await importAsset(projectHandle, file, 'audio')
  const duration = Number(info?.duration)
  if (!Number.isFinite(duration) || duration <= 0) throw new Error('A spoken line could not be read back (unknown length).')
  const asset = useAssetsStore.getState().addAsset({
    ...info,
    name,
    type: 'audio',
    url: typeof file === 'string' ? (await window.electronAPI.getFileUrlDirect?.(info.absolutePath)) || info.absolutePath : URL.createObjectURL(file),
    isImported: true,
    folderId,
    dubbing,
  })
  if (!asset?.id) throw new Error('A dub take could not be added to the project.')
  return asset
}

async function prepareUploadFromAsset(asset, { startSeconds = 0, durationSeconds, outputName }) {
  if (!asset?.absolutePath) throw new Error(`“${asset?.name || 'The original dialogue'}” is not a local file in this project.`)
  const cut = await window.electronAPI.trimAudioSegment({
    inputPath: asset.absolutePath, startSeconds, durationSeconds, outputName, timeoutMs: 300000,
  })
  if (!cut?.success) throw new Error(cut?.error || 'Could not read the original dialogue.')
  const upload = await comfyui.uploadLocalFile(cut.outputPath, `${outputName}_${Date.now()}.wav`)
  return upload?.subfolder ? `${upload.subfolder}/${upload.name}` : upload?.name
}

const WORKFLOW_LABELS = {
  [QWEN3_TTS_WORKFLOW_ID]: 'Text to Speech (Qwen3 TTS)',
  [ELEVENLABS_TTS_WORKFLOW_ID]: 'ElevenLabs Text to Speech',
  [VOCAL_EXTRACT_WORKFLOW_ID]: 'Vocal Extract (Mel-Band RoFormer)',
  [LIPSYNC_WORKFLOW_ID]: 'sync.so Lip-sync',
}

async function checkSetup(engines, { instrumental, lipSync }) {
  const ids = [
    ...engines.map((engine) => (engine === 'elevenlabs' ? ELEVENLABS_TTS_WORKFLOW_ID : QWEN3_TTS_WORKFLOW_ID)),
    ...(instrumental ? [VOCAL_EXTRACT_WORKFLOW_ID] : []),
    ...(lipSync ? [LIPSYNC_WORKFLOW_ID] : []),
  ]
  for (const id of [...new Set(ids)]) {
    const deps = await checkWorkflowDependencies(id)
    const label = WORKFLOW_LABELS[id] || id
    if (deps?.status === 'error') throw new Error(deps.error ? `Could not reach ComfyUI: ${deps.error}` : 'Could not reach ComfyUI.')
    if (deps?.missingAuth) throw new Error(`${label} needs a Comfy.org API key. Add it in Settings.`)
    if ((deps?.missingNodes || []).length || (deps?.missingModels || []).length) {
      throw new Error(`${label} is not fully installed in ComfyUI yet. Open Workflow Setup and use Install missing on ${label}, then dub again.`)
    }
  }
}

/** The real runners for runDubbingJob. */
export function createDubbingDeps({ languageLabel, allowCloudSpend = false, onStatus = () => {} } = {}) {
  const projectHandle = requireProject()
  // The "Dub (<language>)" folder is made with the first take, so a setup
  // error or cancel before any line is spoken leaves no empty folder behind.
  let folder = null
  const folderId = () => (folder ??= dubFolderId(languageLabel))
  const seed = 1 + Math.floor(Math.random() * 2147483646)
  const getAsset = (id) => useAssetsStore.getState().getAssetById(id)

  return {
    ensureComfy: (feature) => ensureComfyFor(feature),
    checkSetup,

    async prepareReference({ speaker, reference }) {
      if (!reference?.ok) throw new Error(reference?.reason || `No voice sample for ${speaker?.label || 'this speaker'}.`)
      const asset = getAsset(reference.assetId)
      const referenceAudio = await prepareUploadFromAsset(asset, {
        startSeconds: reference.startSeconds,
        durationSeconds: reference.durationSeconds,
        outputName: `dub_voice_${safeToken(speaker?.label, 'speaker')}`,
      })
      return { referenceAudio, referenceText: reference.text || '' }
    },

    async speakLine({ line, lineIndex, voice, reference, language, attempt = 0, signal }) {
      const prefix = `audio/drama_studio_dub_${safeToken(language?.code, 'dub')}_${String(lineIndex + 1).padStart(4, '0')}`
      // Another seed on a retry (the TTS node also caches by seed).
      const takeSeed = 1 + ((seed - 1 + attempt * 7919) % 2147483646)
      const slotSeconds = Math.max(0, (Number(line.end) || 0) - (Number(line.start) || 0))
      let workflow
      if (voice.engine === 'elevenlabs') {
        workflow = modifyElevenLabsTextToSpeechWorkflow(await loadBundledWorkflow(ELEVENLABS_TTS_WORKFLOW_ID), {
          text: line.text, voice: voice.voice, seed: takeSeed, filenamePrefix: prefix,
        })
      } else {
        const built = buildQwen3TtsVoiceWorkflow(await loadBundledWorkflow(QWEN3_TTS_WORKFLOW_ID), {
          text: line.text,
          voiceMode: voice.mode === 'clone' ? 'clone' : 'preset',
          voicePreset: voice.preset,
          referenceAudio: reference?.referenceAudio,
          referenceText: reference?.referenceText,
          language: qwenLanguageFor(language || {}),
          seed: takeSeed,
          filenamePrefix: prefix,
          // A take may not run for the engine's full 2048 frames (164 s).
          maxNewTokens: takeMaxNewTokens({ text: line.text, slotSeconds }),
          temperature: DUB_QWEN3_TEMPERATURE,
        })
        let schema = null
        try { schema = await comfyui.getObjectInfo(QWEN3_TTS_ENGINE_CLASS_TYPE) } catch { /* send both input names */ }
        workflow = resolveQwen3TtsWorkflowInputs(built, schema)
      }
      const output = await queueAndWaitForAudio(workflow, { signal, label: `Line ${lineIndex + 1}` })
      const file = await comfyui.downloadVideo(output.filename, output.subfolder, output.type)
      // TTS engines that fail inside ComfyUI can still "succeed" with silence,
      // and Qwen3 TTS sometimes babbles far past the line: such a take is not
      // imported, the run tries the line again.
      const measured = await measureTake(file)
      const problem = takeProblem({ ...measured, text: line.text, slotSeconds })
      if (problem) return { takeId: null, problem, silent: problem === 'silent', durationSeconds: measured.durationSeconds }
      const asset = await importTake(projectHandle, file, {
        name: `Dub ${String(lineIndex + 1).padStart(3, '0')} · ${line.text.slice(0, 40)}`,
        folderId: folderId(),
        dubbing: { kind: 'line', language: language?.code || null, lineIndex, text: line.text, engine: voice.engine },
      })
      return { takeId: asset.id, durationSeconds: Number(asset.duration) }
    },

    // Takes of a run that stopped: out of the project again, and the Dub
    // folder too when this run made it and nothing else is in it.
    discardTakes(takeIds = []) {
      const store = useAssetsStore.getState()
      for (const id of takeIds) store.removeAsset?.(id)
      if (folder && !(useAssetsStore.getState().assets || []).some((asset) => asset.folderId === folder)) {
        try { useAssetsStore.getState().removeFolder?.(folder) } catch { /* an empty folder is harmless */ }
        folder = null
      }
    },

    async extractInstrumental({ assetId, signal }) {
      const source = getAsset(assetId)
      const duration = Number(source?.duration ?? source?.settings?.duration)
      if (!Number.isFinite(duration) || duration <= 0) throw new Error(`Wait for “${source?.name || 'the original'}” to load before separating its background.`)
      onStatus('Uploading the original sound…')
      const inputAudio = await prepareUploadFromAsset(source, { startSeconds: 0, durationSeconds: duration, outputName: `dub_background_${safeToken(source.name, 'source')}` })
      const workflow = buildInstrumentalExtractWorkflow(await loadBundledWorkflow(VOCAL_EXTRACT_WORKFLOW_ID), {
        inputAudio, filenamePrefix: `audio/drama_studio_dub_background_${safeToken(source.name, 'source')}`,
      })
      const output = await queueAndWaitForAudio(workflow, { signal, label: 'Background separation' })
      const file = await comfyui.downloadVideo(output.filename, output.subfolder, output.type)
      const asset = await importTake(projectHandle, file, {
        name: `${source.name || 'Original'} (background, no voice)`,
        folderId: folderId(),
        dubbing: { kind: 'background', sourceAssetId: assetId },
      })
      return { takeId: asset.id }
    },

    async lipSyncShot({ clipId, dubClips }) {
      if (allowCloudSpend !== true) throw new Error('Lip-sync spends Comfy.org credits. Confirm the cost first.')
      if (!window.electronAPI?.mixDubWindow) throw new Error('This version of the desktop app cannot mix dub lines yet. Update Drama Studio.')
      const { clips, tracks, transitions } = useTimelineStore.getState()
      const clip = clips.find((item) => item.id === clipId)
      if (!clip) throw new Error('A shot chosen for lip-sync is no longer on the timeline.')
      // Plan the video side with a stand-in dialogue clip that covers the shot.
      const STAND_IN = '__dub_mix__'
      const standIn = { id: STAND_IN, trackId: STAND_IN, type: 'audio', assetId: STAND_IN, startTime: clip.startTime - 60, duration: clip.duration + 120, trimStart: 0 }
      const plan = planLipSync({
        clips: [...clips, standIn],
        tracks: [...tracks, { id: STAND_IN, type: 'audio' }],
        transitions,
        getAsset: (id) => (id === STAND_IN ? { id: STAND_IN, type: 'audio' } : getAsset(id)),
        clipId,
        audioClipId: STAND_IN,
      })
      if (!plan.ok) throw new Error(`${clip.name || 'Shot'}: ${plan.reason}`)
      const windowStart = clip.startTime + (plan.video.startSeconds - (clip.trimStart ?? 0))
      const parts = buildDubMixParts({ windowStart, windowSeconds: plan.segmentSeconds, dubClips })
      if (!parts.length) throw new Error(`${clip.name || 'Shot'}: no dub lines play in this shot.`)
      const mixParts = parts.map((part) => {
        const take = getAsset(part.takeId)
        if (!take?.absolutePath) throw new Error('A dub take is missing from the project.')
        return { inputPath: take.absolutePath, sourceStart: part.sourceStart, sourceSeconds: part.sourceSeconds, tempo: part.tempo, offsetSeconds: part.offsetSeconds }
      })
      const mixed = await window.electronAPI.mixDubWindow({ parts: mixParts, totalSeconds: plan.segmentSeconds, outputName: `dub_shot_${safeToken(clip.name, 'shot')}` })
      if (!mixed?.success) throw new Error(mixed?.error || 'Could not mix the dub for lip-sync.')
      const mixAsset = await importTake(projectHandle, mixed.outputPath, {
        name: `${clip.name || 'Shot'} (dub dialogue)`,
        folderId: folderId(),
        dubbing: { kind: 'lipsync-dialogue', clipId },
      })
      const result = await runLipSync({
        plan: {
          ...plan,
          audioClipId: null,
          audio: { assetId: mixAsset.id, startSeconds: 0, durationSeconds: plan.segmentSeconds, leadingSilenceSeconds: 0, totalSeconds: plan.segmentSeconds },
        },
        allowCloudSpend: true,
        onStatus: (status) => onStatus(status?.message || ''),
      })
      return { clipId, assetId: result.asset.id, sourceInSeconds: plan.sourceInSeconds }
    },
  }
}

/** Run the whole job with the real runners (wizard entry point). */
export async function runDubbing(job, { signal, onProgress, onStatus } = {}) {
  if (!ensureComfyFor('Dubbing')) return { status: 'needs-comfy' }
  const deps = createDubbingDeps({ languageLabel: job.language?.label, allowCloudSpend: job.allowCloudSpend === true, onStatus })
  return runDubbingJob(job, deps, { signal, onProgress })
}

/**
 * Put a finished dub on the timeline as ONE undo step:
 * lip-synced takes swapped into their shots (Smart Replace), the translated
 * caption version kept on the captions clip, the original dialogue ducked or
 * switched off (never deleted), an optional background track and the new
 * "Dub (<language>)" track with one clip per line.
 * @returns {{ ok: true, trackId, clipCount, warnings: string[] } | { ok: false, reason }}
 */
export function applyDubbingToTimeline({ result, captionsClipId = null, translation = null, originalClipIds = [] } = {}) {
  const store = useTimelineStore.getState()
  if (!result || result.status !== 'ready') return { ok: false, reason: 'There is no finished dub to apply.' }
  if (store.isPlaying) return { ok: false, reason: 'Pause playback before adding the dub.' }
  if (store.compoundEditContext) return { ok: false, reason: 'Leave the compound clip you are editing first.' }
  const getAsset = (id) => useAssetsStore.getState().getAssetById(id)
  const { trackPlan, instrumentalClips = [], lipSyncs = [], background = 'duck', language } = result
  if (!trackPlan?.clips?.length) return { ok: false, reason: 'None of the lines could be fitted on the timeline.' }
  if (trackPlan.clips.some((clip) => !getAsset(clip.takeId))) return { ok: false, reason: 'Some dub takes were removed from the project. Dub again.' }

  store.saveToHistory()
  const checkpoint = useTimelineStore.getState().history
  const warnings = []
  try {
    // 1. Lip-synced takes into their shots.
    for (const item of lipSyncs) {
      const asset = getAsset(item.assetId)
      if (!asset) { warnings.push('A lip-synced take was removed from the project and was skipped.'); continue }
      const request = { clipId: item.clipId, asset, sourceInSeconds: item.sourceInSeconds }
      const timeline = useTimelineStore.getState()
      const preview = timeline.previewSmartReplace(request)
      const applied = preview?.ok ? timeline.applySmartReplace(request, preview.token) : preview
      if (!applied?.ok) warnings.push(`A lip-synced take could not replace its shot (${applied?.reason || 'unknown reason'}). It is in the project.`)
      else warnings.push(...(applied.warnings || []))
    }

    // 2. Keep the translated captions on the captions clip (not shown).
    if (translation?.cues?.length && captionsClipId) {
      useTimelineStore.setState((state) => ({
        clips: state.clips.map((clip) => (clip.id === captionsClipId && clip.type === 'captions'
          ? { ...clip, captions: addCaptionVersion(clip.captions || {}, { ...translation, activate: false }) }
          : clip)),
      }))
    }

    // 3. Original dialogue: ducked or switched off, never deleted.
    const now = useTimelineStore.getState()
    const ids = new Set(originalClipIds)
    const originals = now.clips.filter((clip) => ids.has(clip.id))
    const { updates, warnings: originalWarnings } = planOriginalAudioUpdates({
      originalClips: originals, tracks: now.tracks, dubClips: trackPlan.clips, mode: background,
    })
    warnings.push(...originalWarnings)
    const changesById = new Map(updates.map((update) => [update.clipId, update.changes]))
    useTimelineStore.setState((state) => ({
      clips: state.clips.map((clip) => (changesById.has(clip.id) ? { ...clip, ...changesById.get(clip.id) } : clip)),
    }))

    // 4. Background without voices.
    if (instrumentalClips.length) {
      const track = useTimelineStore.getState().addTrack('audio', { name: `Background (${language?.label || 'dub'})` })
      useTimelineStore.setState((state) => ({ tracks: state.tracks.map((item) => (item.id === track.id ? { ...item, mixRole: 'bgm' } : item)) }))
      for (const item of instrumentalClips) {
        const asset = getAsset(item.takeId)
        if (!asset) continue
        useTimelineStore.getState().addClip(track.id, asset, item.startTime, null, {
          saveHistory: false, selectAfterAdd: false, duration: item.duration, trimStart: item.trimStart, trimEnd: item.trimEnd,
          speed: item.speed, gainDb: item.gainDb, fadeIn: item.fadeIn, fadeOut: item.fadeOut,
        })
      }
    }

    // 5. The dub track.
    const dubTrack = useTimelineStore.getState().addTrack('audio', { name: trackPlan.trackName })
    useTimelineStore.setState((state) => ({
      tracks: state.tracks.map((item) => (item.id === dubTrack.id ? { ...item, mixRole: 'dialogue', dubLanguage: language?.code || 'dub' } : item)),
    }))
    let clipCount = 0
    for (const item of trackPlan.clips) {
      const placed = useTimelineStore.getState().addClip(dubTrack.id, getAsset(item.takeId), item.startTime, null, {
        saveHistory: false, selectAfterAdd: false, duration: item.duration, trimStart: item.trimStart, trimEnd: item.trimEnd,
        speed: item.speed, fadeOut: item.fadeOut, metadata: { dubLine: item.lineIndex },
      })
      if (placed) clipCount += 1
    }
    if (!clipCount) throw new Error('The dub lines could not be placed on the timeline.')
    // Everything above is one undo step back to the checkpoint.
    useTimelineStore.setState({ history: checkpoint, historyIndex: -1, historyLastChangedAt: Date.now() })
    // The new track is often below the visible tracks: scroll it into view.
    requestTimelineTrackReveal(dubTrack.id)
    return { ok: true, trackId: dubTrack.id, clipCount, warnings }
  } catch (error) {
    useTimelineStore.setState({ history: checkpoint, historyIndex: -1 })
    useTimelineStore.getState().undo()
    // No Redo back into the half-applied dub.
    useTimelineStore.setState({ history: checkpoint, historyIndex: -1 })
    return { ok: false, reason: error?.message || 'The dub could not be added. The timeline was restored.' }
  }
}
