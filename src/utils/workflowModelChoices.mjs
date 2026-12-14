// Decide whether a model a workflow needs is installed, from ComfyUI's
// object_info for the loader node. Kept free of renderer imports so it can be
// unit-tested with node --test.

function asStringList(values) {
  if (!Array.isArray(values)) return []
  return values
    .map((value) => String(value || '').trim())
    .filter(Boolean)
}

/**
 * True when the input is a combo (a pick list ComfyUI fills from a folder).
 * Legacy nodes send `[[...choices], {...}]`; V3 nodes send
 * `["COMBO", { options: [...] }]`. A free-form `["STRING", {...}]` input is not
 * a combo: ComfyUI can't tell us what is installed for it.
 */
export function isComboInputSpec(inputSpec) {
  if (!Array.isArray(inputSpec)) return false
  const [first] = inputSpec
  if (Array.isArray(first)) return true
  return typeof first === 'string' && first.toUpperCase() === 'COMBO'
}

export function extractChoiceListFromSpec(inputSpec) {
  if (!inputSpec) return []

  if (Array.isArray(inputSpec)) {
    const [first, second] = inputSpec
    if (Array.isArray(first)) return asStringList(first)
    if (typeof first === 'string' && first.toUpperCase() === 'COMBO' && second && typeof second === 'object') {
      return asStringList(second.options || second.values || second.choices || second.enum)
    }
    if (first && typeof first === 'object') {
      return asStringList(first.values || first.choices || first.options || first.enum)
    }
    return []
  }

  if (typeof inputSpec === 'object') {
    return asStringList(inputSpec.values || inputSpec.choices || inputSpec.options || inputSpec.enum)
  }

  return []
}

export function getInputSpec(nodeSchema, inputKey) {
  const requiredSpec = nodeSchema?.input?.required?.[inputKey]
  if (requiredSpec !== undefined) return requiredSpec
  const optionalSpec = nodeSchema?.input?.optional?.[inputKey]
  if (optionalSpec !== undefined) return optionalSpec
  return null
}

export function modelChoiceBasename(value) {
  const normalized = String(value || '').trim().toLowerCase()
  if (!normalized) return ''
  const parts = normalized.split(/[\\/]+/)
  return parts[parts.length - 1] || ''
}

/**
 * Classify one required model against the loader node's schema.
 * Returns { state: 'present' | 'missing' | 'unresolved', reason }.
 *
 * An empty combo list is a real answer: ComfyUI lists every file in that
 * models folder, so an empty list means none is installed. Only a node schema
 * we don't have, or an input that isn't a combo, leaves the answer open.
 */
export function classifyRequiredModel(nodeSchema, { inputKey, filename } = {}) {
  if (!nodeSchema) return { state: 'unresolved', reason: 'missing-node' }

  const inputSpec = getInputSpec(nodeSchema, inputKey)
  const choices = extractChoiceListFromSpec(inputSpec)

  if (choices.length === 0) {
    if (isComboInputSpec(inputSpec)) return { state: 'missing', reason: 'empty-choice-list' }
    return { state: 'unresolved', reason: 'choices-unavailable' }
  }

  // Match by full value first, then by basename: models organized into
  // subfolders (models/diffusion_models/WAN/...) appear in ComfyUI's choice
  // list as relative paths ("WAN/wan2.2.safetensors"), which still satisfy
  // a pack that asks for the bare filename.
  const lowerFilename = String(filename || '').trim().toLowerCase()
  const installedChoices = new Set(choices.map((item) => item.toLowerCase()))
  const installedBasenames = new Set(choices.map((item) => modelChoiceBasename(item)))
  if (installedChoices.has(lowerFilename) || installedBasenames.has(lowerFilename)) {
    return { state: 'present', reason: '' }
  }
  return { state: 'missing', reason: 'not-in-choice-list' }
}

// A ComfyUI folder adopted for this session only (a Comfy Desktop install the
// setup gate did not save). Dependency checks fall back to it so the on-disk
// model check works when no folder is saved yet.
let sessionComfyRootPath = ''

export function setSessionComfyRootPath(value) {
  sessionComfyRootPath = String(value || '').trim()
}

export function getSessionComfyRootPath() {
  return sessionComfyRootPath
}

/** An explicit option first, then the saved setting, then the session folder. */
export function pickComfyRootPath({ explicit = '', saved = '' } = {}) {
  const fromOption = String(explicit || '').trim()
  if (fromOption) return fromOption
  const fromSetting = String(saved || '').trim()
  if (fromSetting) return fromSetting
  return sessionComfyRootPath
}
