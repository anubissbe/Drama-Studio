// Which Generate browser tab lists a workflow manifest (GenerateWorkspace).
//
// Featured lists every local and cloud manifest; the other tabs list their own
// route. An imported workflow (CivitAI example image, ComfyUI folder, MCP)
// carries a local or cloud route, and is also listed under My Workflows,
// where creators keep the workflows they brought in themselves.
//
// Pure module: shared by the renderer and tests.

export function manifestVisibleOnRoute(manifest, route) {
  if (!manifest || manifest.hidden) return false
  const manifestRoute = String(manifest.route || '')
  if (route === 'featured') return manifestRoute === 'local' || manifestRoute === 'cloud'
  if (route === 'custom' && manifest.imported === true) return true
  return manifestRoute === route
}
