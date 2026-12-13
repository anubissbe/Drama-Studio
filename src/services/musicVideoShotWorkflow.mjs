/**
 * Workflow modifier for Music Video Shot (LTX 2.3 + Audio).
 *
 * Maps a normalized shot object (see musicVideoShotConfig.normalizeMusicVideoShot)
 * plus per-project audio onto the node inputs of
 * public/workflows/music_video_shot_ltx2_3_i2v_audio.json.
 *
 * Nodes are located with resolveWorkflowNodes: the known id is used when it
 * still holds the expected node, otherwise the node is found by its title and
 * class_type. A missing node throws instead of queueing a broken graph.
 *
 * Shape of `options`:
 *   {
 *     shot: { shotType, length, audioStart, shotPrompt, ... },
 *     inputAudio: 'song_or_vocal_stem.mp3' (uploaded to ComfyUI),
 *     inputImage: 'shot_reference.png' (uploaded to ComfyUI),
 *     useVocalsOnly: false (true = run Mel-Band at graph time; prefer false +
 *       pre-extracted stem),
 *     enablePromptEnhancer: false,
 *     width, height, fps,
 *     filenamePrefix: 'video/music_video/shot_01',
 *     seed: <optional override; shot.seed wins if set>,
 *     negativePrompt: <optional; keeps workflow default if omitted>,
 *   }
 */
import {
  MUSIC_VIDEO_SHOT_DEFAULTS,
  getMusicVideoShotTypeOption,
  normalizeMusicVideoShot,
} from '../config/musicVideoShotConfig.js'
import { resolveWorkflowNodes } from '../utils/comfyNodeResolver.mjs'

const INT_CLASSES = ['INTConstant', 'PrimitiveInt']
const FLOAT_CLASSES = ['PrimitiveFloat']

/**
 * Where each input lives in the bundled graph. `id` is the bundled node id;
 * `title` / `classType` are the fallback when a re-export renumbers the graph.
 */
export const MUSIC_VIDEO_SHOT_NODE_SPECS = Object.freeze({
  image: { id: '444', classType: 'LoadImage', title: 'Load Image (Shot Reference)', inputKey: 'image', uniqueClassFallback: true },
  audio: { id: '1594', classType: 'LoadAudio', title: 'Load Audio (Full Track or Vocal Stem)', inputKey: 'audio', uniqueClassFallback: true },
  vocalsOnly: { id: '1616', classType: 'ComfySwitchNode', title: 'USE VOCALS ONLY', inputKey: 'switch' },
  audioStart: { id: '5100', classType: FLOAT_CLASSES, title: 'AUDIO START (seconds in song)', inputKey: 'value' },
  length: { id: '2012', classType: FLOAT_CLASSES, title: 'LENGTH (in seconds)', inputKey: 'value' },
  fps: { id: '1586', classType: FLOAT_CLASSES, title: 'FPS', inputKey: 'value' },
  width: { id: '1606', classType: INT_CLASSES, title: 'WIDTH', inputKey: 'value' },
  height: { id: '1591', classType: INT_CLASSES, title: 'HEIGHT', inputKey: 'value' },
  prompt: { id: '1624', classType: 'PrimitiveStringMultiline', title: 'PROMPT', inputKey: 'value' },
  imageStrength: { id: '1722', classType: FLOAT_CLASSES, title: 'IMG STRENGTH. Set 0 for T2V mode', inputKey: 'value' },
  seedPass1: { id: '2179', classType: 'RandomNoise', title: 'RandomNoise (Pass 1)', inputKey: 'noise_seed' },
  output: { id: '5001', classType: 'SaveVideo', title: 'Save Video', inputKey: 'filename_prefix', uniqueClassFallback: true },
  // Optional: the graph still renders without these, so a missing one is skipped.
  negativePrompt: { id: '1626', classType: 'CLIPTextEncode', title: 'CLIP Text Encode (Keep Empty for LTX 2.3)', inputKey: 'text', required: false },
  promptEnhancer: { id: '2116', classType: 'PrimitiveBoolean', title: 'ENABLE PROMPT ENHANCER', inputKey: 'value', required: false },
  loras: { id: '2150', classType: 'Power Lora Loader (rgthree)', title: 'Power Lora Loader (rgthree)', required: false, uniqueClassFallback: true },
  seedPass2: { id: '2169', classType: 'RandomNoise', title: 'RandomNoise (Pass 2)', inputKey: 'noise_seed', required: false },
})

export function modifyMusicVideoShotWorkflow(workflow, options = {}) {
  const {
    shot: rawShot = {},
    inputAudio = '',
    inputImage = '',
    useVocalsOnly = false,
    enablePromptEnhancer = false,
    width = MUSIC_VIDEO_SHOT_DEFAULTS.width,
    height = MUSIC_VIDEO_SHOT_DEFAULTS.height,
    fps = MUSIC_VIDEO_SHOT_DEFAULTS.fps,
    filenamePrefix = 'video/music_video/shot',
    seed: seedOverride = null,
    negativePrompt = '',
  } = options

  const shot = normalizeMusicVideoShot(rawShot)
  const shotTypeOption = getMusicVideoShotTypeOption(shot.shotType) || getMusicVideoShotTypeOption('performance')
  const hasExplicitImageStrength = Number.isFinite(Number(rawShot?.imageStrength))
  const resolvedImageStrength = hasExplicitImageStrength
    ? shot.imageStrength
    : (Number.isFinite(Number(shotTypeOption?.defaultImageStrength))
        ? Number(shotTypeOption.defaultImageStrength)
        : shot.imageStrength)

  const resolvedPrompt = [shot.shotPrompt, shotTypeOption.promptSuffix]
    .map((value) => String(value || '').trim())
    .filter(Boolean)
    .join('\n\n')

  const resolvedSeed = Number.isFinite(Number(shot.seed))
    ? Math.round(Number(shot.seed))
    : Number.isFinite(Number(seedOverride))
      ? Math.round(Number(seedOverride))
      : Math.floor(Math.random() * 1000000000000)

  const numericWidth = Math.max(256, Math.round(Number(width) || MUSIC_VIDEO_SHOT_DEFAULTS.width))
  const numericHeight = Math.max(256, Math.round(Number(height) || MUSIC_VIDEO_SHOT_DEFAULTS.height))
  const numericFps = Math.max(1, Math.round(Number(fps) || MUSIC_VIDEO_SHOT_DEFAULTS.fps))

  const modified = JSON.parse(JSON.stringify(workflow))
  const nodes = resolveWorkflowNodes(modified, MUSIC_VIDEO_SHOT_NODE_SPECS, { workflowName: 'music video shot' })
  const inputsOf = (key) => nodes[key]?.node?.inputs || null

  // LoadImage (reference still)
  inputsOf('image').image = inputImage || inputsOf('image').image
  // LoadAudio (project song or pre-extracted vocal stem)
  inputsOf('audio').audio = inputAudio || inputsOf('audio').audio
  // USE VOCALS ONLY switch (ComfySwitchNode, `switch` input).
  // Keep this false when we have a pre-extracted stem (the normal path) so we
  // don't pay the Mel-Band RoFormer cost on every shot.
  inputsOf('vocalsOnly').switch = Boolean(useVocalsOnly)
  // Audio start / length
  inputsOf('audioStart').value = shot.audioStart
  inputsOf('length').value = shot.length
  // Video geometry
  inputsOf('fps').value = numericFps
  inputsOf('width').value = numericWidth
  inputsOf('height').value = numericHeight
  // Prompt
  inputsOf('prompt').value = resolvedPrompt || inputsOf('prompt').value
  // Negative prompt (only override if caller supplied one)
  if (negativePrompt && inputsOf('negativePrompt')) {
    inputsOf('negativePrompt').text = negativePrompt
  }
  // Image strength
  inputsOf('imageStrength').value = resolvedImageStrength
  // Prompt enhancer toggle
  if (inputsOf('promptEnhancer')) {
    inputsOf('promptEnhancer').value = Boolean(enablePromptEnhancer)
  }
  // LoRA toggles (Power Lora Loader rgthree)
  //   lora_1 = talking-head (performance)
  //   lora_2 = Licon-VBVR (foundational, always on)
  //   lora_3 = Image2Vid-Adapter (foundational, always on)
  //   lora_4 = camera control / dolly-out (optional per shot)
  const loraInputs = inputsOf('loras')
  if (loraInputs) {
    if (loraInputs.lora_1 && typeof loraInputs.lora_1 === 'object') {
      loraInputs.lora_1.on = Boolean(shotTypeOption.talkingHeadLoraOn)
      loraInputs.lora_1.strength = Number(shotTypeOption.talkingHeadLoraStrength) || 0
    }
    if (loraInputs.lora_4 && typeof loraInputs.lora_4 === 'object') {
      loraInputs.lora_4.on = Boolean(shotTypeOption.cameraLoraOn)
      loraInputs.lora_4.strength = Number(shotTypeOption.cameraLoraStrength) || 0
    }
  }
  // Seeds — Pass 1 and Pass 2
  inputsOf('seedPass1').noise_seed = resolvedSeed
  if (inputsOf('seedPass2')) {
    // Offset the pass-2 seed so the two passes don't collapse into the same
    // noise, which visibly hurts detail on LTX 2.3.
    inputsOf('seedPass2').noise_seed = (resolvedSeed + 1000003) >>> 0
  }
  // Output (SaveVideo)
  inputsOf('output').filename_prefix = filenamePrefix || inputsOf('output').filename_prefix || 'video/music_video/shot'

  return modified
}
