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

/** Same heuristic the local queue uses (services/comfyui.js) to spot a negative prompt. */
function isLikelyNegativePromptText(text = '') {
  return /(blurry|low quality|watermark|bad anatomy|distorted|ugly|cartoon|oversaturated|logo|extra fingers)/i.test(String(text || ''))
}

const positiveSize = (value) => {
  const number = Math.round(Number(value))
  return Number.isFinite(number) && number >= 64 ? number : 0
}

/**
 * Point every LoadImage node at the uploaded file and apply what the creator
 * set in the panel — prompt, negative prompt, output size and seed — the way
 * a local Queue does. Model names and everything else stay as the workflow
 * defines them. The counts say what was applied, so the UI can tell the
 * creator when a graph had nowhere to put the prompt.
 */
export function applyCloudRunInputs(graph, {
  imageReference = '',
  seed = null,
  prompt = '',
  negativePrompt = '',
  width = null,
  height = null,
} = {}) {
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
    throw new Error('That workflow has no API-format graph to send to Comfy Cloud.')
  }
  const next = JSON.parse(JSON.stringify(graph))
  const image = referenceName({ reference: imageReference })
  const seedValue = Number(seed)
  // Number(null) is 0, so an unset seed has to be rejected before the cast.
  const hasSeed = seed !== null && seed !== undefined && seed !== '' && Number.isFinite(seedValue)
  const promptText = typeof prompt === 'string' ? prompt.trim() : ''
  const negativeText = typeof negativePrompt === 'string' ? negativePrompt.trim() : ''
  const sizeWidth = positiveSize(width)
  const sizeHeight = positiveSize(height)
  const hasSize = sizeWidth > 0 && sizeHeight > 0
  let imageNodes = 0
  let seedNodes = 0
  let promptNodes = 0
  let sizeNodes = 0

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

    const title = String(node?._meta?.title || '').toLowerCase()
    if (promptText) {
      if (classType === 'CLIPTextEncode' && typeof inputs.text === 'string') {
        if (title.includes('negative') || isLikelyNegativePromptText(inputs.text)) {
          if (negativeText) inputs.text = negativeText
        } else {
          inputs.text = promptText
          promptNodes += 1
        }
      } else if (/^PrimitiveString/.test(classType) && typeof inputs.value === 'string' && title.includes('prompt')) {
        if (title.includes('negative')) {
          if (negativeText) inputs.value = negativeText
        } else {
          inputs.value = promptText
          promptNodes += 1
        }
      } else if (typeof inputs.prompt === 'string' && inputs.prompt.trim()) {
        // Text-encode and partner API nodes; an empty prompt is a negative slot.
        inputs.prompt = promptText
        promptNodes += 1
      }
    }

    if (hasSize) {
      if (/Empty.*(Latent|Image)/.test(classType) && typeof inputs.width === 'number' && typeof inputs.height === 'number') {
        inputs.width = sizeWidth
        inputs.height = sizeHeight
        sizeNodes += 1
      } else if (classType === 'PrimitiveInt' && (title === 'width' || title === 'height') && typeof inputs.value === 'number') {
        inputs.value = title === 'width' ? sizeWidth : sizeHeight
        sizeNodes += 1
      }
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

  return { graph: next, imageNodes, seedNodes, promptNodes, sizeNodes }
}

/**
 * The line to add after a cloud run when the graph could not take what the
 * creator typed, so a fixed-prompt workflow never looks like it used theirs.
 */
export function describeCloudRunInputGaps(patched, { prompt = '', width = null, height = null } = {}) {
  const notes = []
  if (String(prompt || '').trim() && !(patched?.promptNodes > 0)) {
    notes.push('this workflow has its prompt built in, so your prompt was not sent')
  }
  if (positiveSize(width) && positiveSize(height) && !(patched?.sizeNodes > 0)) {
    notes.push('the output size is set by the workflow itself')
  }
  if (!notes.length) return ''
  const text = notes.join('; ')
  return `Note: ${text.charAt(0).toUpperCase()}${text.slice(1)}.`
}

/**
 * How a cloud run that threw should read in the panel: a cancel is the
 * creator's own choice and shows as a notice, anything else as an error.
 */
export function cloudRunStateFromError(error) {
  const code = String(error?.code || '')
  const message = String(error?.message || error || '').trim()
  if (code === 'CLOUD_JOB_CANCELED') {
    return { busy: false, phase: 'canceled', jobId: '', canceling: false, message: message || 'Comfy Cloud job cancelled.', error: '' }
  }
  return { busy: false, phase: 'failed', jobId: '', canceling: false, message: '', error: message || 'Comfy Cloud could not run that workflow.' }
}

/** Fold a `comfyCloud:progress` event into the panel state, keeping the job id for Cancel. */
export function cloudRunStateFromProgress(current, event) {
  const status = String(event?.status || event?.phase || '').trim()
  const jobId = String(event?.jobId || '').trim()
  return {
    ...current,
    ...(status ? { phase: status } : {}),
    ...(jobId ? { jobId } : {}),
  }
}

/** The Settings line after Save, from what saveKey answered. */
export function describeCloudKeySave(result) {
  const verification = result?.verification
  if (verification && verification.checked === false) {
    const reason = String(verification.message || '').trim()
    return {
      tone: 'warning',
      message: `Key saved on this computer, but it could not be checked${reason ? `: ${reason}` : '.'} Use Test key when you are online.`,
    }
  }
  if (verification && verification.checked === true) {
    return { tone: 'ok', message: 'Key saved and checked: Comfy Cloud accepts it.' }
  }
  return { tone: 'ok', message: 'Key saved on this computer.' }
}

/** Whether a graph has an input a cloud run cannot fill on its own. */
export function cloudRunNeedsImage(graph) {
  if (!graph || typeof graph !== 'object') return false
  return Object.values(graph).some((node) => (
    node && typeof node === 'object' && String(node.class_type || '') === 'LoadImage'
  ))
}
