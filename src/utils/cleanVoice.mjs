// Clean voice: per-clip descriptor for the cleaned copy of a clip's audio.
// The rendered file lives in the project (cache/clean_voice/<key>.wav); the
// clip keeps its original asset, so turning Clean voice off restores the
// original instantly and every editing path (trim, split, speed, linking)
// keeps working on the same source timing. electron/audioClean.cjs owns the
// render and mirrors CLEAN_VOICE_PATH_PATTERN (kept in sync by tests).

export const CLEAN_VOICE_VERSION = 1
export const CLEAN_VOICE_PRESET_IDS = Object.freeze(['light', 'medium', 'strong'])
export const CLEAN_VOICE_PRESET_LABELS = Object.freeze({ light: 'Light', medium: 'Medium', strong: 'Strong' })
export const CLEAN_VOICE_DEFAULT_PRESET = 'medium'
export const CLEAN_VOICE_PATH_PATTERN = /^cache\/clean_voice\/[a-f0-9]{16,64}\.(wav|mp3)$/

export const normalizeCleanVoicePreset = value => (
  CLEAN_VOICE_PRESET_IDS.includes(value) ? value : CLEAN_VOICE_DEFAULT_PRESET
)

export const isSafeCleanVoicePath = value => typeof value === 'string' && CLEAN_VOICE_PATH_PATTERN.test(value)

/** Persisted shape, or null when the value carries no usable cleaned file. */
export function normalizeCleanVoice(value) {
  if (!value || typeof value !== 'object' || !isSafeCleanVoicePath(value.path)) return null
  const mode = value.mode === 'studio' ? 'studio' : 'local'
  return {
    version: CLEAN_VOICE_VERSION,
    enabled: value.enabled === true,
    mode,
    preset: mode === 'studio' ? 'studio' : normalizeCleanVoicePreset(value.preset),
    path: value.path,
    key: typeof value.key === 'string' ? value.key.slice(0, 64) : null,
  }
}

/** Project-relative cleaned file a clip should play, or null for the original. */
export function getActiveCleanVoicePath(clip) {
  const cleanVoice = clip?.cleanVoice
  if (!cleanVoice || cleanVoice.enabled !== true) return null
  return isSafeCleanVoicePath(cleanVoice.path) ? cleanVoice.path : null
}

const encodeSegment = segment => encodeURIComponent(segment).replace(/%2C/gi, ',')

/** Synchronous file:// URL for a project-relative file (Windows, UNC, POSIX). */
export function buildProjectFileUrl(projectPath, relativePath) {
  if (typeof projectPath !== 'string' || !projectPath || typeof relativePath !== 'string' || !relativePath) return null
  const base = projectPath.replace(/\\/g, '/').replace(/\/+$/, '')
  const full = `${base}/${relativePath.replace(/^\/+/, '')}`
  const drive = /^([a-zA-Z]:)(\/.*)$/.exec(full)
  if (drive) return `file:///${drive[1]}${drive[2].split('/').map(encodeSegment).join('/')}`
  if (full.startsWith('//')) {
    const [host, ...rest] = full.slice(2).split('/')
    return `file://${host}/${rest.map(encodeSegment).join('/')}`
  }
  if (full.startsWith('/')) return `file://${full.split('/').map(encodeSegment).join('/')}`
  return null
}

/** URL of the cleaned file a clip plays, or null when Clean voice is off. */
export function getCleanVoiceUrl(clip, projectPath) {
  const relativePath = getActiveCleanVoicePath(clip)
  return relativePath ? buildProjectFileUrl(projectPath, relativePath) : null
}

/**
 * Audio clips Clean voice acts on for a selected clip: the clip itself when
 * it is an audio clip on an audio track, or the audio clips linked to a
 * video clip (same link group, else the same asset on an audio track).
 */
export function getCleanVoiceTargets(clip, clips = [], tracks = []) {
  if (!clip) return []
  const trackById = new Map((tracks || []).map(track => [track.id, track]))
  const isAudioTrackClip = candidate => trackById.get(candidate?.trackId)?.type === 'audio'
    && (candidate.type === 'audio' || candidate.type === 'video')
  if (isAudioTrackClip(clip)) return [clip]
  if (clip.type !== 'video') return []
  const linkGroupId = typeof clip.linkGroupId === 'string' && clip.linkGroupId ? clip.linkGroupId : null
  const linked = (clips || []).filter(candidate => candidate !== clip && isAudioTrackClip(candidate)
    && (linkGroupId ? candidate.linkGroupId === linkGroupId : candidate.assetId === clip.assetId))
  return linked
}

const AUDIO_OUTPUT_EXTENSION = /\.(mp3|wav|flac|ogg|m4a)$/i

/** The vocal-stem file a ComfyUI history entry produced for our prefix. */
export function findCleanVoiceStudioOutput(outputs, prefix = '') {
  if (!outputs || typeof outputs !== 'object') return null
  const wanted = String(prefix || '').split('/').pop().toLowerCase()
  for (const nodeOutput of Object.values(outputs)) {
    if (!nodeOutput || typeof nodeOutput !== 'object') continue
    for (const items of Object.values(nodeOutput)) {
      if (!Array.isArray(items)) continue
      for (const item of items) {
        const filename = typeof item?.filename === 'string' ? item.filename : ''
        if (!AUDIO_OUTPUT_EXTENSION.test(filename)) continue
        if (wanted && !filename.toLowerCase().startsWith(wanted)) continue
        return { filename, subfolder: String(item.subfolder || ''), type: String(item.type || 'output') }
      }
    }
  }
  return null
}
