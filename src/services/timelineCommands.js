import {
  ArrowRightLeft, AudioLines, Clapperboard, ClipboardPaste, Eraser, Crosshair, Focus, Subtitles, Download, Languages, Layers,
  Mic, Mic2, MoveHorizontal, Music, Pencil, Pipette, ScanLine, Scissors, Shapes, SlidersHorizontal, Sparkles, Type, Volume2, Waves,
} from 'lucide-react'
import { canChainFromClip } from '../utils/frameChaining.mjs'
import { canLipSyncClip } from '../utils/lipSyncPlan.mjs'
import { canMakeFoleyForClip } from '../utils/foleyWorkflow.mjs'
import { canRemoveObjectFromClip } from '../utils/objectRemovalWorkflow.mjs'

// Commands shown in the clip's "AI" menu on the timeline and in the AI row of
// the Inspector's quick actions.
export const CLIP_AI_COMMAND_IDS = Object.freeze([
  'clip.continue-last-frame', 'clip.lip-sync', 'clip.clean-voice', 'clip.foley', 'clip.remove-object', 'clip.auto-reframe', 'clip.smart-replace', 'clip.remove-fillers', 'captions.translate', 'captions.dub', 'clip.detect-beats',
  'clip.cut-to-beats', 'clip.stabilize',
  'clip.detect-shots',
])

const VISUAL_CLIP_TYPES = ['video', 'image', 'audio', 'text', 'shape', 'adjustment', 'captions']

/**
 * Commands for actions that live in the timeline's clip menu and toolbar
 * overflow. `handlers` come from Timeline.jsx (see commandHandlersRef);
 * `context` from services/commandContext.js. Each command says where it
 * normally lives and, when it cannot run, what to select first.
 */
export function buildTimelineCommands(handlers, context = {}) {
  if (!handlers) return []
  const { clip, track, clipType, captionsClip } = context
  const needClip = (types, label) => {
    if (!clip) return `Select ${label} on the timeline first.`
    if (!types.includes(clipType)) return `Select ${label} on the timeline first.`
    return true
  }
  const liveCaptions = clipType === 'captions' ? clip : captionsClip

  // Text, shapes and adjustment layers go on their own layer above the
  // picture at the playhead (placement 'overlay'): they never cut a clip.
  const canAddLayer = () => (handlers.canAddOverlay?.() === false ? 'Leave the compound clip you are editing first.' : true)

  return [
    {
      id: 'timeline.add-text',
      title: 'Add text',
      group: 'Edit',
      icon: Type,
      keywords: ['title', 'caption text', 'lower third', 'words on screen', 'text layer', 'overlay'],
      where: 'Timeline toolbar › Text (T)',
      run: () => handlers.addTextAtPlayhead(),
    },
    {
      id: 'timeline.add-shape',
      title: 'Add shape',
      group: 'Edit',
      icon: Shapes,
      keywords: ['rectangle', 'circle', 'solid color', 'box', 'shape layer', 'overlay'],
      where: 'Timeline toolbar › Shape',
      run: () => handlers.addShapeAtPlayhead(),
    },
    {
      id: 'timeline.add-adjustment',
      title: 'Add adjustment layer',
      group: 'Edit',
      icon: SlidersHorizontal,
      keywords: ['color grade', 'grade everything below', 'look', 'filter layer', 'overlay'],
      where: 'Timeline toolbar › Adjustment layer',
      available: canAddLayer,
      run: () => handlers.addAdjustmentAtPlayhead(),
    },
    {
      id: 'captions.add',
      title: 'Add captions to the timeline…',
      group: 'Captions',
      icon: Subtitles,
      keywords: ['transcribe', 'subtitles', 'auto captions'],
      where: 'Timeline toolbar › Captions',
      run: () => handlers.addCaptions(),
    },
    {
      id: 'captions.translate',
      title: 'Translate captions…',
      group: 'Captions',
      icon: Languages,
      keywords: ['language', 'dubbing', 'subtitles', 'spanish', 'japanese'],
      where: 'Right-click the captions clip',
      clipTypes: ['captions'],
      available: () => (liveCaptions ? true : 'Add captions to the timeline first.'),
      run: () => handlers.openTranslateCaptions(liveCaptions.id),
    },
    {
      id: 'captions.dub',
      title: 'Dub this video…',
      group: 'AI',
      icon: Mic2,
      keywords: ['dubbing', 'dub', 'voice over', 'another language', 'translate voice', 'localize', 'tts'],
      where: 'Right-click the captions clip',
      clipTypes: ['captions'],
      available: () => (liveCaptions ? true : 'Add captions to the timeline first.'),
      run: () => handlers.openDubbing(liveCaptions.id),
    },
    {
      id: 'captions.save-srt',
      title: 'Save subtitles (.srt)…',
      group: 'Captions',
      icon: Download,
      keywords: ['subtitle file', 'export srt', 'youtube captions'],
      where: 'Right-click the captions clip, or Export › Subtitles',
      clipTypes: ['captions'],
      available: () => (liveCaptions ? true : 'Add captions to the timeline first.'),
      run: () => handlers.saveSubtitleFile('srt'),
    },
    {
      id: 'captions.save-vtt',
      title: 'Save subtitles (.vtt)…',
      group: 'Captions',
      icon: Download,
      keywords: ['webvtt', 'subtitle file', 'web player'],
      where: 'Export › Subtitles',
      available: () => (liveCaptions ? true : 'Add captions to the timeline first.'),
      run: () => handlers.saveSubtitleFile('vtt'),
    },
    {
      id: 'captions.edit',
      title: 'Edit captions…',
      group: 'Captions',
      icon: Pencil,
      keywords: ['fix words', 'caption style'],
      where: 'Right-click the captions clip',
      clipTypes: ['captions'],
      available: () => (liveCaptions ? true : 'Add captions to the timeline first.'),
      run: () => handlers.editCaptions(liveCaptions),
    },
    {
      id: 'clip.continue-last-frame',
      title: 'Continue from last frame (AI)…',
      group: 'AI',
      icon: Sparkles,
      keywords: ['extend shot', 'next shot', 'chain', 'longer video'],
      where: 'Right-click a video or image clip',
      clipTypes: ['video', 'image'],
      available: () => {
        const ready = needClip(['video', 'image'], 'a video or image clip')
        if (ready !== true) return ready
        return canChainFromClip(clip, track) ? true : 'This clip cannot be continued (hidden track or no picture).'
      },
      run: () => handlers.continueFromLastFrame(clip),
    },
    {
      id: 'clip.lip-sync',
      title: 'Lip-sync to dialogue (sync.so)…',
      group: 'AI',
      icon: AudioLines,
      keywords: ['mouth', 'talking', 'sync voice', 'dubbing'],
      where: 'Right-click a video clip',
      clipTypes: ['video'],
      available: () => {
        const ready = needClip(['video'], 'a video clip')
        if (ready !== true) return ready
        return canLipSyncClip(clip, track) ? true : 'Lip-sync needs a video clip on a visible track.'
      },
      run: () => handlers.openLipSync(clip.id),
    },
    {
      id: 'clip.foley',
      title: 'Make sound effects (AI)…',
      group: 'AI',
      icon: Volume2,
      keywords: ['foley', 'sfx', 'sound effects', 'footsteps', 'ambience', 'mmaudio', 'video to audio'],
      where: 'Right-click a video clip',
      clipTypes: ['video'],
      available: () => {
        const ready = needClip(['video'], 'a video clip')
        if (ready !== true) return ready
        return canMakeFoleyForClip(clip, track) ? true : 'AI sound effects need a video clip at normal speed.'
      },
      run: () => handlers.openFoley(clip.id),
    },
    {
      id: 'clip.remove-object',
      title: 'Remove an object (AI)…',
      group: 'AI',
      icon: Eraser,
      keywords: ['object removal', 'inpaint', 'erase', 'clean plate', 'remove boom', 'remove logo'],
      where: 'Right-click a video clip',
      clipTypes: ['video'],
      available: () => {
        const ready = needClip(['video'], 'a video clip')
        if (ready !== true) return ready
        return canRemoveObjectFromClip(clip, track) ? true : 'Object removal needs an unlocked video clip that plays forward without a speed ramp.'
      },
      run: () => handlers.openObjectRemoval(clip.id),
    },
    {
      id: 'clip.auto-reframe',
      title: 'Auto-reframe (follow subject)…',
      group: 'AI',
      icon: Focus,
      keywords: ['reframe', 'vertical', '9:16', 'tiktok', 'reels', 'shorts', 'crop', 'track subject', 'follow person', 'smart crop'],
      where: 'AI tools on a video clip',
      clipTypes: ['video'],
      available: () => {
        const ready = needClip(['video'], 'a video clip')
        if (ready !== true) return ready
        const eligibility = handlers.getAutoReframeEligibility?.(clip.id)
        return eligibility?.ok === false ? (eligibility.reason || 'This clip cannot be reframed.') : true
      },
      run: () => handlers.openAutoReframe(clip.id),
    },
    {
      id: 'clip.clean-voice',
      title: handlers.isCleanVoiceOn?.(clip?.id) ? 'Clean voice: turn off' : 'Clean voice (noise, echo)',
      group: 'Audio',
      icon: Mic,
      keywords: ['denoise', 'noise reduction', 'remove echo', 'reverb', 'hiss', 'hum', 'dialogue', 'voice'],
      where: 'Clip AI tools, or Inspector › Clean voice',
      clipTypes: ['video', 'audio'],
      available: () => {
        const ready = needClip(['video', 'audio'], 'an audio or video clip')
        if (ready !== true) return ready
        return handlers.canCleanVoice?.(clip.id) ? true : 'This clip has no audio on an audio track.'
      },
      run: () => handlers.toggleCleanVoice(clip.id),
    },
    {
      id: 'clip.smart-replace',
      title: 'Smart Replace…',
      group: 'Edit',
      icon: ArrowRightLeft,
      keywords: ['swap media', 'replace clip', 'new take'],
      where: 'Right-click a clip',
      clipTypes: ['video', 'image', 'audio'],
      available: () => {
        const ready = needClip(['video', 'image', 'audio'], 'a clip')
        if (ready !== true) return ready
        const eligibility = handlers.getSmartReplaceEligibility(clip.id)
        return eligibility?.ok ? true : (eligibility?.reason || 'This clip cannot be replaced.')
      },
      run: () => handlers.openSmartReplace(clip.id),
    },
    {
      id: 'clip.remove-fillers',
      title: 'Remove fillers and silences…',
      group: 'Edit',
      icon: Scissors,
      keywords: ['um', 'uh', 'filler words', 'pauses', 'dead air', 'silence', 'tighten dialogue', 'jump cut'],
      where: 'AI tools on a dialogue clip',
      clipTypes: ['video', 'audio'],
      available: () => {
        const ready = needClip(['video', 'audio'], 'a dialogue video or audio clip')
        if (ready !== true) return ready
        return clip.assetId ? true : 'This clip has no media to check.'
      },
      run: () => handlers.openRemoveFillers(clip.id),
    },
    {
      // Local FFmpeg work (no ComfyUI): editing stays usable in cloud-only mode.
      id: 'clip.stabilize',
      title: 'Stabilize shaky footage',
      group: 'Edit',
      icon: Focus,
      keywords: ['stabilization', 'stabilise', 'shaky', 'camera shake', 'steady', 'smooth camera', 'deshake'],
      where: 'Inspector › Motion › Stabilize',
      clipTypes: ['video'],
      available: () => {
        const ready = needClip(['video'], 'a video clip')
        if (ready !== true) return ready
        if (clip.stabilization?.enabled === true) return 'Stabilize is already on for this clip. Adjust it in the Inspector.'
        return clip.assetId ? true : 'This clip has no media to stabilize.'
      },
      run: () => handlers.stabilizeClip(clip.id),
    },
    {
      id: 'clip.detect-beats',
      title: 'Detect beats → markers',
      group: 'Audio',
      icon: Waves,
      keywords: ['beat sync', 'cut to the beat', 'rhythm', 'bpm'],
      where: 'Right-click a music clip',
      clipTypes: ['audio'],
      available: () => {
        const ready = needClip(['audio', 'video'], 'a music or video clip')
        if (ready !== true) return ready
        return clip.assetId ? true : 'This clip has no media to analyze.'
      },
      run: () => handlers.detectBeats(clip.id),
    },
    {
      id: 'clip.sync-by-sound',
      title: 'Sync by sound…',
      group: 'Audio',
      icon: AudioLines,
      keywords: ['sync audio', 'multicam', 'line up', 'clap', 'external audio', 'separate recorder', 'pluraleyes', 'align cameras'],
      where: 'Select the camera and audio clips, then right-click › Sync by Sound',
      clipTypes: ['video', 'audio'],
      available: () => {
        if ((context.selectionCount || 0) < 2) return 'Select two or more clips with sound first (camera, recorder, other camera).'
        return handlers.canSyncBySound?.() === false ? 'Select two or more clips with sound first (camera, recorder, other camera).' : true
      },
      run: () => handlers.syncBySound(),
    },
    {
      id: 'clip.cut-to-beats',
      title: 'Cut to beats…',
      group: 'Audio',
      icon: Scissors,
      keywords: ['beat sync', 'cut to the beat', 'music video', 'rhythm', 'pacing', 'shot length', 'downbeat', 'montage'],
      where: 'Right-click a music clip (after Detect beats)',
      clipTypes: ['audio', 'video', 'image'],
      // Opens even without beat markers: the pacing hints still work and the
      // dialog explains how to add beats.
      run: () => handlers.openCutToBeats(),
    },
    {
      id: 'clip.detect-shots',
      title: 'Detect shots…',
      group: 'Edit',
      icon: Clapperboard,
      keywords: ['scene detection', 'cut detection', 'split shots', 'find cuts', 'scene cuts'],
      where: 'Right-click a video clip, or a video in the media bin',
      clipTypes: ['video'],
      available: () => {
        const ready = needClip(['video'], 'a video clip')
        if (ready !== true) return ready
        return clip.assetId ? true : 'This clip has no media to analyze.'
      },
      run: () => handlers.detectShots(clip),
    },
    {
      id: 'clip.add-mask',
      title: 'Add mask…',
      group: 'Edit',
      icon: ScanLine,
      keywords: ['matte', 'cut out', 'roto', 'mask picker'],
      where: 'Right-click a video or image clip › Add Mask',
      clipTypes: ['video', 'image'],
      available: () => needClip(['video', 'image'], 'a video or image clip'),
      run: () => handlers.openMaskPicker(clip.id),
    },
    {
      id: 'clip.create-compound',
      title: 'Create compound clip…',
      group: 'Edit',
      icon: Layers,
      keywords: ['nest', 'group clips', 'precompose'],
      where: 'Right-click selected clips',
      clipTypes: VISUAL_CLIP_TYPES,
      available: () => {
        if (!context.selectionCount) return 'Select one or more clips first.'
        if (clipType === 'compound') return 'This is already a compound clip.'
        return handlers.canCreateCompound?.() === false ? 'Leave the compound clip you are editing first.' : true
      },
      run: () => handlers.openCompoundCreate(),
    },
    {
      id: 'clip.paste-attributes',
      title: 'Paste attributes…',
      group: 'Edit',
      icon: ClipboardPaste,
      keywords: ['copy look', 'copy effects', 'copy color', 'apply settings'],
      where: 'Right-click a clip (copy a source clip first)',
      clipTypes: VISUAL_CLIP_TYPES,
      available: () => {
        if (!context.selectionCount) return 'Select a clip first.'
        if (clipType === 'compound') return 'Compound clips cannot take pasted attributes.'
        return handlers.hasAttributeClipboard?.() ? true : 'Copy a source clip first (Ctrl+C).'
      },
      run: () => handlers.openPasteAttributes(),
    },
    {
      id: 'clip.match-color',
      title: 'Match color to another shot…',
      group: 'Edit',
      icon: Pipette,
      keywords: ['color match', 'shot match', 'match look', 'grade', 'white balance', 'consistent color'],
      where: 'Inspector › Color › Match to…',
      clipTypes: ['video', 'image'],
      available: () => needClip(['video', 'image'], 'a video or image clip'),
      run: () => handlers.openColorMatch(),
    },
    {
      id: 'clip.match-frame',
      title: 'Match frame in Source Player',
      group: 'Edit',
      icon: Crosshair,
      keywords: ['source frame', 'find original', 'match frame'],
      where: 'Right-click a video or audio clip',
      clipTypes: ['video', 'audio'],
      available: () => {
        const ready = needClip(['video', 'audio'], 'a video or audio clip')
        if (ready !== true) return ready
        return clip.assetId ? true : 'This clip has no source media.'
      },
      run: () => handlers.matchFrame(clip),
    },
    {
      id: 'clip.move-by-offset',
      title: 'Move by offset…',
      group: 'Edit',
      icon: MoveHorizontal,
      keywords: ['nudge', 'shift clips', 'timecode offset'],
      where: 'Right-click a clip',
      clipTypes: [...VISUAL_CLIP_TYPES, 'compound'],
      available: () => (context.selectionCount ? true : 'Select a clip first.'),
      run: () => handlers.openMoveByOffset(),
    },
    {
      id: 'music.generate',
      title: 'Generate music…',
      group: 'AI',
      icon: Music,
      keywords: ['song', 'soundtrack', 'ace-step', 'yue', 'background music', 'lyrics'],
      where: 'Timeline toolbar › … › Generate Music',
      run: () => handlers.openMusicPopover(),
    },
  ]
}
