// Shared by tests that check bundled workflows against /object_info schemas.
// A ComfyUI-style /prompt validator over /object_info schemas: node classes
// exist, required inputs are present, no unknown inputs, combo values are in
// their option lists, numbers in range, and every link points at an existing
// output of a matching type. DynamicCombo sub-inputs use "key.sub" names.
function specOptions(spec) {
  if (Array.isArray(spec?.[0])) return spec[0]
  if (spec?.[0] === 'COMBO') return spec[1]?.options || []
  return null
}
function specType(spec) {
  if (Array.isArray(spec?.[0])) return 'COMBO'
  return spec?.[0]
}
function effectiveInputs(schema, values) {
  const required = { ...(schema.input?.required || {}) }
  const optional = { ...(schema.input?.optional || {}) }
  for (const [name, spec] of Object.entries({ ...schema.input?.required })) {
    if (spec[0] !== 'COMFY_DYNAMICCOMBO_V3') continue
    const option = spec[1].options.find((item) => item.key === values[name])
    required[name] = ['COMBO', { options: spec[1].options.map((item) => item.key) }]
    for (const [sub, subSpec] of Object.entries(option?.inputs?.required || {})) required[`${name}.${sub}`] = subSpec
  }
  return { required, optional }
}
export function validatePrompt(workflow, objectInfo) {
  const errors = []
  for (const [id, node] of Object.entries(workflow)) {
    const schema = objectInfo[node.class_type]
    if (!schema) { errors.push(`${id}: unknown class ${node.class_type}`); continue }
    const { required, optional } = effectiveInputs(schema, node.inputs)
    for (const name of Object.keys(required)) if (!(name in node.inputs)) errors.push(`${id} ${node.class_type}: missing ${name}`)
    for (const [name, value] of Object.entries(node.inputs)) {
      const spec = required[name] || optional[name]
      if (!spec) { errors.push(`${id} ${node.class_type}: unknown input ${name}`); continue }
      if (Array.isArray(value)) {
        const [fromId, slot] = value
        const from = workflow[fromId]
        const outType = from && objectInfo[from.class_type]?.output?.[slot]
        if (!outType) errors.push(`${id}.${name}: link to missing output ${fromId}[${slot}]`)
        else if (outType !== specType(spec)) errors.push(`${id}.${name}: ${outType} into ${specType(spec)}`)
        continue
      }
      const options = specOptions(spec)
      if (options && !options.includes(value)) errors.push(`${id}.${name}: ${JSON.stringify(value)} not in options`)
      const type = specType(spec)
      if (type === 'INT' || type === 'FLOAT') {
        if (typeof value !== 'number' || (type === 'INT' && !Number.isInteger(value))) errors.push(`${id}.${name}: not ${type}`)
        if (spec[1]?.min != null && value < spec[1].min) errors.push(`${id}.${name}: below min`)
        if (spec[1]?.max != null && value > spec[1].max) errors.push(`${id}.${name}: above max`)
      }
      if (type === 'STRING' && typeof value !== 'string') errors.push(`${id}.${name}: not a string`)
    }
  }
  if (!Object.values(workflow).some((node) => objectInfo[node.class_type]?.output_node)) errors.push('no output node')
  return errors
}
