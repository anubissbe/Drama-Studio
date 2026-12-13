#!/usr/bin/env node
'use strict'

// Microsoft Store package in release CI (.github/workflows/release.yml, job
// build-windows-store, opt-in with the store_package input): writes a copy of
// package.json "build" for `electron-builder --win appx --config <file>`.
//
// With the Azure signing variables set it starts from the signed config, so
// the executables inside the package (Drama Studio.exe, RIFE, ffmpeg,
// ffprobe) carry our Azure Trusted Signing signature. The RIFE check in
// electron/rifeRuntime.js needs that signature even inside a Store package
// (see docs/MSIX_STORE_ASSESSMENT.md). Without them it starts from the
// unsigned config, and smooth motion is off in that Store build.
//
// The .appx itself is never signed here: Partner Center signs it, and our
// Azure certificate subject does not match the Partner Center publisher in
// build.appx, so signtool would refuse it. "!.appx" in win.signExts makes
// electron-builder skip only the package file.
//
// electron-builder writes the AppxManifest Publisher from
// win.azureSignOptions.publisherName when Azure signing is configured
// (windowsSignAzureManager computePublisherName), not from appx.publisher. Our
// certificate subject is not a Partner Center identity, so the signed Store
// config sets publisherName to appx.publisher. It is only used for the
// manifest and app-update.yml (the updater is off in Store builds); the Azure
// signing call itself does not read it.
//
// The appx target is only added on the command line (--win appx), never to
// build.win.target, so normal Windows releases do not change.
//
//   node scripts/ci-store-builder-config.cjs <output.json> [--signed]

const fs = require('fs')
const path = require('path')
const { signedBuilderConfig } = require('./ci-signed-builder-config.cjs')
const { unsignedBuilderConfig } = require('./ci-unsigned-builder-config.cjs')

const SKIP_PACKAGE_SIGNING = '!.appx'

function storeBuilderConfig(build, { signed = false, env = process.env } = {}) {
  const config = signed ? signedBuilderConfig(build, env) : unsignedBuilderConfig(build)
  if (!config.appx || typeof config.appx !== 'object') {
    throw new Error('package.json build.appx is missing: the Store package needs its Partner Center identity.')
  }
  const publisher = String(config.appx.publisher || '').trim()
  if (!/^CN=/i.test(publisher) || /TODO/i.test(publisher)) {
    throw new Error(`package.json build.appx.publisher must be the Partner Center publisher (CN=...), not "${publisher}".`)
  }
  if (config.win?.azureSignOptions) {
    config.win.azureSignOptions = { ...config.win.azureSignOptions, publisherName: publisher }
  }
  const signExts = Array.isArray(config.win?.signExts) ? config.win.signExts : []
  config.win = {
    ...(config.win || {}),
    signExts: signExts.includes(SKIP_PACKAGE_SIGNING) ? signExts : [...signExts, SKIP_PACKAGE_SIGNING],
  }
  return config
}

if (require.main === module) {
  const args = process.argv.slice(2)
  const output = args.find((arg) => !arg.startsWith('--'))
  if (!output) {
    console.error('Usage: node scripts/ci-store-builder-config.cjs <output.json> [--signed]')
    process.exit(1)
  }
  const signed = args.includes('--signed')
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'))
    fs.writeFileSync(output, JSON.stringify(storeBuilderConfig(pkg.build, { signed }), null, 2))
    console.log(`${signed ? 'Signed' : 'Unsigned'} Store electron-builder config written to ${output}`)
  } catch (error) {
    console.error(error.message)
    process.exit(1)
  }
}

module.exports = { storeBuilderConfig, SKIP_PACKAGE_SIGNING }
