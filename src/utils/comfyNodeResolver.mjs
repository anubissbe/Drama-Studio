/**
 * Locate a node in a ComfyUI API-format workflow without trusting fixed ids.
 *
 * Bundled workflows are modified by writing to known node ids. Re-exporting a
 * graph from ComfyUI can renumber those ids, which used to make the modifier
 * silently skip its writes and queue a broken graph. This resolver tries the
 * known id first, checks that it is still the expected kind of node, and
 * otherwise looks the node up by its `_meta.title` (and class_type).
 *
 * Pure module: no browser or Electron APIs, so it runs under node --test.
 */

function normalizeTitle(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLowerCase()
}

function asList(value) {
  if (value == null) return []
  return Array.isArray(value) ? value : [value]
}

function nodeMatches(node, spec) {
  if (!node || typeof node !== 'object' || !node.inputs || typeof node.inputs !== 'object') return false
  const classTypes = asList(spec.classType)
  if (classTypes.length > 0 && !classTypes.includes(node.class_type)) return false
  for (const key of asList(spec.inputKey)) {
    if (!(key in node.inputs)) return false
  }
  return true
}

function describeSpec(spec) {
  const label = spec.label || asList(spec.title)[0] || spec.id || 'node'
  const classTypes = asList(spec.classType)
  return classTypes.length > 0 ? `"${label}" (${classTypes.join(' or ')})` : `"${label}"`
}

/**
 * Resolve one node.
 *
 * @param {object} workflow API-format workflow ({ [id]: { class_type, inputs, _meta } }).
 * @param {object} spec
 * @param {string} [spec.id] Known node id in the bundled workflow.
 * @param {string|string[]} [spec.classType] Accepted class_type value(s).
 * @param {string|string[]} [spec.title] Accepted `_meta.title` value(s), compared case-insensitively.
 * @param {string|string[]} [spec.inputKey] Input key(s) the node must expose.
 * @param {boolean} [spec.uniqueClassFallback] When no title matches, accept the
 *   only node of the class in the graph (for nodes like LoadImage / SaveVideo).
 * @param {boolean} [spec.required=true] Throw when nothing matches.
 * @param {string} [spec.label] Human-readable name used in error messages.
 * @param {string} [spec.workflowName] Workflow name used in error messages.
 * @returns {{ id: string, node: object } | null}
 */
export function resolveWorkflowNode(workflow, spec = {}) {
  const required = spec.required !== false
  const entries = workflow && typeof workflow === 'object' ? Object.entries(workflow) : []
  const where = spec.workflowName ? ` in the ${spec.workflowName} workflow` : ''

  const titles = asList(spec.title).map(normalizeTitle).filter(Boolean)
  const hasTitle = (node) => titles.includes(normalizeTitle(node?._meta?.title))

  const knownId = spec.id != null ? String(spec.id) : ''
  const knownMatches = Boolean(knownId) && nodeMatches(workflow?.[knownId], spec)
  // Known id with the expected class and title: use it straight away.
  if (knownMatches && (titles.length === 0 || hasTitle(workflow[knownId]))) {
    return { id: knownId, node: workflow[knownId] }
  }

  if (titles.length > 0) {
    // Several inputs share a class (FPS, LENGTH and AUDIO START are all
    // PrimitiveFloat), so a reused id with another title must not win over
    // the node that actually carries the expected title.
    const byTitle = entries.filter(([, node]) => hasTitle(node) && nodeMatches(node, spec))
    if (byTitle.length === 1) return { id: byTitle[0][0], node: byTitle[0][1] }
    if (byTitle.length > 1) {
      throw new Error(
        `Found ${byTitle.length} nodes named ${describeSpec(spec)}${where} (ids ${byTitle.map(([id]) => id).join(', ')}). `
        + 'Give each one a unique title so Drama Studio knows which to use.',
      )
    }
  }

  // No node carries the title: the node at the known id was only retitled.
  if (knownMatches) return { id: knownId, node: workflow[knownId] }

  if (spec.uniqueClassFallback && asList(spec.classType).length > 0) {
    const byClass = entries.filter(([, node]) => nodeMatches(node, spec))
    if (byClass.length === 1) return { id: byClass[0][0], node: byClass[0][1] }
  }

  if (!required) return null
  throw new Error(
    `Missing node ${describeSpec(spec)}${where}. `
    + 'The workflow may have been re-exported or edited; restore that node (with its original title) and try again.',
  )
}

/**
 * Resolve a map of specs at once. Every missing required node is reported in
 * a single error so the creator sees the whole problem, not one node at a time.
 *
 * @param {object} workflow
 * @param {Record<string, object>} specs
 * @param {{ workflowName?: string }} [options]
 * @returns {Record<string, { id: string, node: object } | null>}
 */
export function resolveWorkflowNodes(workflow, specs = {}, options = {}) {
  const resolved = {}
  const problems = []
  for (const [key, spec] of Object.entries(specs)) {
    try {
      resolved[key] = resolveWorkflowNode(workflow, { workflowName: options.workflowName, ...spec, label: spec.label || asList(spec.title)[0] || key })
    } catch (error) {
      problems.push(error.message)
    }
  }
  if (problems.length === 1) throw new Error(problems[0])
  if (problems.length > 1) throw new Error(problems.join('\n'))
  return resolved
}
