'use strict'

// Where an asset's media lives on this machine, and whether it is there.
// Shared by the check_media_health MCP tool and the project archiver so both
// agree on what "missing media" means.

const fsSync = require('fs')
const path = require('path')
const { fileURLToPath } = require('url')

// fileURLToPath keeps the server of a network-drive link (\\NAS\video\...).
function fileUrlToPath(urlValue = '') {
  const raw = String(urlValue || '').trim()
  if (!raw.startsWith('file:')) return ''
  try {
    return fileURLToPath(raw)
  } catch {
    return ''
  }
}

function resolveAssetLocalPath(asset = {}, projectPath = '') {
  const candidates = [
    asset.absolutePath,
    asset.filePath,
    asset.sourcePath,
    asset.localPath,
    asset.path,
    asset.settings?.absolutePath,
    asset.settings?.sourcePath,
    asset.settings?.path,
    asset.url,
  ].map((value) => String(value || '').trim()).filter(Boolean)

  for (const candidate of candidates) {
    if (/^https?:\/\//i.test(candidate) || candidate.startsWith('blob:') || candidate.startsWith('data:')) continue
    const fromUrl = candidate.startsWith('file:') ? fileUrlToPath(candidate) : candidate
    if (!fromUrl) continue
    if (path.isAbsolute(fromUrl)) return path.normalize(fromUrl)
    if (projectPath) return path.normalize(path.join(projectPath, fromUrl))
  }
  return ''
}

function inspectLocalFilePath(filePath = '') {
  const normalized = String(filePath || '').trim()
  if (!normalized) return { path: '', exists: false, missingReason: 'noLocalPath' }
  try {
    const stat = fsSync.statSync(normalized)
    return {
      path: normalized,
      exists: true,
      isFile: stat.isFile(),
      isDirectory: stat.isDirectory(),
      size: stat.size,
      modifiedAt: stat.mtime.toISOString(),
      zeroBytes: stat.isFile() && stat.size <= 0,
    }
  } catch (error) {
    return {
      path: normalized,
      exists: false,
      missingReason: error?.code || error?.message || 'missing',
    }
  }
}

module.exports = {
  fileUrlToPath,
  inspectLocalFilePath,
  resolveAssetLocalPath,
}
