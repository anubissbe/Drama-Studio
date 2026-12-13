/**
 * Generate › AI Sites › "From packs": turn an AI site recipe kept from an
 * imported pack (electron/aiSiteRecipes.cjs checks it in main) into the
 * dialog's fields. Filling the fields sends nothing; the person still
 * presses the send button. No React, no Electron.
 */

export const DIALOG_ASPECTS = Object.freeze(['16:9', '9:16', '1:1', '4:3', '3:4'])

/** Recipes grouped by the pack they came from, in the order given. */
export function groupRecipesByPack(recipes) {
  const groups = []
  const byPack = new Map()
  for (const recipe of Array.isArray(recipes) ? recipes : []) {
    if (!recipe || typeof recipe.key !== 'string' || !recipe.key) continue
    const packKey = String(recipe.packSlug || recipe.packName || '')
    if (!byPack.has(packKey)) {
      const group = { packSlug: packKey, packName: String(recipe.packName || recipe.packSlug || ''), recipes: [] }
      byPack.set(packKey, group)
      groups.push(group)
    }
    byPack.get(packKey).recipes.push(recipe)
  }
  return groups
}

/** Only recipes whose site this Drama Studio knows (the site list comes from main). */
export function usableRecipes(recipes, sites) {
  const known = new Map((Array.isArray(sites) ? sites : []).map((site) => [site.id, site]))
  return (Array.isArray(recipes) ? recipes : []).filter((recipe) => {
    const site = known.get(recipe?.siteId)
    return Boolean(site) && (!recipe.kind || site.kinds.includes(recipe.kind))
  })
}

/**
 * The dialog fields a recipe sets, or null when its site is not offered.
 * Songs start in simple mode with the recipe as the song description.
 * @returns {{ siteId: string, kind: string, aspect: string|null, prompt: string, songMode: 'simple'|null } | null}
 */
export function applyAiSiteRecipe(recipe, sites) {
  if (!recipe || typeof recipe !== 'object') return null
  const site = (Array.isArray(sites) ? sites : []).find((item) => item.id === recipe.siteId)
  if (!site || !Array.isArray(site.kinds) || !site.kinds.length) return null
  const kind = site.kinds.includes(recipe.kind) ? recipe.kind : site.kinds[0]
  const aspect = kind !== 'audio' && DIALOG_ASPECTS.includes(recipe.aspect) ? recipe.aspect : null
  return {
    siteId: site.id,
    kind,
    aspect,
    prompt: typeof recipe.promptTemplate === 'string' ? recipe.promptTemplate : '',
    songMode: kind === 'audio' ? 'simple' : null,
  }
}
