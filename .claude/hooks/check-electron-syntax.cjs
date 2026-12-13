// PostToolUse (Write|Edit): `node --check` the Electron entry files after they change.
const { spawnSync } = require('node:child_process')
let raw = ''
process.stdin.on('data', (c) => { raw += c })
process.stdin.on('end', () => {
  let file = ''
  try {
    const p = JSON.parse(raw)
    file = p?.tool_input?.file_path || p?.tool_response?.filePath || ''
  } catch { process.exit(0) }
  if (!/[\\/]electron[\\/](main|preload)\.js$/.test(file)) process.exit(0)
  const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
  if (r.status === 0) process.exit(0)
  process.stderr.write(`node --check failed for ${file}:\n${r.stderr || r.stdout}`)
  process.exit(2)
})
