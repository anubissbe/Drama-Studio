// Thumbnail sprite state that must not outlive the session.
//
// `spriteGenerating` is a live job flag. Saved into a project it survived a
// quit or crash mid-job and left the asset stuck on "Generating..." for good,
// with the regenerate menu item disabled. Sprite `blob:` URLs and Blob
// objects die with the renderer, so the saved record keeps only the
// on-disk `spritePath` and frame metadata; the URL is re-resolved on load.

const isBlobUrl = (value) => typeof value === 'string' && value.startsWith('blob:')

export function stripSessionSpriteFields(asset) {
  if (!asset || typeof asset !== 'object') return asset
  const hasFlag = Object.prototype.hasOwnProperty.call(asset, 'spriteGenerating')
  const sprite = asset.sprite
  const spriteNeedsClean = sprite && typeof sprite === 'object'
    && (isBlobUrl(sprite.url) || Object.prototype.hasOwnProperty.call(sprite, 'blob'))
  if (!hasFlag && !spriteNeedsClean) return asset
  const next = { ...asset }
  delete next.spriteGenerating
  if (spriteNeedsClean) {
    const { blob: _blob, ...rest } = sprite
    next.sprite = isBlobUrl(rest.url) ? { ...rest, url: undefined } : rest
  }
  return next
}

// Video assets whose saved sprite was still being made when the project was
// last saved (an interrupted job) or whose sprite file must be re-resolved.
export function planSpriteResume(savedAssets = []) {
  const reload = []
  const regenerate = []
  for (const asset of savedAssets || []) {
    if (!asset?.id || asset.type !== 'video') continue
    if (asset.sprite?.spritePath) reload.push(asset.id)
    else if (asset.spriteGenerating === true) regenerate.push(asset.id)
  }
  return { reload, regenerate }
}

// Seek a media element and wait for the frame. `seeked` and animation frames
// can both stall (hidden window, decoder hiccup), so each wait has a timeout
// and a timer fallback instead of hanging the sprite queue forever.
export function seekVideoForFrame(video, time, {
  timeoutMs = 4000,
  nextFrame = (callback) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(callback) : setTimeout(callback, 16)),
  frameFallbackMs = 100,
} = {}) {
  return new Promise((resolve, reject) => {
    let settled = false
    let timer = null
    const finish = (error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      video.removeEventListener('seeked', onSeeked)
      if (error) reject(error)
      else resolve()
    }
    const onSeeked = () => {
      video.removeEventListener('seeked', onSeeked)
      const fallback = setTimeout(() => finish(), frameFallbackMs)
      nextFrame(() => nextFrame(() => { clearTimeout(fallback); finish() }))
    }
    timer = setTimeout(() => finish(new Error(`Seek to ${time}s timed out`)), timeoutMs)
    video.addEventListener('seeked', onSeeked)
    video.currentTime = time
  })
}

export function withTimeout(promise, timeoutMs, message = 'Timed out') {
  let timer = null
  return Promise.race([
    promise,
    new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), timeoutMs) }),
  ]).finally(() => clearTimeout(timer))
}
