# Security Hardening Plan (deploy builds)

Drafted 2026-10-16. Reconciled against the code on 2026-12-13: items marked
**Shipped** are in the tree and covered by `npm run test:security-hardening`
(`tests/securityHardeningPlan.test.cjs` checks every Shipped row below against
the code, so a regression fails the suite). Items marked **Open** are the
remaining tasks.

Goal: make shipped Drama Studio builds hard to tamper with, hard to lift code
or secrets from, and safe for users, without breaking the guided workflows,
portable projects or the RIFE/FFmpeg runtime gates.

## Honest limits first

Drama Studio is an Electron app: the renderer is JavaScript running in
Chromium and the main process is JavaScript running in Node. **Nothing that
ships to a user's machine can be made impossible to reverse-engineer.** A
determined person can always dump memory, attach a debugger, or patch the
binary. What we can do:

1. Make casual inspection useless (no readable source, no source maps, no
   `asar extract` → readable code).
2. Make tampering detectable and stop tampered builds from running.
3. Make sure there is **nothing worth stealing** inside the package: no
   secrets, no keys, no paid assets. Anything valuable lives on a server and
   is checked there.

Point 3 matters most. Obfuscation slows people down; server-side checks stop
them.

## Current state (audit of the working tree, 2026-12-13)

| Area | State | Where |
| --- | --- | --- |
| Context isolation, no node integration | On for every `BrowserWindow` (splash, main, popups, export worker) | `electron/main.js` |
| Renderer sandbox | `sandbox: true` on every window, including the main window and the export worker | `electron/main.js` |
| `webSecurity` | On for the main window in packaged builds (`!isDev`); off for the export worker only (needs `file://` media) | `electron/main.js` export worker |
| DevTools | Off in packaged builds: `webPreferences.devTools` and the F12 / Ctrl+Shift+I shortcut are gated on `devToolsAllowed` (`isDev` or `DS_ALLOW_DEVTOOLS=1`) | `electron/main.js` |
| Remote debugging switches | Packaged builds refuse to start with `--remote-debugging-port` / `--remote-debugging-pipe` unless `DS_ALLOW_DEVTOOLS=1` | `electron/main.js` top, `tests/remoteDebuggingGuard.test.cjs` |
| IPC sender check | Every `ipcMain` handler rejects calls from frames that are not the app's own page; windows can't navigate away | `electron/ipcSenderGuard.cjs`, `tests/ipcSenderGuard.test.cjs` |
| Electron fuses | `runAsNode`, `NODE_OPTIONS` and `--inspect` off; embedded ASAR integrity and `onlyLoadAppFromAsar` on; cookie encryption on | `package.json` `build.electronFuses` |
| ASAR integrity | On (fuse above) | `package.json` |
| Source maps | Not generated for the Electron build (`sourcemap: false`), excluded from the package (`!**/*.map`), and refused by the content gate | `vite.config.mjs`, `package.json` `build.files`, `scripts/package-content-gate.cjs` |
| Minification | Vite minifies the renderer; main-process files still ship as readable source | `vite.config.mjs`, `electron/` |
| Code signing | Azure Trusted Signing in CI releases; local `exe:latest` builds are unsigned | `scripts/ci-signed-builder-config.cjs`, `docs/AI_RELEASE_HANDOFF.md` |
| Update integrity | electron-updater checks the sha512 in `latest.yml`; signed builds carry `publisherName` in `app-update.yml`, so they only accept updates signed by the same publisher | `electron/appUpdater.cjs`, `scripts/ci-signed-builder-config.cjs` |
| Content Security Policy | Enforced `<meta>` CSP injected into the built `dist/index.html` (main window and export worker): `script-src 'self'` plus hashes of inline scripts, no `unsafe-eval`, `object-src 'none'`, `base-uri 'self'`, `form-action 'none'` | `scripts/vite-csp-plugin.mjs`, `vite.config.mjs`, `tests/contentSecurityPolicy.test.mjs` |
| Local MCP server | Loopback only; rejects browser `Origin` headers, simple (non-JSON) requests and rebound `Host` headers | `electron/mcpServer.js`, `tests/mcpServerOriginGuard.test.cjs` |
| Secrets at rest | R2 secret, assistant API keys, the Comfy Cloud, Comfy.org partner, CivitAI and direct-provider keys stored with `safeStorage` (DPAPI), shielded from the generic settings IPC; the Comfy.org key is added to `extra_data` in main (old plain `comfyApiKeyComfyOrg` values are encrypted on first start) | `electron/main.js` (`isMainOnlySettingKey`), `electron/assistantKeyStore.cjs`, `electron/comfyOrgKey.cjs` |
| Secrets in the package | Gate refuses `R2_*keys*.txt`; no keys are bundled | `scripts/package-content-gate.cjs` |
| Heavy content | SFX packs, models and archives download after install; gate enforces it | `scripts/package-content-gate.cjs` |
| Remote manifests | Discover catalog (this repo's `public/discover/catalog.json`), ComfyUI template index and the SFX pack catalog (R2, SigV4 with the user's keys) are fetched over HTTPS; none carries a content signature | `src/services/discoverCatalog.mjs`, `src/services/comfyTemplateCatalog.js`, `electron/mcpServer.js`, `electron/sfxR2Pack.cjs` |

## Plan

Ordered by value per effort.

### Phase 1: lock the runtime

1. **Electron fuses. Shipped.** `build.electronFuses` in `package.json` sets
   `runAsNode: false`, `enableNodeOptionsEnvironmentVariable: false`,
   `enableNodeCliInspectArguments: false`,
   `enableEmbeddedAsarIntegrityValidation: true`, `onlyLoadAppFromAsar: true`
   and `enableCookieEncryption: true`.
   - **Open task 1a:** `grantFileProtocolExtraPrivileges: false`. Left on on
     purpose: the main window and the export worker load `dist/index.html`
     over `file://`. Flip it only after a packaged smoke test (open project,
     import, play, export, drag-drop) passes with it off.
   - **Open task 1b (verification):** after the next packaged build, record
     the output of
     `npx @electron/fuses read --app "release/win-unpacked/Drama Studio.exe"`
     in `docs/AI_CURRENT_HANDOFF.md`. The tests check the config, not the
     flipped binary.
2. **DevTools off in production. Shipped.** `devToolsAllowed` gates the
   shortcut and `webPreferences.devTools` on every window;
   `DS_ALLOW_DEVTOOLS=1` is the support opt-in. The remote-debugging switch
   guard closes the CDP route that no fuse covers.
3. **Content Security Policy. Shipped (meta tag, enforced).**
   `scripts/vite-csp-plugin.mjs` injects it into the built `index.html` only
   (the dev server needs inline HMR scripts).
   - **Open task 3a (optional):** also send the policy as a response header
     from `session.defaultSession.webRequest.onHeadersReceived`. For
     `file://` pages Chromium has no response headers to rewrite, so this
     only matters if the renderer ever moves to a custom protocol
     (`app://`); then a header also allows `frame-ancestors`, which a
     `<meta>` CSP ignores.
   - **Open task 3b (optional):** narrow `img-src`/`media-src`/`connect-src`
     from any `http:`/`https:` host to an allow-list. Blocked today by
     user-configurable ComfyUI, LM Studio and Ollama URLs and by stock
     providers' image CDNs; it would need a main-process allow-list that
     follows the user's settings.
4. **Sandbox the main window. Shipped.** `sandbox: true` on the main window
   and the export worker (the preload only uses `contextBridge`,
   `ipcRenderer` and `webUtils`). The export worker keeps
   `webSecurity: false` for `file://` media.
   - **Open task 4a:** give the export worker `webSecurity: true` by serving
     media through the existing `comfystudio:` protocol instead of `file://`.
5. **Sign every build users get. Shipped for CI releases.** Azure Trusted
   Signing runs in the release workflow. Local `exe:latest` builds are
   unsigned and stay local-only (process rule, not code).

### Phase 2: make the shipped code unreadable

6. **Bundle and minify the main process. Open.** `electron/*.js|cjs|mjs` ship
   as readable source inside `app.asar`. Task: bundle them with esbuild into
   one minified `main.bundle.cjs` plus `preload.bundle.cjs`, keeping native
   and binary paths (ffmpeg-static, ffprobe-static, RIFE) external, and point
   `package.json` `main` at the bundle.
7. **V8 bytecode for the main process. Open.** Compile the bundled main and
   preload to `.jsc` with [bytenode](https://github.com/bytenode/bytenode)
   at package time, with a small loader `main.cjs`.
   - **Caveats:** the bytecode must be compiled by the *same Electron
     version and arch* (run the compile step with the packaged Electron
     binary). `Function.prototype.toString` returns nothing useful, which a
     few libraries rely on. Several tests read `electron/main.js` as source
     (for example the remote-debugging guard test), so they need to keep
     running against the unbundled source. Test `js-yaml`, `yauzl` and the
     MCP server.
8. **Renderer obfuscation. Open (optional).** Run
   [javascript-obfuscator](https://github.com/javascript-obfuscator/javascript-obfuscator)
   on the Vite output with moderate settings: string-array encoding and
   identifier renaming, no control-flow flattening (1.5 to 3× slower, would
   hurt timeline playback). App chunks only, not vendor chunks. Re-check the
   CSP inline-script hashes afterwards.
9. **Strip debug surfaces from production. Partly shipped.** The CDP
   switches and DevTools are off (items 2 above). Open tasks:
   - **9a:** check the `?export=worker` query against a per-run token that
     main passes to the worker, so the app page can't be switched into worker
     mode by URL alone.
   - **9b:** turn verbose IPC and console mirroring to `app.log` down in
     packaged builds.

### Phase 3: nothing valuable in the package (server side)

10. **No storage keys in the client. Open (needs an owner decision and a
    Cloudflare account).** The R2 read-only keys come from the user's key
    file. For public builds, replace them with a small Cloudflare Worker that
    returns short-lived presigned URLs (`GET /sfx/manifest`,
    `GET /sfx/pack/:id`), rate-limited per install id.
    `electron/r2Client.cjs` keeps working for the owner/dev path.
11. **Licensing / entitlement checks on the server. Not planned** unless
    Drama Studio gets paid tiers (then: server-signed Ed25519 entitlement
    token, verified offline with an embedded public key; separate design
    doc).
12. **Signed content manifests. Open.** The Discover catalog now has a public
    home (`public/discover/catalog.json` in this repo, fetched from
    `raw.githubusercontent.com`), but nothing is signed. Tasks:
    - **12a:** a pure verify module (Node `crypto.verify` with an embedded
      Ed25519 public key, no new dependency) that checks a detached
      `catalog.json.sig`; fetch and verify in the main process and hand the
      renderer only verified data through a narrow IPC handler.
    - **12b:** a signing script for the maintainer (private key stays off
      the repo and out of CI logs) and a release step that publishes the
      `.sig` next to the catalog.
    - **12c:** same for the SFX manifest once the presign Worker (10) exists.
    - The ComfyUI template index is a third-party repo we can't sign; keep it
      read-only data (no code, links opened through the existing external-URL
      checks).
    - Needs an owner decision: who holds the signing key and where.
13. **Update integrity. Shipped for the auto-update path.** electron-updater
    verifies the sha512 and, on signed Windows builds, the publisher name.
    The "notify" path (portable, .deb, macOS) only opens the release page in
    the browser.

### Phase 4: tamper detection and response (optional)

14. **Runtime self-checks. Open (optional).** At start-up, verify the exe's
    Authenticode signer (Windows) matches ours; `electron/rifeRuntime.js`
    already has a `Get-AuthenticodeSignature` helper to reuse. On mismatch,
    show a "This copy of Drama Studio was modified" notice and disable cloud
    features, without crashing or deleting anything.
15. **Crash/tamper telemetry. Not planned** (opt-in only, with a privacy
    note, if ever).

## What not to do

- Don't hide secrets in obfuscated code or "encrypted" config. Anything the
  app can decrypt, an attacker can too.
- Don't use aggressive anti-debugging loops or VM-detection tricks. They
  break on real users' machines (antivirus, remote desktops) and generate
  support tickets.
- Don't block offline use: editing, captions and export must keep working
  without a server (see `AGENTS.md`).

## Remaining rollout

| Step | Change | Risk | Verify with |
| --- | --- | --- | --- |
| 1 | Record `@electron/fuses read` of a packaged build (1b) | None | `npx @electron/fuses read --app "release/win-unpacked/Drama Studio.exe"` |
| 2 | `grantFileProtocolExtraPrivileges: false` (1a), export worker `webSecurity` on (4a) | Medium | Packaged build: open project, import, play, export, drag-drop |
| 3 | Export-worker token, quieter packaged logging (9a, 9b) | Low | Export smoke in the packaged build |
| 4 | esbuild bundle + bytenode for main/preload (6, 7) | Medium | Full smoke + `test:*` suites against the packaged build |
| 5 | Signed Discover catalog (12a, 12b) | Medium | Tampered catalog is refused; offline start still works |
| 6 | Renderer obfuscation (8) | Low–Medium | Playback FPS and export speed unchanged |
| 7 | Presign Worker for SFX + signed SFX manifest (10, 12c) | Medium | Fresh-install SFX download with no keys configured |
| 8 | Authenticode self-check (14) | Low | Re-signed exe shows the notice; signed build doesn't |
