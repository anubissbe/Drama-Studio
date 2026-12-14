/**
 * Which tile the timeline draws for a clip. Generated clips (text, shape,
 * adjustment, compound) each get their own tile; only real media falls
 * through to the image or video filmstrip tile.
 */
export function getTimelineClipTileKind(clip) {
  switch (clip?.type) {
    case 'compound':
    case 'text':
    case 'adjustment':
    case 'shape':
    case 'image':
      return clip.type
    default:
      return 'video'
  }
}
