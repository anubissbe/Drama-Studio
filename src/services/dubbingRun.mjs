/**
 * The dubbing job, step by step, with every ComfyUI / FFmpeg / project call
 * injected (services/dubbing.js passes the real ones; the tests pass fakes).
 *
 *   1. ensureComfy('Dubbing') — in cloud-only mode this shows "needs ComfyUI"
 *      and the job stops before any ComfyUI call
 *   2. paid steps (ElevenLabs voices, sync.so lip-sync) need allowCloudSpend
 *   3. check the voice workflows are installed
 *   4. clone references, one per cloned speaker
 *   5. speak every line, in timeline order
 *   6. optional: separate the background (instrumental) once per source
 *   7. fit the takes into their slots → the new track plan
 *   8. optional: lip-sync each chosen shot to its part of the dub
 *
 * The timeline is never touched here. The wizard applies the result with
 * services/dubbing.js › applyDubbingToTimeline (one undo step), or drops it.
 */

import { buildDubTrackPlan, listInstrumentalSources, planInstrumentalClips } from '../utils/dubbingPlan.mjs'
import { failedTakeMessage, silentTakeMessage } from '../utils/spokenTake.mjs'

export class DubbingCanceledError extends Error {
  constructor() {
    super('Dubbing canceled. The timeline was not changed.')
    this.name = 'DubbingCanceledError'
    this.canceled = true
  }
}

// A take that comes back silent, nearly empty or running on far past its line
// is generated again (with another seed) up to this many times in all.
export const DUB_TAKE_ATTEMPTS = 3

export const DUB_ENGINES = Object.freeze({
  qwen3: { id: 'qwen3', label: 'Qwen3 TTS', runtime: 'local', paid: false },
  elevenlabs: { id: 'elevenlabs', label: 'ElevenLabs', runtime: 'cloud', paid: true },
})

/** Does this job spend Comfy.org credits? */
export function dubbingSpendsCredits({ voices = {}, lipSyncClipIds = [] } = {}) {
  return Object.values(voices).some((voice) => DUB_ENGINES[voice?.engine]?.paid) || lipSyncClipIds.length > 0
}

/**
 * @param {object} job
 * @param {Array} job.lines          from buildDubCues
 * @param {Array} job.speakers       from groupCuesBySpeaker
 * @param {Record<string, {engine, mode?, preset?, voice?}>} job.voices  by speaker id
 * @param {{ code, label }} job.language
 * @param {'duck'|'mute'|'instrumental'} [job.background]
 * @param {Array} [job.originalClips]     original dialogue clips
 * @param {string[]} [job.lipSyncClipIds] video clips to lip-sync
 * @param {boolean} [job.allowCloudSpend]
 * @param {object} deps
 * @param {(feature: string) => boolean} deps.ensureComfy
 * @param {(engines: string[], options: { instrumental: boolean, lipSync: boolean }) => Promise<void>} deps.checkSetup
 * @param {(args) => Promise<{ referenceAudio, referenceText }>} deps.prepareReference
 * @param {(args) => Promise<{ takeId, durationSeconds, problem? }>} deps.speakLine  problem: 'silent' | 'too-short' |
 *   'runaway' when the take failed (it is then not imported); `attempt` counts retries from 0
 * @param {(takeIds: string[]) => void} [deps.discardTakes]  removes takes of a run that stopped
 * @param {(args) => Promise<{ takeId }>} deps.extractInstrumental
 * @param {(args) => Promise<{ clipId, assetId, sourceInSeconds }>} deps.lipSyncShot
 */
export async function runDubbingJob(job = {}, deps = {}, { signal, onProgress = () => {} } = {}) {
  const check = () => { if (signal?.aborted) throw new DubbingCanceledError() }
  const lines = Array.isArray(job.lines) ? job.lines : []
  if (!lines.length) throw new Error('There are no caption lines to dub.')
  const background = job.background || 'duck'
  const lipSyncClipIds = Array.isArray(job.lipSyncClipIds) ? job.lipSyncClipIds : []
  check()

  if (!deps.ensureComfy?.('Dubbing')) return { status: 'needs-comfy' }
  if (dubbingSpendsCredits({ voices: job.voices, lipSyncClipIds }) && job.allowCloudSpend !== true) {
    throw new Error('This dub spends Comfy.org credits (ElevenLabs voices or lip-sync). Confirm the cost first.')
  }

  const speakers = Array.isArray(job.speakers) && job.speakers.length ? job.speakers : [{ id: 'all', cueIndexes: lines.map((_, index) => index) }]
  const speakerOf = new Map()
  for (const speaker of speakers) for (const index of speaker.cueIndexes || []) speakerOf.set(index, speaker.id)
  const voiceFor = (speakerId) => job.voices?.[speakerId] || job.voices?.all || Object.values(job.voices || {})[0] || { engine: 'qwen3', mode: 'preset' }

  const engines = [...new Set(speakers.map((speaker) => voiceFor(speaker.id).engine))]
  onProgress({ step: 'setup', message: 'Checking the voice setup in ComfyUI…' })
  await deps.checkSetup(engines, { instrumental: background === 'instrumental', lipSync: lipSyncClipIds.length > 0 })
  check()

  // Clone references, once per cloned speaker.
  const references = new Map()
  for (const speaker of speakers) {
    const voice = voiceFor(speaker.id)
    if (voice.engine !== 'qwen3' || voice.mode !== 'clone') continue
    onProgress({ step: 'reference', message: `Preparing ${speaker.label || 'the'} voice sample…` })
    references.set(speaker.id, await deps.prepareReference({ speaker, reference: voice.reference }))
    check()
  }

  // Speak every line in order. Takes imported by a run that then stops are
  // removed again, so a rerun does not leave duplicates in the Dub folder.
  const takes = []
  const failedLines = []
  const importedIds = []
  const discard = () => {
    const ids = importedIds.splice(0)
    if (ids.length) { try { deps.discardTakes?.(ids) } catch { /* the error that stopped the run matters more */ } }
  }
  let trackPlan
  let instrumentalClips
  try {
    const order = lines.map((line, index) => ({ line, index })).sort((a, b) => a.line.start - b.line.start)
    for (const [position, { line, index }] of order.entries()) {
      check()
      onProgress({ step: 'speak', done: position, total: order.length, message: `Speaking line ${position + 1} of ${order.length}…` })
      const speakerId = speakerOf.get(index) || speakers[0].id
      const voice = voiceFor(speakerId)
      let take = null
      let problem = null
      let attempts = 0
      while (attempts < DUB_TAKE_ATTEMPTS) {
        if (attempts > 0) onProgress({ step: 'speak', done: position, total: order.length, message: `Line ${position + 1} did not come out right; speaking it again (try ${attempts + 1} of ${DUB_TAKE_ATTEMPTS})…` })
        take = await deps.speakLine({ line, lineIndex: index, voice, reference: references.get(speakerId) || null, language: job.language, attempt: attempts, signal })
        attempts += 1
        if (take?.takeId) importedIds.push(take.takeId)
        check()
        problem = take?.problem || (take?.silent === true ? 'silent' : null)
        if (!problem) break
      }
      if (problem) {
        // Silence on every try before any line was spoken: the engine itself
        // fails (TTS-Audio-Suite's Shared Runtime missing), so stop.
        if (problem === 'silent' && takes.length === 0) {
          throw new Error(silentTakeMessage({ engine: voice.engine, lineNumber: index + 1, engineWorked: false }))
        }
        failedLines.push({ lineIndex: index, problem, attempts, message: failedTakeMessage(problem, { attempts, durationSeconds: take?.durationSeconds }) })
        continue
      }
      takes.push({ lineIndex: index, takeId: take.takeId, durationSeconds: take.durationSeconds })
    }
    if (!takes.length) {
      throw new Error(`No line could be dubbed. ${failedLines[0]?.message || ''}`.trim())
    }
    onProgress({ step: 'speak', done: order.length, total: order.length, message: failedLines.length ? `${takes.length} of ${order.length} lines spoken.` : 'All lines spoken.' })

    // Background without the voices, once per source.
    const instrumentalByAssetId = {}
    if (background === 'instrumental') {
      const sources = listInstrumentalSources(job.originalClips || [])
      for (const [position, source] of sources.entries()) {
        check()
        onProgress({ step: 'background', message: `Separating the background ${position + 1} of ${sources.length}…` })
        const result = await deps.extractInstrumental({ assetId: source.assetId, signal })
        if (result?.takeId) importedIds.push(result.takeId)
        instrumentalByAssetId[source.assetId] = result.takeId
      }
    }

    trackPlan = buildDubTrackPlan({ cues: lines, takes, languageLabel: job.language?.label, failedLines })
    instrumentalClips = planInstrumentalClips({ originalClips: job.originalClips || [], instrumentalByAssetId })
  } catch (error) {
    discard()
    throw error
  }

  // Lip-sync each chosen shot to its part of the dub.
  const lipSyncs = []
  const lipSyncErrors = []
  const checkOrDiscard = () => { try { check() } catch (error) { discard(); throw error } }
  for (const [position, clipId] of lipSyncClipIds.entries()) {
    checkOrDiscard()
    onProgress({ step: 'lipsync', done: position, total: lipSyncClipIds.length, message: `Lip-syncing shot ${position + 1} of ${lipSyncClipIds.length} (sync.so)…` })
    try {
      lipSyncs.push(await deps.lipSyncShot({ clipId, dubClips: trackPlan.clips, signal }))
    } catch (error) {
      if (error instanceof DubbingCanceledError) { discard(); throw error }
      lipSyncErrors.push({ clipId, message: error?.message || 'Lip-sync failed.' })
    }
  }
  checkOrDiscard()
  onProgress({ step: 'done', message: 'The dub is ready to review.' })
  return { status: 'ready', takes, failedLines, trackPlan, instrumentalClips, lipSyncs, lipSyncErrors, background, language: job.language }
}
