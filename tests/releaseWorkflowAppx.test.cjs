'use strict'

// The Microsoft Store package job in .github/workflows/release.yml: opt-in,
// a workflow artifact rather than a release asset, and no change to the
// normal Windows release targets.

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const path = require('path')
const yaml = require('js-yaml')
const pkg = require('../package.json')
const { storeBuilderConfig, SKIP_PACKAGE_SIGNING } = require('../scripts/ci-store-builder-config.cjs')

const workflow = yaml.load(fs.readFileSync(path.join(__dirname, '..', '.github', 'workflows', 'release.yml'), 'utf8'))
const storeJob = workflow.jobs['build-windows-store']
const OPT_IN = "github.event_name == 'workflow_dispatch' && inputs.store_package"

function runText(job) {
  return job.steps.map((step) => step.run || '').join('\n')
}

test('the Store package is an opt-in workflow_dispatch input, off by default', () => {
  const input = workflow.on.workflow_dispatch.inputs.store_package
  assert.equal(input.type, 'boolean')
  assert.equal(input.default, false)
  assert.equal(input.required, false)
  assert.ok(workflow.on.push, 'tag pushes still release as before')
  assert.ok(storeJob, 'release.yml has a build-windows-store job')
  assert.equal(storeJob.if, OPT_IN)
})

test('the Store job runs on Windows after the RIFE runtime build and reuses it', () => {
  assert.equal(storeJob['runs-on'], 'windows-latest')
  assert.ok(storeJob.needs.includes('build-windows'))
  assert.ok(storeJob.needs.includes('signing'))

  const windowsSteps = workflow.jobs['build-windows'].steps
  const rifeBuild = windowsSteps.findIndex((step) => step.name === 'Build and verify Windows RIFE runtime')
  const keep = windowsSteps.findIndex((step) => String(step.uses || '').startsWith('actions/upload-artifact@'))
  assert.ok(rifeBuild >= 0 && keep > rifeBuild, 'the runtime is kept after it is built')
  assert.equal(windowsSteps[keep].if, OPT_IN, 'normal releases do not upload the runtime')

  const download = storeJob.steps.find((step) => String(step.uses || '').startsWith('actions/download-artifact@'))
  assert.equal(download.with.name, windowsSteps[keep].with.name)
  assert.equal(download.with.path, windowsSteps[keep].with.path)
  assert.equal(download.with.path, 'build/rife-runtime/win-x64', 'electron-builder reads the runtime from here')
  assert.match(runText(storeJob), /runtime-package-gate\.cjs staged --platform win32 --arch x64/)
})

test('the Store job builds appx with the runner Windows SDK', () => {
  const text = runText(storeJob)
  assert.match(text, /ELECTRON_BUILDER_WINDOWS_KITS_PATH=/)
  assert.match(text, /makeappx\.exe/)
  assert.match(text, /npx electron-builder --win appx --x64 --publish never --config/)
  assert.match(text, /scripts\/ci-store-builder-config\.cjs \$config --signed/)
})

test('the Store package is uploaded as a workflow artifact, never to the release', () => {
  assert.deepEqual(storeJob.permissions, { contents: 'read' }, 'the job cannot write to releases')
  const text = runText(storeJob)
  assert.doesNotMatch(text, /gh release/)
  assert.doesNotMatch(text, /--publish (always|onTag|onTagOrDraft)/)
  const upload = storeJob.steps.find((step) => String(step.uses || '').startsWith('actions/upload-artifact@'))
  assert.ok(upload, 'the job uploads an artifact')
  assert.match(upload.with.path, /windows-store-x64\.appx$/)
  assert.equal(upload.with['if-no-files-found'], 'error')

  for (const [name, job] of Object.entries(workflow.jobs)) {
    if (name === 'build-windows-store') continue
    assert.doesNotMatch(runText(job), /\.appx|windows-store/, `${name} never publishes the Store package`)
  }
})

test('without signing secrets the Store job warns that smooth motion is off and still builds', () => {
  const warn = storeJob.steps.find((step) => /::warning::/.test(step.run || ''))
  assert.ok(warn)
  assert.equal(warn.if, "needs.signing.outputs.windows != 'true'")
  assert.match(warn.run, /smooth motion will be off/)
  const build = storeJob.steps.find((step) => step.name === 'Build Store package')
  assert.equal(build.if, undefined, 'the package is built with or without signing')
  const signingModule = storeJob.steps.find((step) => /Install-PSResource -Name TrustedSigning/.test(step.run || ''))
  assert.equal(signingModule.if, "needs.signing.outputs.windows == 'true'")
})

test('signed Store builds check that RIFE is Azure-signed inside the package', () => {
  const verify = storeJob.steps.find((step) => step.name === 'Verify Store package')
  assert.match(verify.run, /rife-ncnn-vulkan\.exe/)
  assert.match(verify.run, /Get-AuthenticodeSignature/)
})

test('appx stays out of build.win.target, so normal Windows releases do not change', () => {
  const targets = pkg.build.win.target.map((entry) => (typeof entry === 'string' ? entry : entry.target))
  assert.deepEqual(targets.sort(), ['nsis', 'portable'])
  assert.equal(pkg.build.appx.artifactName, 'Drama-Studio-${version}-windows-store-${arch}.${ext}')
  assert.equal(pkg.build.win.signExts, undefined, 'package.json does not change signing for normal builds')
})

test('Store config signs the executables but never the .appx', () => {
  const env = { AZURE_CODE_SIGNING_ACCOUNT: 'my-account', AZURE_CERTIFICATE_PROFILE: 'my-profile' }
  const signed = storeBuilderConfig(pkg.build, { signed: true, env })
  assert.equal(signed.win.azureSignOptions.codeSigningAccountName, 'my-account')
  // electron-builder takes the AppxManifest Publisher from azureSignOptions.publisherName
  assert.equal(signed.win.azureSignOptions.publisherName, pkg.build.appx.publisher)
  assert.deepEqual(signed.win.signExts, [SKIP_PACKAGE_SIGNING])
  assert.deepEqual(signed.win.target, pkg.build.win.target)
  assert.deepEqual(signed.appx, pkg.build.appx)

  const unsigned = storeBuilderConfig(pkg.build, { signed: false })
  assert.equal(unsigned.win.azureSignOptions, undefined)
  assert.deepEqual(unsigned.win.signExts, [SKIP_PACKAGE_SIGNING])

  assert.throws(() => storeBuilderConfig(pkg.build, { signed: true, env: {} }), /AZURE_CODE_SIGNING_ACCOUNT/)
  assert.throws(() => storeBuilderConfig({ win: {} }), /build\.appx is missing/)
  assert.throws(() => storeBuilderConfig({ win: {}, appx: { publisher: 'Jeffrey Cayao' } }), /Partner Center publisher/)
  assert.throws(() => storeBuilderConfig({ win: {}, appx: { publisher: 'CN=TODO-publisher' } }), /Partner Center publisher/)
  assert.equal(pkg.build.win.signExts, undefined, 'package.json is not changed')
})

test('Store config keeps existing signExts and adds the package skip once', () => {
  const build = { ...pkg.build, win: { ...pkg.build.win, signExts: ['.dll', SKIP_PACKAGE_SIGNING] } }
  assert.deepEqual(storeBuilderConfig(build).win.signExts, ['.dll', SKIP_PACKAGE_SIGNING])
})
