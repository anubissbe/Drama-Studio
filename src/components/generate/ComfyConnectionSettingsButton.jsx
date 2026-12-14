import { Settings } from 'lucide-react'
import { runCommandById } from '../../stores/commandStore'
import { getCommandContext } from '../../services/commandContext'
import {
  openComfyConnectionSettings,
  pointsToComfyConnectionSettings,
} from '../../utils/comfyConnectionSettingsLink.mjs'

/**
 * "Open ComfyUI Connection" next to a Comfy Cloud key message. Renders only
 * when the message points at Settings › ComfyUI Connection, so callers can
 * drop it after any cloud hint or error.
 */
export default function ComfyConnectionSettingsButton({ message = '', code = '', className = '' }) {
  if (!pointsToComfyConnectionSettings(message, code)) return null
  return (
    <button
      type="button"
      data-testid="comfy-cloud-open-settings"
      onClick={() => { openComfyConnectionSettings((id) => runCommandById(id, getCommandContext())) }}
      className={`inline-flex items-center gap-1 rounded border border-sf-dark-500 px-2 py-1 text-[11px] font-medium text-sf-text-secondary transition-colors hover:border-sf-accent hover:text-sf-text-primary ${className}`}
    >
      <Settings className="h-3 w-3" />
      Open ComfyUI Connection
    </button>
  )
}
