/**
 * Studio X ComfyUI Credits Cloud configuration for NSFW workflows.
 * 
 * This file centralizes defaults for adult video generation via Comfy.org credits.
 * All templates in public/workflows/nsfw/ will use these defaults unless overridden.
 */

export const STUDIO_X_COMFY_CLOUD_DEFAULTS = Object.freeze({
  provider: 'comfy-credits',
  baseUrl: 'https://cloud.comfy.org',
  mature: true,
  // Default NSFW model slots - the Studio X scene templates and their engine graphs
  defaultWorkflowIds: [
    'nsfw-woman-solo',
    'nsfw-solo-squirt',
    'nsfw-pov-closeup',
    'nsfw-missionary',
    'nsfw-cowgirl',
    'nsfw-doggystyle',
  ],
  // Safety settings for adult generation
  safety: {
    enableContentFilter: false,
    require18PlusAck: false, // Studio X has mature content on by default
  },
  // Cloud execution preferences
  execution: {
    timeoutMs: 30 * 60 * 1000,
    pollIntervalMs: 2500,
    maxRetries: 2,
  }
});

export function getStudioXComfyCloudConfig(overrides = {}) {
  return { ...STUDIO_X_COMFY_CLOUD_DEFAULTS, ...overrides };
}
