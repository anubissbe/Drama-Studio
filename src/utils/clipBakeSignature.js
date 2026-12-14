import { getFrameSamplingSignature } from './frameSampling'
import { getStabilizationSignature } from './stabilization.mjs'

/**
 * Content signature for per-clip render bakes.
 *
 * A full bake (cacheKind 'full') is valid only while the clip's
 * bake-relevant content matches what was rendered. Rather than patching
 * every store mutation to invalidate caches (and hoping future mutations
 * remember to), consumers compare the signature captured at render time
 * against the clip's current signature. Store mutations always produce new
 * clip objects (zustand immutability), so a WeakMap memo makes the check
 * O(1) per clip version — cheap enough for per-frame render paths.
 *
 * Deliberately EXCLUDED from the signature: startTime/trackId (moving a
 * clip doesn't change its baked pixels), opacity/blendMode (kept live by
 * the bake contract), and transitions (composited live over the bake).
 */
const clipBakeSignatureCache = new WeakMap()
const legacyClipBakeSignatureCache = new WeakMap()

// The clip's own `url` is a copy of its asset's session URL (a blob: or an
// absolute file:// path) and is not saved with the project, so a clip with
// an asset is identified by its assetId alone. Bakes signed before that
// (with the url) still count as fresh while the clip keeps that url.
const buildClipBakeSignature = (clip, legacyUrl) => {
  const transform = clip.transform || {}
  return JSON.stringify({
    type: clip.type,
    assetId: clip.assetId || null,
    url: legacyUrl || !clip.assetId ? (clip.url || null) : null,
    duration: clip.duration,
    trimStart: clip.trimStart ?? null,
    trimEnd: clip.trimEnd ?? null,
    sourceTimeScale: clip.sourceTimeScale ?? null,
    speed: clip.speed ?? null,
    reverse: !!clip.reverse,
    frameSampling: getFrameSamplingSignature(clip),
    // Undefined (and so omitted) while Stabilize is off: existing bakes stay fresh.
    stabilization: getStabilizationSignature(clip),
    // Opacity/blendMode stay live; everything else about the transform is baked.
    transform: { ...transform, opacity: undefined, blendMode: undefined },
    keyframes: clip.keyframes || null,
    effects: clip.effects || null,
    adjustments: clip.adjustments || null,
    shapeMask: clip.shapeMask || null,
    bypass: clip.bypass || null,
    text: clip.text ?? null,
    textProperties: clip.textProperties || null,
    shapeProperties: clip.shapeProperties || null,
    captions: clip.captions || null,
  })
}

export const getClipBakeSignature = (clip) => {
  if (!clip || typeof clip !== 'object') return ''
  const cached = clipBakeSignatureCache.get(clip)
  if (cached !== undefined) return cached
  const signature = buildClipBakeSignature(clip, false)
  clipBakeSignatureCache.set(clip, signature)
  return signature
}

/** The signature format used before clip URLs were left out for asset clips. */
export const getLegacyClipBakeSignature = (clip) => {
  if (!clip || typeof clip !== 'object') return ''
  const cached = legacyClipBakeSignatureCache.get(clip)
  if (cached !== undefined) return cached
  const signature = buildClipBakeSignature(clip, true)
  legacyClipBakeSignatureCache.set(clip, signature)
  return signature
}

const isSessionOrAbsoluteUrl = (value) => typeof value === 'string' && /^(blob|file):/i.test(value)

/**
 * Drop the per-clip media URL copies that must not be saved: blob: URLs die
 * with the session, and for a clip with an asset an absolute file:// URL
 * points into whichever folder the project was in when the clip was added
 * (in a copied project: the original). The asset owns the real reference.
 * A full bake signed with the old url is re-signed so it stays fresh.
 */
export const stripClipSessionMediaUrls = (clip) => {
  if (!clip || typeof clip !== 'object') return clip
  const dropUrl = isSessionOrAbsoluteUrl(clip.url) && (clip.assetId || /^blob:/i.test(clip.url))
  const dropThumbnail = isSessionOrAbsoluteUrl(clip.thumbnail) && (clip.assetId || /^blob:/i.test(clip.thumbnail))
  if (!dropUrl && !dropThumbnail) return clip
  const next = { ...clip }
  if (dropUrl) delete next.url
  if (dropThumbnail) delete next.thumbnail
  if (clip.cacheSignature && clip.cacheSignature === getLegacyClipBakeSignature(clip)) {
    next.cacheSignature = getClipBakeSignature(next)
  }
  return next
}

/** A full bake is fresh only when its stored signature matches the clip's current content. */
export const isFullBakeFresh = (clip) => (
  !!clip
  && clip.cacheStatus === 'cached'
  && clip.cacheKind === 'full'
  && !!clip.cacheUrl
  && !!clip.cacheSignature
  && (clip.cacheSignature === getClipBakeSignature(clip) || clip.cacheSignature === getLegacyClipBakeSignature(clip))
)
