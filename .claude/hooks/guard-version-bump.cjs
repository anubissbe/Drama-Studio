// PreToolUse (Bash|PowerShell): block builds that would silently bump the version.
// `npm run build`, `electron:build*`, `electron:pack` and `exe:latest` run prebuild -> bump-version.cjs.
let raw = ''
process.stdin.on('data', (c) => { raw += c })
process.stdin.on('end', () => {
  let cmd = ''
  try { cmd = JSON.parse(raw)?.tool_input?.command || '' } catch { process.exit(0) }
  const bumps = /\bnpm(\.cmd)?\s+(run|run-script)\s+(build|electron:build(:\w+)?|electron:pack|exe:latest)(\s|$|;|&|\|)/.test(cmd)
  const optedOut = /DS_SKIP_VERSION_BUMP|DS_ALLOW_VERSION_BUMP|\bCI=/.test(cmd)
  if (!bumps || optedOut) process.exit(0)
  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        'This build would bump the Drama Studio version (prebuild runs scripts/bump-version.cjs). ' +
        'Prefix with DS_SKIP_VERSION_BUMP=1 (PowerShell: $env:DS_SKIP_VERSION_BUMP=1;) for a normal build, ' +
        'or DS_ALLOW_VERSION_BUMP=1 only when intentionally releasing.',
    },
  }))
})
