// Model slot overrides for bundled local workflows (CIVITAI_INTEGRATION.md §10.2).
//
// A bundled graph pins its models by filename. A "slot" is one model choice a
// creator can swap: the diffusion model, a LoRA, the text encoder or the
// checkpoint. Slots are keyed by kind + the bundled default filename, so one
// checkpoint that three LTX loader nodes share is one row in the UI, and an
// override silently stops applying (instead of hitting the wrong node) if a
// future bundled graph ships a different default.
//
// Pure module: no DOM, no storage, no IPC. Shared by the renderer and tests.

export const MODEL_SLOT_KINDS = Object.freeze(['checkpoint', 'unet', 'lora', 'clip'])

// ComfyUI model folder each kind is listed from. The main process adds the
// usual aliases (diffusion_models ↔ unet, text_encoders ↔ clip) and any
// extra_model_paths.yaml entries.
export const MODEL_SLOT_FOLDERS = Object.freeze({
  checkpoint: 'checkpoints',
  unet: 'diffusion_models',
  lora: 'loras',
  clip: 'text_encoders',
})

// class_type -> { inputName: kind }. Only loaders whose input is a plain
// filename from one ComfyUI model folder; anything richer (Power Lora Loader,
// GGUF loaders) stays as the bundled graph has it.
const SLOT_INPUTS_BY_CLASS = Object.freeze({
  CheckpointLoaderSimple: Object.freeze({ ckpt_name: 'checkpoint' }),
  LTXVAudioVAELoader: Object.freeze({ ckpt_name: 'checkpoint' }),
  LTXAVTextEncoderLoader: Object.freeze({ ckpt_name: 'checkpoint', text_encoder: 'clip' }),
  UNETLoader: Object.freeze({ unet_name: 'unet' }),
  LoraLoader: Object.freeze({ lora_name: 'lora' }),
  LoraLoaderModelOnly: Object.freeze({ lora_name: 'lora' }),
  CLIPLoader: Object.freeze({ clip_name: 'clip' }),
  DualCLIPLoader: Object.freeze({ clip_name1: 'clip', clip_name2: 'clip' }),
})

const MODEL_FILE_PATTERN = /\.(safetensors|sft|ckpt|pt|pth|bin|gguf)$/i
const MAX_FILENAME_LENGTH = 512
const MAX_OVERRIDES_PER_WORKFLOW = 64
const MAX_WORKFLOWS = 200

export function isModelFilename(value) {
  return typeof value === 'string' && MODEL_FILE_PATTERN.test(value.trim())
}

// A filename ComfyUI could list for a loader: relative, no traversal, a model
// extension. ComfyUI validates the value against its own list on queue; this
// keeps junk out of storage and out of the graph.
export function sanitizeModelFilename(value) {
  if (typeof value !== 'string') return ''
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > MAX_FILENAME_LENGTH) return ''
  if (!MODEL_FILE_PATTERN.test(trimmed)) return ''
  if (/^[a-zA-Z]:/.test(trimmed) || /^[\\/]/.test(trimmed)) return ''
  if (trimmed.split(/[\\/]/).some((segment) => segment === '..' || segment === '.')) return ''
  if ([...trimmed].some((char) => char.charCodeAt(0) < 0x20)) return ''
  return trimmed
}

export function makeModelSlotKey(kind, defaultValue) {
  return `${kind}:${defaultValue}`
}

function isApiFormatGraph(workflow) {
  return Boolean(workflow) && typeof workflow === 'object' && !Array.isArray(workflow) && !Array.isArray(workflow.nodes)
}

function compareNodeIds(a, b) {
  return String(a).localeCompare(String(b), 'en', { numeric: true })
}

// Lists the swappable model slots of an API-format graph, grouped by
// kind + default filename, in a stable order (kind order, then first node id).
export function findModelSlots(workflow) {
  if (!isApiFormatGraph(workflow)) return []
  const slotsByKey = new Map()
  const nodeIds = Object.keys(workflow).sort(compareNodeIds)
  for (const nodeId of nodeIds) {
    const node = workflow[nodeId]
    const slotInputs = SLOT_INPUTS_BY_CLASS[node?.class_type]
    if (!slotInputs || !node.inputs || typeof node.inputs !== 'object') continue
    for (const [input, kind] of Object.entries(slotInputs)) {
      const value = node.inputs[input]
      // Linked inputs (arrays) are driven by another node; leave them alone.
      if (!isModelFilename(value)) continue
      const defaultValue = value.trim()
      const key = makeModelSlotKey(kind, defaultValue)
      let slot = slotsByKey.get(key)
      if (!slot) {
        slot = {
          key,
          kind,
          folder: MODEL_SLOT_FOLDERS[kind],
          defaultValue,
          title: String(node?._meta?.title || '').trim(),
          targets: [],
        }
        slotsByKey.set(key, slot)
      }
      slot.targets.push({ nodeId, input })
    }
  }
  return [...slotsByKey.values()].sort((a, b) => (
    MODEL_SLOT_KINDS.indexOf(a.kind) - MODEL_SLOT_KINDS.indexOf(b.kind)
    || compareNodeIds(a.targets[0].nodeId, b.targets[0].nodeId)
  ))
}

// Keeps only overrides that are valid filenames and differ from nothing in
// particular; slot keys are validated against the graph when applied.
export function normalizeModelSlotOverrides(raw) {
  const result = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  let count = 0
  for (const [key, value] of Object.entries(raw)) {
    if (count >= MAX_OVERRIDES_PER_WORKFLOW) break
    const kind = String(key).split(':', 1)[0]
    if (!MODEL_SLOT_KINDS.includes(kind) || String(key).length > MAX_FILENAME_LENGTH + 16) continue
    const filename = sanitizeModelFilename(value)
    if (!filename) continue
    result[key] = filename
    count += 1
  }
  return result
}

// Returns a new graph with the overrides written into the slot inputs, plus
// a list of what changed. Nodes, links and every other input are untouched;
// an override whose slot is not in this graph is ignored.
export function applyModelSlotOverrides(workflow, overrides) {
  const normalized = normalizeModelSlotOverrides(overrides)
  if (!isApiFormatGraph(workflow) || Object.keys(normalized).length === 0) {
    return { workflow, applied: [] }
  }
  const slots = findModelSlots(workflow)
  const applied = []
  let next = null
  for (const slot of slots) {
    const override = normalized[slot.key]
    if (!override || override === slot.defaultValue) continue
    if (!next) next = { ...workflow }
    for (const { nodeId, input } of slot.targets) {
      const node = next[nodeId]
      next[nodeId] = { ...node, inputs: { ...node.inputs, [input]: override } }
    }
    applied.push({ key: slot.key, kind: slot.kind, from: slot.defaultValue, to: override })
  }
  return { workflow: next || workflow, applied }
}

// Files from a folder listing that fit a slot: model extensions only, sorted
// case-insensitively, the bundled default first so it is always choosable.
export function compatibleModelFiles(listing, slot) {
  const seen = new Set()
  const files = []
  const add = (value) => {
    const filename = sanitizeModelFilename(value)
    if (!filename) return
    const lower = filename.toLowerCase()
    if (seen.has(lower)) return
    seen.add(lower)
    files.push(filename)
  }
  const sorted = (Array.isArray(listing) ? listing : [])
    .filter((value) => typeof value === 'string')
    .slice()
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base', numeric: true }))
  if (slot?.defaultValue) add(slot.defaultValue)
  sorted.forEach(add)
  return files
}

// The persisted store: { [workflowId]: { [slotKey]: filename } }.
export function normalizeModelOverrideStore(raw) {
  const result = {}
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return result
  let count = 0
  for (const [workflowId, overrides] of Object.entries(raw)) {
    if (count >= MAX_WORKFLOWS) break
    const id = String(workflowId || '').trim()
    if (!id || id.length > 200) continue
    const normalized = normalizeModelSlotOverrides(overrides)
    if (Object.keys(normalized).length === 0) continue
    result[id] = normalized
    count += 1
  }
  return result
}

// Sets (or, with an empty filename, clears) one slot override. Returns a new store.
export function updateModelOverrideStore(store, workflowId, slotKey, filename) {
  const current = normalizeModelOverrideStore(store)
  const id = String(workflowId || '').trim()
  if (!id || !slotKey) return current
  const nextOverrides = { ...(current[id] || {}) }
  const clean = sanitizeModelFilename(filename)
  if (clean) {
    nextOverrides[slotKey] = clean
  } else {
    delete nextOverrides[slotKey]
  }
  const next = { ...current, [id]: nextOverrides }
  return normalizeModelOverrideStore(next)
}

// The slot kind a loader input belongs to, or '' when it is not a swappable slot.
export function modelSlotKindFor(classType, inputKey) {
  const slotInputs = SLOT_INPUTS_BY_CLASS[String(classType || '').trim()]
  return (slotInputs && slotInputs[String(inputKey || '').trim()]) || ''
}

// Rewrites a dependency pack's required models for the creator's slot
// overrides: a required file whose slot is overridden is replaced by the
// chosen file (in that slot's model folder), so the dependency check asks for
// what will actually be queued instead of the bundled default it replaced.
// Entries are { classType, inputKey, filename, targetSubdir, ... }; two
// overridden entries that collapse onto the same chosen file are kept once.
export function applyModelSlotOverridesToRequirements(requiredModels, overrides) {
  const list = Array.isArray(requiredModels) ? requiredModels : []
  const normalized = normalizeModelSlotOverrides(overrides)
  if (Object.keys(normalized).length === 0) return list
  const seen = new Set()
  const out = []
  for (const model of list) {
    let next = model
    const kind = modelSlotKindFor(model?.classType, model?.inputKey)
    const filename = String(model?.filename || '').trim()
    if (kind && filename) {
      const override = normalized[makeModelSlotKey(kind, filename)]
      if (override && override !== filename) {
        next = {
          ...model,
          filename: override,
          targetSubdir: MODEL_SLOT_FOLDERS[kind] || model.targetSubdir || '',
          overrides: filename,
        }
      }
    }
    if (next !== model) {
      const dedupeKey = `${next.classType}|${next.inputKey}|${String(next.filename).toLowerCase()}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)
    }
    out.push(next)
  }
  return out
}
