// Input binding for Comfy Cloud runs.
//
// A bundled workflow (Generate › Local) is a fixed API-format graph. The app
// edits it for a local run — prompt, seed and the uploaded reference image —
// and Comfy Cloud needs exactly those edits in the graph it receives. These
// helpers are pure so the patching is testable without a ComfyUI or a Cloud
// account.

/** Uploaded media, as ComfyUI names it in a LoadImage widget. */
function referenceName(upload) {
  const value = String(upload?.reference || upload?.name || '').trim()
  return value
}

/**
 * Point every LoadImage node at the uploaded file and set the seeds the user
 * chose. Anything else (prompts baked into the graph, model names) is left
 * alone: the graph is the workflow's own definition.
 */
export function applyCloudRunInputs(graph, { imageReference = '', seed = null } = {}) {
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
    throw new Error('That workflow has no API-format graph to send to Comfy Cloud.')
  }
  const next = JSON.parse(JSON.stringify(graph))
  const image = referenceName({ reference: imageReference })
  const seedValue = Number(seed)
  // Number(null) is 0, so an unset seed has to be rejected before the cast.
  const hasSeed = seed !== null && seed !== undefined && seed !== '' && Number.isFinite(seedValue)
  let imageNodes = 0
  let seedNodes = 0

  for (const node of Object.values(next)) {
    if (!node || typeof node !== 'object') continue
    const classType = String(node.class_type || '')
    const inputs = node.inputs && typeof node.inputs === 'object' ? node.inputs : null
    if (!inputs) continue

    if (classType === 'LoadImage' && image && Object.prototype.hasOwnProperty.call(inputs, 'image')) {
      inputs.image = image
      imageNodes += 1
      continue
    }

    if (!hasSeed) continue
    for (const key of ['seed', 'noise_seed']) {
      if (Object.prototype.hasOwnProperty.call(inputs, key) && typeof inputs[key] === 'number') {
        inputs[key] = seedValue
        seedNodes += 1
        break
      }
    }
  }

  return { graph: next, imageNodes, seedNodes }
}

/** Whether a graph has an input a cloud run cannot fill on its own. */
export function cloudRunNeedsImage(graph) {
  if (!graph || typeof graph !== 'object') return false
  return Object.values(graph).some((node) => (
    node && typeof node === 'object' && String(node.class_type || '') === 'LoadImage'
  ))
}
