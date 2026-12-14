// CMX3600 EDL export. A CMX3600 list holds one picture track, so the EDL
// carries one video track (V1 by default, or the track the caller picks) plus
// up to two audio tracks as A / A2 events. Everything else is reported in the
// returned `warnings` list instead of being silently dropped.
import {
  collectInterchangeTimeline,
  describeClipEffectsWarning,
  framesToTimecode,
  getFileName,
  resolveRate,
  timecodeToFrames,
} from './interchangeTimeline.js'

const DEFAULT_RECORD_START = '01:00:00:00'
const DEFAULT_REEL_LENGTH = 8
const MAX_CMX_EVENTS = 999
const AUDIO_CHANNELS = ['A', 'A2']

/**
 * Reel name from the media file name: extension dropped, anything outside
 * A-Z/0-9/_ replaced, upper-cased and truncated. Collisions get a numeric
 * tail so two different files never share a reel.
 */
export function makeReelName(fileName, usedReels = new Map(), assetKey = fileName, maxLength = DEFAULT_REEL_LENGTH) {
  if (usedReels.has(`asset:${assetKey}`)) return usedReels.get(`asset:${assetKey}`)
  const base = String(fileName || '').replace(/\.[^./\\]+$/, '')
  const cleaned = base.toUpperCase().replace(/[^A-Z0-9_]+/g, '_').replace(/^_+|_+$/g, '') || 'AX'
  let reel = cleaned.slice(0, maxLength)
  let counter = 1
  while (usedReels.has(`reel:${reel}`)) {
    counter += 1
    const suffix = String(counter)
    reel = `${cleaned.slice(0, Math.max(1, maxLength - suffix.length))}${suffix}`
  }
  usedReels.set(`reel:${reel}`, assetKey)
  usedReels.set(`asset:${assetKey}`, reel)
  return reel
}

function sanitizeComment(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').trim()
}

function formatSpeed(fps) {
  const sign = fps < 0 ? '-' : ''
  return `${sign}${Math.abs(fps).toFixed(1).padStart(5, '0')}`
}

/**
 * Build a CMX3600 EDL.
 *
 * @returns {{ edl: string, warnings: string[], eventCount: number, videoTrack: { id: string, name: string, label: string } | null }}
 */
export function buildEdl({
  timelineName = 'Timeline',
  timelineSettings = {},
  timeline = {},
  assets = [],
  videoTrackId = null,
  includeAudio = true,
  recordStartTimecode = DEFAULT_RECORD_START,
  dropFrame = null,
  reelNameLength = DEFAULT_REEL_LENGTH,
} = {}) {
  const rate = resolveRate(timelineSettings.fps || timeline.timelineFps)
  const useDropFrame = rate.dropFrameCapable && dropFrame !== false
  const tcOptions = { dropFrame: useDropFrame }
  const recordOffset = timecodeToFrames(recordStartTimecode, rate, tcOptions)
  const tc = (frames) => framesToTimecode(frames, rate, tcOptions)
  const recTc = (frames) => tc(recordOffset + frames)

  const collected = collectInterchangeTimeline({ timeline, assets, rate, reportEffects: false })
  const warnings = [...collected.warnings]

  const hasMedia = (entry) => entry.items.some((item) => !item.skipped && item.enabled)
  const enabledVideo = collected.videoTracks.filter((entry) => entry.enabled)
  const chosenVideo = videoTrackId
    ? collected.videoTracks.find((entry) => entry.track.id === videoTrackId) || null
    : (enabledVideo.find(hasMedia) || enabledVideo[0] || null)
  if (videoTrackId && !chosenVideo) warnings.push('The chosen video track was not found; the EDL has no picture events.')
  // Effects are reported only for clips this EDL writes: a clip on a video
  // track the EDL leaves out gets the "not in this EDL" note instead, not a
  // second note saying the other editor shows it without its effect.
  const exportedItems = [
    ...(chosenVideo ? chosenVideo.items : []),
    ...(includeAudio
      ? collected.audioTracks.filter((entry) => entry.enabled && hasMedia(entry)).slice(0, AUDIO_CHANNELS.length).flatMap((entry) => entry.items)
      : []),
  ].filter((item) => !item.skipped && item.enabled)
  const effectWarning = describeClipEffectsWarning(exportedItems)
  if (effectWarning) warnings.push(effectWarning)
  for (const entry of enabledVideo) {
    if (entry === chosenVideo || !hasMedia(entry)) continue
    const count = entry.items.filter((item) => !item.skipped && item.enabled).length
    warnings.push(`Video track ${entry.label}${entry.track.name ? ` "${entry.track.name}"` : ''} (${count} clip${count === 1 ? '' : 's'}) is not in this EDL: CMX3600 holds one video track. Export it separately or use OpenTimelineIO.`)
  }

  const audioEntries = includeAudio ? collected.audioTracks.filter((entry) => entry.enabled && hasMedia(entry)) : []
  if (audioEntries.length > AUDIO_CHANNELS.length) {
    warnings.push(`Only the first ${AUDIO_CHANNELS.length} audio tracks are in the EDL; ${audioEntries.slice(AUDIO_CHANNELS.length).map((entry) => entry.label).join(', ')} left out.`)
  }

  const usedReels = new Map()
  const reelFor = (item) => {
    const fileName = getFileName(item.asset.absolutePath || item.asset.path) || item.asset.name || ''
    return makeReelName(fileName, usedReels, item.asset.id, reelNameLength)
  }

  const nonDissolve = new Set()
  let audioTransitionCount = 0
  const events = []
  const pushEvent = (recordIn, channelOrder, lines) => events.push({ recordIn, channelOrder, lines })

  const buildTrackEvents = (entry, channel, channelOrder, isVideo) => {
    const items = entry.items.filter((item) => !item.skipped && item.enabled)
    const line = (reel, transition, duration, srcIn, srcOut, recIn, recOut) => (
      `${reel.padEnd(8)} ${channel.padEnd(5)} ${transition.padEnd(4)} ${duration ? String(duration).padStart(3, '0') : '   '} ${tc(srcIn)} ${tc(srcOut)} ${recTc(recIn)} ${recTc(recOut)}`
    )
    // First pass: where each event sits once transitions borrow frames.
    const geometry = new Map()
    for (const item of items) {
      const incoming = isVideo && item.incoming && items.includes(item.incoming.from) ? item.incoming : null
      const outgoing = isVideo && item.outgoing && items.includes(item.outgoing.to) ? item.outgoing : null
      const fadeIn = isVideo && !incoming ? item.fadeIn : null
      const fadeOut = isVideo && !outgoing ? item.fadeOut : null
      const handle = incoming ? incoming.inFrames : 0
      const recordIn = item.startFrame - handle
      const recordOut = item.endFrame - (outgoing ? outgoing.inFrames : 0) - (fadeOut ? fadeOut.frames : 0)
      const sourceIn = Math.max(0, item.sourceInFrame - Math.round(handle * item.scale))
      geometry.set(item, { incoming, fadeIn, fadeOut, recordIn, recordOut, sourceIn, sourceOut: sourceIn + (recordOut - recordIn) })
      if (incoming && !/dissolve/.test(incoming.type)) nonDissolve.add(incoming.type)
      for (const fade of [fadeIn, fadeOut]) if (fade && fade.type !== 'fade-black') nonDissolve.add(fade.type)
      if (isVideo && item.incoming && !incoming) warnings.push(`A transition into "${item.clip.name || item.clip.id}" was exported as a cut.`)
      if (!isVideo && (item.incoming || item.fadeIn || item.fadeOut)) audioTransitionCount += 1
    }

    for (const item of items) {
      const { incoming, fadeIn, fadeOut, recordIn, recordOut, sourceIn, sourceOut } = geometry.get(item)
      const reel = reelFor(item)
      const fileName = getFileName(item.asset.absolutePath || item.asset.path)
      const clipName = sanitizeComment(item.clip.name || item.asset.name || fileName)
      const lines = []
      if (incoming) {
        const from = geometry.get(incoming.from)
        const fromOut = from.sourceOut
        lines.push(
          line(reelFor(incoming.from), 'C', 0, fromOut, fromOut, recordIn, recordIn),
          line(reel, 'D', incoming.inFrames + incoming.outFrames, sourceIn, sourceOut, recordIn, recordOut),
          `* FROM CLIP NAME: ${sanitizeComment(incoming.from.clip.name || incoming.from.asset.name)}`,
          `* TO CLIP NAME: ${clipName}`,
        )
      } else if (fadeIn) {
        lines.push(
          line('BL', 'C', 0, 0, 0, recordIn, recordIn),
          line(reel, 'D', fadeIn.frames, sourceIn, sourceOut, recordIn, recordOut),
          '* FROM CLIP NAME: BLACK',
          `* TO CLIP NAME: ${clipName}`,
        )
      } else {
        lines.push(
          line(reel, 'C', 0, sourceIn, sourceOut, recordIn, recordOut),
          `* FROM CLIP NAME: ${clipName}`,
        )
      }
      if (fileName) lines.push(`* SOURCE FILE: ${sanitizeComment(fileName)}`)
      if (Math.abs(item.scale - 1) > 0.0001 || item.reverse) {
        const speedFps = rate.fps * item.scale * (item.reverse ? -1 : 1)
        lines.push(`M2   ${reel.padEnd(8)}       ${formatSpeed(speedFps)}                ${tc(sourceIn)}`)
      }
      pushEvent(recordIn, channelOrder, lines)

      if (fadeOut) {
        pushEvent(recordOut, channelOrder, [
          line(reel, 'C', 0, sourceOut, sourceOut, recordOut, recordOut),
          line('BL', 'D', fadeOut.frames, 0, fadeOut.frames, recordOut, item.endFrame),
          `* FROM CLIP NAME: ${clipName}`,
          '* TO CLIP NAME: BLACK',
        ])
      }
    }
  }

  if (chosenVideo && chosenVideo.enabled !== false) buildTrackEvents(chosenVideo, 'V', 0, true)
  audioEntries.slice(0, AUDIO_CHANNELS.length).forEach((entry, index) => {
    buildTrackEvents(entry, AUDIO_CHANNELS[index], index + 1, false)
  })

  if (nonDissolve.size > 0) {
    warnings.push(`EDL transitions are plain dissolves; ${[...nonDissolve].sort().join(', ')} ${nonDissolve.size === 1 ? 'was' : 'were'} written as a dissolve.`)
  }
  if (audioTransitionCount > 0) warnings.push('Audio transitions are not in the EDL; audio events are cuts.')

  events.sort((a, b) => a.recordIn - b.recordIn || a.channelOrder - b.channelOrder)
  if (events.length > MAX_CMX_EVENTS) {
    warnings.push(`The EDL has ${events.length} events; strict CMX3600 readers stop at ${MAX_CMX_EVENTS}.`)
  }

  const title = sanitizeComment(timelineName || 'Timeline').slice(0, 70) || 'Timeline'
  const output = [
    `TITLE: ${title}`,
    `FCM: ${useDropFrame ? 'DROP FRAME' : 'NON-DROP FRAME'}`,
    '',
  ]
  events.forEach((event, index) => {
    const number = String(index + 1).padStart(3, '0')
    for (const lineText of event.lines) {
      output.push(lineText.startsWith('*') || lineText.startsWith('M2') ? lineText : `${number}  ${lineText}`)
    }
    output.push('')
  })

  return {
    edl: output.join('\r\n'),
    warnings,
    eventCount: events.length,
    videoTrack: chosenVideo
      ? { id: chosenVideo.track.id, name: chosenVideo.track.name || chosenVideo.label, label: chosenVideo.label }
      : null,
    rate: { fps: rate.fps, dropFrame: useDropFrame },
  }
}

export default buildEdl
