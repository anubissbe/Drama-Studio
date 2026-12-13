// Disposable worker for "Sync by sound": decodes each clip's range to 8 kHz
// mono, builds onset envelopes and cross-correlates every clip against the
// reference. Posts back offsets and confidence only, never audio.
const { parentPort, workerData } = require('worker_threads')
const { pathToFileURL } = require('url')
const { createAnalysisProcessState, decodeAnalysisAudio } = require('./audioAnalysisCore.cjs')

const state = createAnalysisProcessState((action, pid) => parentPort.postMessage({ type: `child-${action}`, pid }))
parentPort.on('message', (message) => { if (message?.type === 'cancel') state.cancel() })
parentPort.on('close', () => state.cancel())

async function decodeMono(range) {
  const audio = await decodeAnalysisAudio({
    inputPaths: range.inputPaths, options: range.options, state,
    ffmpegPath: workerData.ffmpegPath, ffprobePath: workerData.ffprobePath,
    sampleRate: workerData.sampleRate, maxChannels: 1,
  })
  return { samples: audio.getChannelData(0), sampleRate: audio.sampleRate, durationSeconds: audio.length / audio.sampleRate }
}

async function run() {
  try {
    const { buildSyncEnvelope, findAudioSyncOffset } = await import(pathToFileURL(workerData.dspPath).href)
    const reference = await decodeMono(workerData.reference)
    const referenceEnvelope = buildSyncEnvelope(reference.samples, reference.sampleRate)
    reference.samples = null
    const results = []
    for (const other of workerData.others) {
      try {
        const decoded = await decodeMono(other)
        const envelope = buildSyncEnvelope(decoded.samples, decoded.sampleRate)
        const match = findAudioSyncOffset(referenceEnvelope.envelope, envelope.envelope, {
          rate: referenceEnvelope.rate, minLagSeconds: other.minLagSeconds, maxLagSeconds: other.maxLagSeconds,
        })
        results.push({ success: true, durationSeconds: decoded.durationSeconds, ...match })
      } catch (error) {
        if (error?.code === 'AUDIO_ANALYSIS_CANCELLED') throw error
        results.push({ success: false, error: error?.message || 'Could not read this clip\'s sound.', code: error?.code || 'AUDIO_SYNC_FAILED' })
      }
    }
    parentPort.postMessage({ type: 'result', result: { success: true, sync: { referenceDurationSeconds: reference.durationSeconds, results } } })
  } catch (error) {
    parentPort.postMessage({ type: 'result', result: {
      success: false, error: error?.message || 'Sync by sound failed.', code: error?.code || 'AUDIO_SYNC_FAILED',
    } })
  } finally {
    state.cancel()
    parentPort.close()
  }
}

run()
