/**
 * What Settings › Projects & Storage › Sync folder says after a send or get
 * (electron/projectSync.cjs results). Keep both arrives from a send as
 * { action: 'sent', copy } and from a get as { action: 'kept-both', copy }:
 * both name the copy, so the person knows a second project now exists.
 */
const fallbackT = (_key, values, fallback) => String(fallback || '').replace(/\{\{(\w+)\}\}/g, (_match, name) => String(values?.[name] ?? ''))

export function describeSyncResult(result, t = fallbackT) {
  if (!result || typeof result !== 'object') return ''
  const copyName = result.copy?.name || ''
  if (result.action === 'sent' && copyName) {
    return t('projectSync.sentKeptBoth', { copy: copyName }, 'Kept both: your version was sent to the sync folder, and theirs was added as "{{copy}}".')
  }
  if (result.action === 'kept-both') {
    return copyName
      ? t('projectSync.keptBothNamed', { copy: copyName }, 'Kept both: their version was added as "{{copy}}".')
      : t('projectSync.keptBoth', undefined, 'Kept both: their version was added as a separate project.')
  }
  if (result.action === 'up-to-date') return t('projectSync.upToDate', undefined, 'Already up to date.')
  if (result.action === 'sent') return t('projectSync.sent', undefined, 'Sent to the sync folder.')
  if (result.action === 'kept-mine') return t('projectSync.keptMine', undefined, 'Kept your version. Send it to update the sync folder.')
  if (result.action === 'imported') return t('projectSync.imported', { name: result.name }, 'Got "{{name}}". Open it from the project list.')
  if (result.action === 'replaced') return t('projectSync.replaced', { name: result.name }, 'Updated "{{name}}". Your previous version is kept as a backup.')
  return ''
}
