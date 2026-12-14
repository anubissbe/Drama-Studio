/**
 * Column layout for the Assets panel list view. The full layout has four
 * fixed columns (Type, Source, Date, actions: 222px plus gaps); at the default
 * 280px panel that left the Name column about 20px wide, so names vanished and
 * the Type text was drawn over the thumbnails. Below the threshold the list
 * keeps Name, Type and the actions only.
 *
 * Class strings are spelled out in full so Tailwind can see them.
 */

export const ASSET_LIST_FULL_MIN_WIDTH = 400

const FULL_COLUMNS = 'grid-cols-[minmax(0,1fr)_64px_44px_86px_28px]'
const COMPACT_COLUMNS = 'grid-cols-[minmax(0,1fr)_48px_32px]'

export function getAssetListLayout(width) {
  const measured = Number(width)
  // Unmeasured (first render): assume the narrow default panel.
  const compact = !Number.isFinite(measured) || measured <= 0 || measured < ASSET_LIST_FULL_MIN_WIDTH
  return {
    compact,
    gridColumns: compact ? COMPACT_COLUMNS : FULL_COLUMNS,
    // Source and Date cells: hidden (removed from the grid flow) when compact.
    optionalColumnClass: compact ? 'hidden' : '',
  }
}
