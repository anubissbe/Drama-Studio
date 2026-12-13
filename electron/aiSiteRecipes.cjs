'use strict'

/**
 * AI site recipes carried in packs (docs/DSPACK_FORMAT.md, `aiSiteRecipes`).
 *
 * A recipe is a prompt preset for Generate › AI Sites: which site, what to
 * make, the shape and a prompt to start from. It is plain data. Nothing in a
 * recipe opens a site or sends a job; the person picks it, reads the filled
 * fields and presses the send button themselves.
 *
 * Validation is strict because the text ends up in a prompt box on a third
 * party site: known site ids only (JOB_SITES), a kind that site makes, a
 * listed aspect, length caps, and no links, markup or scripts anywhere. A
 * recipe that breaks a rule is dropped whole, never repaired.
 */

const { JOB_SITES } = require('./companionLink/jobs.cjs')
const { JOB_ASPECTS } = require('./companionLink/protocol.cjs')

const RECIPE_LIMITS = Object.freeze({
  maxRecipes: 50,
  maxIdChars: 64,
  maxTitleChars: 120,
  maxPromptChars: 4000,
  maxNotesChars: 600,
})

const RECIPE_ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/i

// Links in any form: a scheme ("https://", "javascript:", "data:"…), "www.",
// or a bare domain followed by a path ("example.com/x").
const LINK_PATTERNS = [
  /[a-z][a-z0-9+.-]*:\/\//i,
  /\b(?:javascript|vbscript|livescript)\s*:/i,
  /\b(?:data|file|blob|chrome-extension|ms-[a-z-]+):\S/i,
  /\bwww\./i,
  /\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}\//i,
]
// Markup and script: any tag, an inline event handler, a template expression
// some sites would evaluate.
const SCRIPT_PATTERNS = [
  /<\s*[a-z!/?]/i,
  /\bon[a-z]+\s*=/i,
  /\$\{/,
  /\beval\s*\(/i,
  /\b(?:document|window)\.[a-z]/i,
]

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

// Control characters other than tab and newline are removed; CRLF becomes LF.
const cleanMultiline = (value) => String(value).replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '')
const cleanLine = (value) => String(value).replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim()

/** Does free text carry a link, markup or script? */
function hasUnsafeText(text) {
  const value = String(text || '')
  return LINK_PATTERNS.some((pattern) => pattern.test(value)) || SCRIPT_PATTERNS.some((pattern) => pattern.test(value))
}

/**
 * Check one recipe. Unknown fields are ignored.
 * @returns {{ ok: true, recipe: object } | { ok: false, reason: string }}
 */
function validateAiSiteRecipe(raw, { sites = JOB_SITES, limits = RECIPE_LIMITS } = {}) {
  if (!isPlainObject(raw)) return { ok: false, reason: 'not-an-object' }

  if (typeof raw.id !== 'string') return { ok: false, reason: 'id' }
  const id = raw.id.trim()
  if (!id || id.length > limits.maxIdChars || !RECIPE_ID_PATTERN.test(id)) return { ok: false, reason: 'id' }

  if (typeof raw.title !== 'string') return { ok: false, reason: 'title' }
  const title = cleanLine(raw.title)
  if (!title || title.length > limits.maxTitleChars) return { ok: false, reason: 'title' }

  if (typeof raw.siteId !== 'string') return { ok: false, reason: 'site' }
  const site = sites.find((item) => item.id === raw.siteId.trim()) || null
  if (!site) return { ok: false, reason: 'site' }

  let kind = site.kinds[0]
  if (raw.kind !== undefined && raw.kind !== null && raw.kind !== '') {
    if (typeof raw.kind !== 'string' || !site.kinds.includes(raw.kind.trim())) return { ok: false, reason: 'kind' }
    kind = raw.kind.trim()
  }

  let aspect = ''
  if (raw.aspect !== undefined && raw.aspect !== null && raw.aspect !== '') {
    // Songs have no shape.
    if (kind === 'audio' || typeof raw.aspect !== 'string' || !JOB_ASPECTS.includes(raw.aspect.trim())) return { ok: false, reason: 'aspect' }
    aspect = raw.aspect.trim()
  }

  if (typeof raw.promptTemplate !== 'string') return { ok: false, reason: 'prompt' }
  const promptTemplate = cleanMultiline(raw.promptTemplate).trim()
  if (!promptTemplate || promptTemplate.length > limits.maxPromptChars) return { ok: false, reason: 'prompt' }

  let notes = ''
  if (raw.notes !== undefined && raw.notes !== null && raw.notes !== '') {
    if (typeof raw.notes !== 'string') return { ok: false, reason: 'notes' }
    notes = cleanMultiline(raw.notes).trim()
    if (notes.length > limits.maxNotesChars) return { ok: false, reason: 'notes' }
  }

  if ([id, title, promptTemplate, notes].some(hasUnsafeText)) return { ok: false, reason: 'unsafe-text' }

  return { ok: true, recipe: { id, title, siteId: site.id, kind, aspect, promptTemplate, notes } }
}

/**
 * Check a pack's `aiSiteRecipes` list. Returns the recipes that pass, in
 * order, and why the others were dropped. Ids are unique per pack (case
 * ignored); past the cap the rest are dropped.
 * @returns {{ recipes: object[], rejected: Array<{ index: number, id: string, reason: string }> }}
 */
function validateAiSiteRecipes(list, options = {}) {
  const limits = options.limits || RECIPE_LIMITS
  const recipes = []
  const rejected = []
  if (list === undefined || list === null) return { recipes, rejected }
  if (!Array.isArray(list)) return { recipes, rejected: [{ index: -1, id: '', reason: 'not-a-list' }] }
  const seen = new Set()
  list.forEach((raw, index) => {
    const rawId = isPlainObject(raw) && typeof raw.id === 'string' ? raw.id.slice(0, limits.maxIdChars) : ''
    if (recipes.length >= limits.maxRecipes) { rejected.push({ index, id: rawId, reason: 'too-many' }); return }
    const checked = validateAiSiteRecipe(raw, options)
    if (!checked.ok) { rejected.push({ index, id: rawId, reason: checked.reason }); return }
    const key = checked.recipe.id.toLowerCase()
    if (seen.has(key)) { rejected.push({ index, id: rawId, reason: 'duplicate' }); return }
    seen.add(key)
    recipes.push(checked.recipe)
  })
  return { recipes, rejected }
}

/** Display label for a site id (for the review and the picker). */
const aiSiteLabel = (siteId, sites = JOB_SITES) => sites.find((site) => site.id === siteId)?.label || ''

module.exports = {
  RECIPE_LIMITS,
  aiSiteLabel,
  hasUnsafeText,
  validateAiSiteRecipe,
  validateAiSiteRecipes,
}
