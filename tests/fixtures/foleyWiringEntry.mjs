// Bundle entry for tests/foleyWiring.test.mjs: the real dependency checker,
// registries, timeline commands, timeline store and foley service, with the
// ComfyUI client, file system, assets and project stores stubbed.
export { checkWorkflowDependencies } from '../../src/services/workflowDependencies.js'
export { getModelInstallInfo, getNodeInstallInfo } from '../../src/config/workflowInstallCatalog.js'
export { BUILTIN_WORKFLOWS, BUILTIN_WORKFLOW_PATHS } from '../../src/config/workflowRegistry.js'
export { GENERATE_WORKFLOW_CATALOG } from '../../src/config/generateWorkflowCatalog.js'
export { getWorkflowHardwareInfo } from '../../src/config/generateWorkspaceConfig.js'
export { getWorkflowSetupGalleryMeta } from '../../src/config/workflowSetupGallery.js'
export { CLIP_AI_COMMAND_IDS, buildTimelineCommands } from '../../src/services/timelineCommands.js'
export { runFoley, findAudioOutput } from '../../src/services/foley.js'
export { useTimelineStore } from '../../src/stores/timelineStore.js'
// Resolved to the stubs by the test's esbuild plugin.
export { __comfy } from 'stub:comfyui'
export { __assets } from 'stub:assets'
