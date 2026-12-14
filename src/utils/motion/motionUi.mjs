// Motion Studio: shared class strings for MotionStudioWorkspace.jsx.
//
// FIELD_BASE_CLASS has no width: a field adds its own. Tailwind does not let
// the later of two width classes win (both live in one layer, ordered by the
// stylesheet), so `w-full ... w-28` gave the Elements role dropdown the whole
// row and the file name was 0 px wide.

export const FIELD_BASE_CLASS = 'rounded-md border border-sf-dark-600 bg-sf-dark-900 px-2.5 py-1.5 text-xs text-sf-text-primary placeholder:text-sf-text-muted focus:border-sf-accent focus:outline-hidden'

/** The narrow role dropdown in each Elements row; the file name takes the rest. */
export const ROLE_SELECT_CLASS = `w-28 shrink-0 ${FIELD_BASE_CLASS}`
