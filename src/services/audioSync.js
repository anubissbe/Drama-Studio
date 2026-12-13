/**
 * Sync by sound, renderer side. Decoding and cross-correlation run in the
 * Electron main process (bounded worker); this only sends source ranges and
 * gets offsets + confidence back. Works without ComfyUI.
 */
export async function requestAudioSyncOffsets(request, bridge = globalThis.window?.electronAPI ?? null) {
  if (typeof bridge?.syncAudioBySound !== 'function') {
    throw new Error('Sync by sound needs the Drama Studio desktop app. Restart or update Drama Studio and try again.')
  }
  const response = await bridge.syncAudioBySound(request)
  if (!response?.success || !Array.isArray(response.sync?.results)) {
    const error = new Error(response?.error || 'Could not compare the clips\' sound.')
    if (typeof response?.code === 'string') error.code = response.code
    throw error
  }
  return response.sync.results
}
