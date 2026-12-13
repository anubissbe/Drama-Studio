# CivitAI Integration: models, LoRAs and workflows browser — design

Status: design written 2026-12-05 against the checkout at `v0.6.10` (`200fef7`), Electron 44,
React renderer in JavaScript + JSDoc (Cast Locker precedent). **Slice 1 is implemented** (see
§12); this document stays the review artifact for phases 2–3. Every API fact marked *verified*
below was probed live against `civitai.com` with a Bearer token on 2026-12-05, not read from
memory.

Owner decisions (2026-12-05): design doc first; the browser lives in a **Discover-style modal**
entered from Generate and Settings › Workflow setup; NSFW is opt-in per user setting. That setting is now shared: **Settings › Content** owns it for the whole app (see [MATURE_CONTENT.md](MATURE_CONTENT.md)), The browser header toggle and the `nsfw` parameter on the agent tools read the same value.

## 1. Request

> "Integratie met CivitAI API om workflows, modellen en lora's te kunnen gebruiken en NSFW opties."

The three content asks map onto one CivitAI concept — a **model** with versions and files:

| Ask | CivitAI mapping (verified via `GET /api/v1/enums`) |
| --- | --- |
| Workflows | Model types `Workflows` and `ComfyWorkflows` exist as first-class downloadable model types. No image-metadata scraping needed for Slice 1. |
| Models | `Checkpoint`, plus `VAE`, `Controlnet`, `Upscaler`, `TextualInversion`, … (full enum in §2.2). |
| LoRAs | `LORA`, `LoCon`, `DoRA`. |
| NSFW options | Server-side `nsfw=true` list filter *and* per-model/per-image `nsfw`/`nsfwLevel` fields; user-facing toggle (§7). |

Slice 1 = browse, search and install for all model types plus workflows, with the NSFW toggle.
Phase 2 = reuse an image's generation data (`hasMeta` images, §9). Phase 3 = MCP tools and depth.

## 2. Verified API contract (live-tested 2026-12-05)

### 2.1 Endpoints

| Endpoint | Use | Auth |
| --- | --- | --- |
| `GET https://civitai.com/api/v1/models` | Search/browse with filters; items include `modelVersions[].files[]` inline (verified). Add `primaryFileOnly=true` to slim payloads. | Public (Bearer optional, raises completeness) |
| `GET /api/v1/models/{id}` | Full detail: all versions, files, images. Verified on model 827184. | Public |
| `GET /api/v1/enums` | `ModelType`, `BaseModel`, `ActiveBaseModel`, … for filter dropdowns. Verified. | Public |
| `GET /api/download/models/{MODEL_VERSION_ID}?fileId={FILE_ID}` | Download with the Bearer header → 307 to a signed R2 URL. Verified end-to-end (range request, §2.3). | Bearer required for gated/early-access; send always when present. |
| `GET /api/v1/images?modelVersionId=…&username=…&withMeta=true` | Phase 2: a version's showcase with generation data (§14). One image is `?imageId=…`; `/api/v1/images/{id}` is a 404. | Public |

### 2.2 Gotchas verified live — the client must encode these

1. **`types` is case-sensitive and uppercase**: `LORA`, not `LoRA`. Valid values (from `/enums`):
   `Checkpoint, TextualInversion, Hypernetwork, AestheticGradient, LORA, LoCon, DoRA, Controlnet, Upscaler, MotionModule, VAE, TextEncoder, UNet, CLIPVision, Poses, Wildcards, Workflows, ComfyWorkflows, Detection, VisionLanguage, CLIP, LLM, Other`.
2. **Error bodies are JSON with HTTP 400** (`{"error":{"name":"ZodError",…}}`). Naive `items ?? []` parsing renders a bad request as "no results" — this cost two debugging rounds. Detect and surface `error.name` instead.
3. **Valid `sort` values**: `Highest Rated` (default) | `Most Downloaded` | `Most Liked` | `Most Discussed` | `Most Collected` | `Most Images` | `Newest` | `Oldest`. Anything else is a 400 (`Top Rated` fails). Optional `period`: `AllTime|Year|Month|Week|Day`.
4. **Pagination**: opaque cursor via `metadata.nextCursor` (verified present). `query=` requires cursor pagination and is incompatible with `page=`.
5. **Server-side NSFW filter exists**: `nsfw=true` includes mature content (verified: an `nsfw:true` LoRA returned top of the list; without it, SFW results only). Docs note it is ignored in SFW-gated regions → keep client-side badges as defense (§7).
6. **The download path segment is the model VERSION id**, not the file id (`/api/download/models/{versionId}?fileId={fileId}`); using the file id 404s. Always pass `?fileId=` explicitly — without it the server picks a variant (observed disposition `filename="Checkpoint.safetensors"` for an NSFW-variant request).
7. **The signed R2 URL expires**: `X-Amz-Expires=86400` (24 h). Never cache or persist resolved download URLs; re-resolve per install attempt and after a resume gap. Range requests work through the redirect chain (`206`, exact total bytes) → resumable downloads are viable (§5).
8. **`files[]` shape** (verified): `{ id, sizeKB, name, overrideName, type, pickleScanResult/Message, virusScanResult/Message, scannedAt, metadata:{format,size,fp,isRequired}, hashes:{SHA256,BLAKE3,CRC32,AutoV1..3,…}, downloadUrl, primary }`. `sizeKB` is real kilobytes (verified against the CDN byte count: 6.775.430 KB ≈ 6.938 GB total). Scan statuses (`Success`) are worth surfacing as trust badges; `metadata.fp/format` drive the file picker.
9. **Images inline on versions**: `modelVersions[].images[]` (16 on the probe) with `{url, nsfwLevel, width, height, hasMeta, hasPositivePrompt, …}` — enough for grid cards and Phase 2 targeting. Whether list responses inline them too is a build-time check (§10); fallback is one detail call per opened card.
10. **No visible rate-limit headers** through Cloudflare. Throttle client-side (~1 request/500 ms on typeahead) and cache response pages briefly in-memory.

## 3. What already exists (reuse map)

| Area | Existing code | Consequence |
| --- | --- | --- |
| Download URL awareness | `electron/main.js` ~L3686 `isLikelyModelDownloadUrl` already treats `civitai.com/api/download/models/…` and `/api/v1/model-versions/…` as model downloads for the Electron download intercept. | Consistent with native `downloadURL()`; our installer stays in-house but the URL shape is already product-known. |
| Model install pipeline | `workflowSetup:install` (`main.js` ~L5922): plan tasks `{filename, targetSubdir, sha256?, …}` → `resolveModelDownloadFolder` → `downloadFileWithProgress`, with **SHA-256 verification already implemented** (`main.js` L1483 "Checksum mismatch") and `workflowSetup:progress` events. | CivitAI install = the same task shape plus an optional source descriptor (§5). No new downloader, no new verify code, progress UI free. |
| Folder resolution | `electron/comfyModelPaths.cjs` — `extra_model_paths.yaml` + Comfy Desktop instance-model-paths; `resolveModelDownloadFolder` (L244); `workflowSetup:checkFiles` / `workflowSetup:diskSpace`. | Target folders honor the user's real ComfyUI model layout; disk pre-check reuses an existing IPC. |
| Secret-in-main settings | `sfxR2` (`main.js` L4317–4394): main-only settings key refused by generic settings IPC, `safeStorage.encryptString` → base64 `secretEnc`, graceful refusal when encryption is unavailable. | The CivitAI token copies this pattern exactly (§4.2). |
| Modal hosting | `DiscoverModal.jsx` hosted via `WatchHost` in `help/HelpCenter.jsx`; Welcome entry. | Precedent for a lazily-hosted modal with one open-action; the Civitai browser follows it (§6). |
| Resume + size caps | `electron/sfxR2Pack.cjs`, `stockDownload.cjs`: Range resume, SHA-256, origin lock, size ceilings. | Download hardening reference for `civitaiBrowser.cjs`. |

## 4. New code

### 4.1 Files

| File | Responsibility |
| --- | --- |
| `src/utils/civitaiModels.mjs` (pure) | Enum constants (types/sort/period, frozen); query builder (uppercase-type normalization, `primaryFileOnly=true`, cursor pass-through); **ZodError-body detection** (§2.2.2); model normalizer for the UI; type → target folder map incl. the workflows special case (§5.1); `sizeKB` → bytes/human formatter; download descriptor builder `{versionId, fileId}`; NSFW card filter helper. |
| `src/services/civitai.js` (bridge) | Renderer side: wraps `electronAPI.civitai.*`; settings glue for the toggle (renderer-side setting) and token state (main-side only); open/install orchestration calling store actions. |
| `electron/civitaiBrowser.cjs` | Main-process client + installer: `net.fetch` with Bearer, **host allowlist `civitai.com`** (+`image.civitai.com` for covers), enums cache, in-memory page cache; `installModel(plan)` extending the workflowSetup task machinery — rebuilds the download URL from `{versionId, fileId}` itself (§5.2), downloads with progress/resume/SHA-256 verify, writes into the resolved folder. Settings get/set with safeStorage. |
| `electron/preload.js` | Adds `electronAPI.civitai`: `search(params)`, `getModel(id)`, `getEnums()`, `testToken()`, `readSettings()` / `writeSettings({token})`, `installModel(plan)`. Same narrow-bridge rule as everything else. |
| `src/components/civitai/CivitaiBrowserModal.jsx` + small host/store slice | The browser UI (§6). Follow the WatchHost pattern: one open action, modal mounted lazily inside `<App />`. |
| Settings › **Civitai** section | Token input with Test button (Comfy.org API-key precedent), NSFW toggle mirror, "requires your own CivitAI account" copy. |

JavaScript + JSDoc throughout; pure planning in `.mjs` with Node tests, per repo convention.

### 4.2 Settings and the token

- New main-only settings key `civitai` — added to the generic-settings IPC refusal list next to `sfxR2`/`chatApiKey.*`, stored as `{ tokenEnc: base64(safeStorage(token)) }`. The renderer never sees the raw token after save; it reads back `{ hasToken, encryptionAvailable }`.
- **Test button**: CivitAI has no public whoami endpoint. Probe candidates (pick at build time): `GET /api/v1/models?favorites=true&limit=1` (documented as auth-required → 200 vs 401 discriminates) or a range-HEAD on any download URL. Recorded in §10 open items.
- Token only ever sent as the `Authorization: Bearer` header to allowlisted hosts; never logged, never echoed by `readSettings`.

## 5. Install flow and folder mapping

### 5.1 Type → target folder

| CivitAI type(s) | Target |
| --- | --- |
| `Checkpoint` | `models/checkpoints/` |
| `LORA`, `LoCon`, `DoRA` | `models/loras/` |
| `TextualInversion` | `models/embeddings/` |
| `VAE` | `models/vae/` |
| `Controlnet` | `models/controlnet/` |
| `Upscaler` | `models/ESRGAN/` (ComfyUI upscale-model loader folder) |
| `Workflows`, `ComfyWorkflows` | **Not under the models root**: `<comfyRoot>/user/default/workflows/`. Special case in the installer; user can override any target with a folder picker at install time. |
| Everything else (`MotionModule`, `Other`, …) | Folder picked by the user at install time, defaulting to `models/`. |

Folders resolve through `resolveModelDownloadFolder` (extra_model_paths-aware) exactly like today's workflow installs; only the workflows case bypasses it with an explicit override.
A workflow file landing in that folder is not runnable by itself: Drama Studio only launches workflows it has
imported. **Generate › My Workflows** lists `user/default/workflows` under *In your ComfyUI folder* and imports a file
with one click (`src/utils/comfyWorkflowFolder.mjs` lists and reads, `src/services/comfyUiWorkflows.js` imports through
the same `analyzeWorkflowForImport` + `importComfyTemplate` path as the MCP `import_comfyui_workflow` tool). The same
list catches workflow files installed before this existed and files dropped in by hand; API-format graphs are rejected
with a message pointing at ComfyUI's "Save to Drama Studio" instead.

### 5.2 Install task contract

The renderer sends a descriptor, main rebuilds everything trustworthy:

```js
{
  filename: 'my-lora.safetensors',       // display name + final file name (overrideName aware)
  targetSubdir: 'loras',                  // or absolute override chosen by the user
  civitai: { versionId: 2883731, fileId: 2763986 }, // source of truth for the URL
  sha256: '…files[].hashes.SHA256 lowercased…',     // verified before rename, main.js L1483 path
  sizeBytes: Math.round(sizeKB * 1024),              // diskSpace pre-check
}
```

- Main resolves `https://civitai.com/api/download/models/{versionId}?fileId={fileId}` **itself** from the descriptor (a renderer-supplied `downloadUrl` is accepted only after host/path allowlist checks — mirrors the sfx origin-lock principle).
- Bearer header attached; 307 followed; Range resume when a partial file exists and the size matches.
- Progress via existing `workflowSetup:progress` events; batch install of a model's primary files supported.
- **No ComfyUI folder** (cloud-only mode): browse stays available, Install is disabled with an
  `ensureComfyFor('civitai-browser')` prompt per the ComfySetupGate rules — the guard, not a new one.

## 6. UI — CivitaiBrowserModal

- **Entry points**: Generate tab toolbar button; Settings › Workflow setup ("Browse CivitAI models"); optionally Help Center later.
- **Filter row**: search input (debounced ~400 ms, cursor pagination with "load more"), type chips from `/enums` (curated first: Checkpoint, LORA, LoCon, DoRA, Workflows/ComfyWorkflows merged into one chip, VAE, Controlnet, Upscaler, TextualInversion), base-model select (`ActiveBaseModel` enum), sort + period selects with the verified enums only (§2.2.3).
- **Grid cards**: cover = first inline version image; name, creator, type chip, download count, NSFW badge; card opens a detail side panel (like existing drawer patterns — Cast Locker precedent).
- **Detail panel**: sanitized description HTML, stat row, version selector, file rows with `metadata.fp/format`, human-readable size, scan badges (`virusScanResult`/`pickleScanResult`), SHA-256 prefix, per-file Install button.
- **NSFW control** in the modal header (mirror in Settings): toggle sends `nsfw=true|false`; when off, also blur/badge cards whose `model.nsfw === true` or image `nsfwLevel !== 'None'` (defense against region gating). First enable shows a one-time confirm dialog (`ConfirmDialog` children pattern).
- **i18n**: every new English string gets its Japanese counterpart — `test:i18n` enforces parity.

## 7. NSFW design summary

Three layers, all cheap: (1) server-side `nsfw=true` only when the toggle is on; (2) client badges/blur from `model.nsfw`, version/image `nsfwLevel`; (3) one-time confirmation copy on first enable. Token requirements are unchanged by NSFW except gated downloads, which already need the Bearer header we always send. Copy in Settings notes that mature content depends on the user's own CivitAI account settings/region.

## 8. Security and ToS notes

- Token: safeStorage at rest (§4.2), main-only settings key, Bearer to allowlisted hosts only, never logged or echoed back raw.
- Renderer hardening: description HTML sanitized; cover images load from `image.civitai.com` via `<img>`; no Node access in renderer (standard bridge rule).
- Install hardening: host+path allowlist on any supplied URL, SHA-256 verify before rename (existing code), size ceilings and disk-space pre-check reuse.
- ToS/credit etiquette: CivitAI's own "Downloading via API" guide documents Bearer-token downloads from third-party tools; keep request volume sane (§2.2.10) and surface license info (`allowCommercialUse`, creator link) in the detail panel so users check per model.

## 9. Phases

1. **Slice 1 (this document → build)**: §4–§8 — browse/search/install for models, LoRAs and workflows; NSFW toggle; token settings with Test.
2. **Phase 2**: generation data from posts — images flagged `hasMeta` offer prompt/workflow reuse into the existing imported-workflow/prompt-library paths (this is where image metadata finally matters; Slice 1 does not need it). **Built: see §17.**
3. **Phase 3**: **agent tools shipped in Slice 2** (§13: `search_civitai`, `get_civitai_model`, `install_civitai_model`, `get_civitai_install_status`) behind the preview-and-approve rules. Installed-model detection (§14), favorites and the license badge (§15) shipped. Model slot overrides for bundled local workflows (§10.2) are built — see §16.

## 10. How this feeds the scene makers — the NSFW video path

Question from review: do Drama Studio's existing guided creators (scene makers) have an NSFW-video angle here? Mapping, verified against the checkout:

### 10.1 What already exists today

- **Creators**: Short Film Easy Mode (script import → keyframes → `short_film_dialogue_ltx2_3_ia2v`), Music Video Easy Mode (`music_video_shot_ltx2_3_i2v_audio`, whose "Power Lora Loader" rgthree node 2150 already exposes per-shot-type **talking-head / camera LoRA toggles** with strengths), UGC Ad Creator, frame chaining for continuity, Cast & Wardrobe Locker anchors (content-agnostic — a face anchor is just an image).
- **Local engines**: LTX-2.3 (`t2v/i2v/ia2v/id-lora`) and WAN 2.2 14B (`t2v/i2v`). Cloud: Seedance 2.0, Kling O3, Vidu Q2, Grok video, MiniMax H3 R2V — all moderated **at the provider**, so NSFW video realistically lives on local engines only.
- **NSFW-readiness already baked into the graphs**: the bundled LTX workflows load `gemma-3-12b-it-abliterated_lora_rank64_bf16` as text encoder LoRA (abliterated = refusals removed), and face-lock presets drive LoRA strengths on slots 101/102 (`src/services/comfyui.js:1558`). The uncensored lane is therefore half-built already; what it lacks is **supply** — the right checkpoints and LoRAs.

### 10.2 The gap CivitAI closes, and its limit

Bundled graphs pin models by filename (`wan2.2_i2v_*_14B_fp8_scaled.safetensors`, `ltx-2.3-*`), and imported-workflow bindings cover prompts/media/seed/dimensions — model-name overrides are not a first-class binding (project context; confirm at build). Consequence: installing an NSFW checkpoint or LoRA from CivitAI lands it in ComfyUI's folders, but the easy modes keep loading their pinned files. Today's bridges:

1. **Custom workflows**: `Workflows`/`ComfyWorkflows` installs go to `<comfyRoot>/user/default/workflows`; a CivitAI NSFW stack (e.g. WAN i2v + LoRA set) opens there and drives jobs through the existing imported/custom-workflow path with prompt bindings — works in Slice 1, no new code.
2. **Model slot overrides** (Phase 3): expose per-workflow unet/lora/clip name overrides populated from files on disk (`workflowSetup:checkFiles` enumeration), so scene makers run CivitAI-installed stacks without hand-editing graphs. Built for the Generate › Local workflows (§16).

### 10.3 Product note

CivitAI has no creators of its own — Drama Studio's creators are the scene-maker layer, and CivitAI is the supply side (models, LoRAs, ready-made ComfyWorkflows). WAN 2.x and LTX-Video carry the deepest NSFW ecosystems on CivitAI, which lines up exactly with the two local engines already bundled.

## 11. Open items to settle during build

- Test-button probe endpoint for token validity (§4.2 candidates).
- Whether list responses inline version images for grid cards; fallback = detail call per opened card (§2.2.9).
- Exact ComfyUI workflows folder on real installs (`user/default/workflows` is current standard; verify against the detected comfyRoot, keep user override).
- Rate-limit behavior under pagination bursts (tune throttle after first live use).
- ~~`/api/v1/images/{id}` returned 404~~ — settled in §14: there is no single-image route; use `?imageId=`.

## 12. Slice 1 as built

| File | What it does |
| --- | --- |
| `src/utils/civitaiModels.mjs` (+ `.test.mjs`) | Enum constants, query builder (uppercase types, cursor vs page, verified sort/period only), ZodError detection, page/model normalizers, type → folder map, `sizeKB` → bytes/human, `{versionId, fileId}` download-URL builder and parser, host allowlist, install descriptor, NSFW card helper, HTML → plain-text description. Shared with main. |
| `electron/civitaiBrowser.cjs` (+ `tests/civitaiBrowser.test.mjs`) | `net.fetch` client with the Bearer token, enums (30 min) and page (60 s) caches, throttle, token storage through `safeStorage` under the main-only `civitai` settings key, Test-token probe, and the installer: URL rebuilt from ids, host allowlist, Range resume through a `.part` file, size check, SHA-256 verify before rename, `civitai:progress` events, one install at a time. |
| `electron/main.js` | `civitai:*` IPC (`search`, `model`, `enums`, `settings:get/save`, `token:forget`, `token:test`, `install`, `chooseFolder`) and `resolveCivitaiTargetFolder`: same `extra_model_paths`-aware folder resolution workflow setup uses, workflows under `<comfyRoot>/user/default/workflows`, optional absolute override per file. `civitai` joins `sfxR2` in `isMainOnlySettingKey`. |
| `electron/preload.js` | `electronAPI.civitai` — narrowed arguments, token write-only, ids for downloads, progress subscription. |
| `src/services/civitai.js` | Renderer bridge, enums fallback, the `civitaiNsfw` setting, the one-time NSFW acknowledgement, and `installCivitaiFile` (ComfyUI root from settings + `ensureComfyFor('civitai-browser')`). |
| `src/components/civitai/CivitaiBrowserModal.jsx`, `src/components/CivitaiBrowserHost.jsx` | Lazy modal hosted once in `<App />`, opened through `OPEN_CIVITAI_BROWSER_EVENT` (same pattern as Import pack): search with 400 ms debounce, curated type chips, base-model/sort/period selects, card grid with NSFW blur, detail panel (version selector, file rows with format/fp/scan badges/SHA prefix, per-file Install and folder picker), progress bar, license/creator note. |
| `src/components/settings/CivitaiSettings.jsx` | Settings › **CivitAI**: browse button, token field with Save/Test/Remove, encryption warning, NSFW mirror. Entry points also in Generate › My Workflows and Settings › Workflow setup. |

Deviations from the design, on purpose:

- Descriptions are shown as **plain text** (`civitaiHtmlToText`) instead of sanitized HTML, so no markup ever reaches the renderer.
- The browser lives in its own host component rather than inside `help/HelpCenter.jsx`; the WatchHost pattern it copies is unchanged.
- The file picker override is per file (`civitai:chooseFolder`), not a modal-level folder setting.

## 13. Slice 2 as built — the assistant and external agents

The chat panel and any MCP client can now find, preview and install CivitAI files through the same client the
browser uses. Four tools, one bridge, no second download path:

| File | What it does |
| --- | --- |
| `electron/civitaiMcp.cjs` (+ `tests/civitaiMcp.test.cjs`) | The agent bridge: `search`, `describeModel`, `buildInstallPlan`, `install`, `installStatus`. Owns the product rules — `nsfw: true` is refused unless the user turned the toggle on, installs need a configured ComfyUI folder, and one download runs at a time — and tracks each download as a job with its latest progress, result and errors. |
| `electron/mcpServer.js` | `search_civitai`, `get_civitai_model`, `install_civitai_model` (previewOnly by default) and `get_civitai_install_status`, plus a "Find And Install A CivitAI Model Or Workflow" recipe, instruction text, and entries in `toolsAllowedWithoutProject` — none of this needs an open project. |
| `electron/civitaiBrowser.cjs` | `installModel` now takes an optional `onProgress`, so the job can follow a download started from the chat panel or an external client (there is no browser window to read `civitai:progress` then). |
| `electron/main.js` | Builds the bridge from the existing client: ComfyUI root from settings, the `civitaiNsfw` setting, `fs.existsSync` for the "already installed" answer, and the same `resolveCivitaiTargetFolder`. |
| `src/services/chatAgent.js` | `search_civitai` and `get_civitai_model` in the core tool set; `install_civitai_model` and `get_civitai_install_status` in the extended set. `install_civitai_model` carries `previewOnly`, so the panel always previews and the user applies. |
| `src/components/CivitaiBrowserHost.jsx` | A download started by an agent shows as a small progress pill over the app — also on the welcome screen, where no project exists yet. A multi-GB fetch must never be silent. |

Design notes:

- **Install is a job, not a call.** The renderer bridge gives up after 60 s (`performMcpBridge` timeout) and a model
  is many minutes of download, so the tool answers with a `jobId` and the client polls. Downloads run in the main
  process where they already ran.
- **The preview is the approval.** `buildInstallPlan` resolves the model, version, file, task and destination
  folder without fetching a byte, and reports `alreadyInstalled`, size and SHA-256. `install_civitai_model` defaults
  to that; the applied call re-resolves everything from CivitAI rather than trusting the previewed descriptor.
- **A bug found by building it.** The skip path in `installModel` referenced an undeclared `size`, so installing a
  file that was already on disk reported a failed download (`size is not defined`). Found by the end-to-end run,
  fixed, and covered by a regression test.
- **An installed workflow is importable, not just present.** The workflows folder is listed in **Generate › My
  Workflows** (*In your ComfyUI folder*) with a one-click **Import** that registers a `tpl-` workflow, so a CivitAI
  install no longer disappears into a directory nothing read.
- **"Use" stays in the existing lanes.** A workflow file lands as `.json` in `<comfyRoot>/user/default/workflows`;
  its `targetPath` goes straight into `import_comfyui_workflow`, then `install_workflow_setup` and
  `queue_timeline_template_generation`. LoRAs and checkpoints are referenced by filename from ComfyUI workflows, so
  per-workflow model-slot overrides (§10.2, Phase 3) remain the piece that would let the easy modes swap them in.
- §9 Phase 3 follow-ups: installed-model detection (§14), favorites and the license badge (§15), model slot overrides (§16).

## 14. Installed-model detection

A file counts as installed when the folder an install would use (same `resolveCivitaiTargetFolder`, plus two
levels of subfolders) holds a file with the same SHA-256, or the same name and size (the cheap pre-check, no
hashing). Only files whose size matches CivitAI's `sizeKB` are ever hashed, at most eight per file.

| File | What it does |
| --- | --- |
| `src/utils/civitaiModels.mjs` | `matchCivitaiInstalledFile` (the rules above), `civitaiSizesMatch` (±1 KB for `sizeKB` rounding), `normalizeCivitaiSha256`. |
| `electron/civitaiInstalled.cjs` (+ `tests/civitaiInstalled.test.cjs`) | Folder listing (skips `.part` files) and a SHA-256 cache keyed by path + mtime + size, bounded, shared between concurrent asks; a failed hash is not cached. |
| `electron/main.js`, `electron/preload.js` | `civitai:installed` takes only the model type and CivitAI file facts; the ComfyUI root and folder come from main. |
| `src/components/civitai/CivitaiBrowserModal.jsx` | The file row's Install button becomes a disabled **Installed** with the matching path; a different file using the same name is noted. Re-checked after an install. |
| `electron/civitaiMcp.cjs` | `get_civitai_model` files carry `installed` (and `installedPath`, `installedMatch` when true); the install preview's `alreadyInstalled` uses the same answer. |

The renderer never hashes. Files installed into a picked override folder are not looked for.

## 15. License badge and favorites

| File | What it does |
| --- | --- |
| `src/utils/civitaiModels.mjs` | `civitaiCommercialUse(model)` → `{ status: 'allowed' \| 'not-allowed' \| 'unknown', uses }` from `allowCommercialUse` (array on current models, a single string on older ones; anything but `None` permits some commercial use). `favorites: true` adds `favorites=true` to the models query. |
| `src/utils/civitaiFavorites.mjs` (+ `.test.mjs`) | Local favorites: a compact card snapshot per model (no description, one cover), toggling, cleanup of whatever `settings.json` holds (deduped, newest first, capped at 500), and the Favorites filter, which applies the search text, type chips, base model and the mature toggle locally. |
| `src/stores/civitaiFavoritesStore.js` | The list as React state, saved through the generic settings bridge under `civitaiFavorites`. Optimistic toggle with rollback when the write fails. |
| `electron/civitaiBrowser.cjs` | `searchModels({ favorites: true })` refuses without a stored token (`CIVITAI_TOKEN`, no request goes out) and skips the page cache, so a removed token or a changed favorite shows on the next request. |
| `src/components/civitai/CivitaiBrowserModal.jsx` | A compact license badge on each card (hidden when CivitAI says nothing, so it never promises more than the model page), a heart on cards and in the detail header, and a **Favorites** filter. With a token stored, a small source picker switches between *Saved on this computer* and *My CivitAI account* (`GET /api/v1/models?favorites=true`, Bearer token from main). |

- **The mature filter still applies.** While the NSFW toggle is off, mature favorites are left out of the Favorites view (not blurred) and the view says how many are hidden. A snapshot keeps the highest mature level seen, so this also works offline.
- Favorites need no account. The account source is read-only: the heart always edits the local list.

## 16. Model slot overrides as built (Phase 3)

A bundled local workflow's detail in **Generate › Local** has a collapsed **Advanced: models** disclosure. Each
model slot of the graph — checkpoint, diffusion model (unet), LoRA, text encoder (clip) — gets one dropdown of the
matching files in the user's ComfyUI folder. **Default** keeps the bundled file; nothing changes until a creator picks
something else.

| File | What it does |
| --- | --- |
| `src/utils/workflowModelSlots.mjs` (+ `.test.mjs`) | Pure: finds slots in an API-format graph (`CheckpointLoaderSimple`, `UNETLoader`, `LoraLoader`/`LoraLoaderModelOnly`, `CLIPLoader`, `DualCLIPLoader`, LTX `LTXVAudioVAELoader`/`LTXAVTextEncoderLoader`), applies overrides to only those inputs, sanitizes filenames, keeps the per-workflow store. |
| `electron/modelFolderListing.cjs` (+ `tests/modelFolderListing.test.cjs`) | `workflowSetup:checkFiles` takes an optional `listSubdirs` and answers `listings`: relative model filenames from a fixed set of folders (`checkpoints`, `diffusion_models`+`unet`, `loras`, `text_encoders`+`clip`) and their `extra_model_paths` entries, two levels deep, bounded. |
| `src/services/workflowModelOverrides.js` | Storage under `drama-studio-workflow-model-overrides-v1` (machine-specific, so app storage, not the project file), the listing call, and `applyStoredModelOverrides` for the queue. |
| `src/components/generate/WorkflowModelSlots.jsx` | The disclosure (`generate.modelSlots.*` strings, en/ja). Reads the disk only when opened. |
| `src/components/GenerateWorkspace.jsx` | Applies the stored overrides after the workflow's own `modify*` step and before `queuePrompt`; logs what was swapped in the ComfyUI log. |

Design notes:

- **Slot = kind + bundled default filename.** The LTX checkpoint is read by three loader nodes and shows as one row; a
  future bundled graph with a different default simply stops matching an old override instead of hitting the wrong node.
- **Only filenames change.** Node ids, links, strengths and every other input stay as bundled; tests assert this against
  the real WAN 2.2 and LTX 2.3 graphs.
- **Local only.** Comfy Cloud runs and imported workflows are untouched (imported workflows can already be edited in
  ComfyUI). Workflows that run from another surface (`runsFrom`) and the scene-maker graphs do not show the disclosure yet.
- Compatibility is by folder: a dropdown lists the files of that model type, not a check that a LoRA matches the base
  model. ComfyUI rejects a missing file on queue as before.

## 17. Phase 2 as built — reuse an example image's prompt or workflow

The `/images` endpoint was probed live (anonymous, 2026-12-13) before building:

- `GET /api/v1/images/{id}` is a **404** for every id: there is no single-image route. One image is
  `GET /api/v1/images?imageId={id}`.
- `meta` is `null` on every item unless **`withMeta=true`** is sent.
- Meta comes **flat** on list queries (`meta.prompt`) and **nested** on the `imageId` query (`meta.id` +
  `meta.meta.prompt`).
- ComfyUI images carry **`meta.comfy`, a JSON string** `{ prompt: <API graph>, workflow: <UI graph> }`
  (sometimes only `workflow`). `meta.workflow` is something else: CivitAI's own generator writes `"txt2img"`.
- Version images in `/api/v1/models/{id}` have `hasMeta` but **no id**. The creator's showcase comes back with
  ids and meta from `?modelVersionId={v}&username={creator}&withMeta=true`, and matches the version images on the
  GUID in the image URL (16 of 16 on model 827184).
- `nsfw` takes a level (`None` … `X`) and filters the examples like the model list does.

| File | What it does |
| --- | --- |
| `src/utils/civitaiImageMeta.mjs` (+ `.test.mjs`, fixtures in `tests/fixtures/civitai-images.json`) | URL builder (`withMeta`, `imageId` vs `modelVersionId`+`username`, `nsfw` level), flat/nested meta reader, `meta.comfy` parser (UI vs API graph), the positive prompt of an API graph when `meta.prompt` is missing (follows the sampler's `positive` link only; a prompt loaded from a file or shared with the negative side gives none rather than a guess), page normalizer that drops images with nothing to reuse and leaves workflow graphs out, showcase GUID matching, prompt-library draft and import names. Shared with main; listed in `build.files`. |
| `electron/civitaiBrowser.cjs` | `getImageExamples` (cached 60 s like model pages) and `getImageWorkflow` (one image by `imageId`, returns the UI graph or a `CIVITAI_NO_WORKFLOW` error). Same host allowlist, Bearer token and error-body handling as browse. |
| `electron/main.js`, `electron/preload.js` | `civitai:imageExamples` and `civitai:imageWorkflow`, with narrowed arguments (ids, creator name, cursor, `nsfw` boolean). |
| `src/services/civitai.js` | `getCivitaiImageExamples` (matches the showcase) and `importCivitaiImageWorkflow`, which runs `ensureComfyFor` and then the new `importComfyUiWorkflowGraph`. |
| `src/services/comfyUiWorkflows.js` | `importComfyUiWorkflowGraph`: the analyze + `importComfyTemplate` path My Workflows uses, for a graph already in memory. The folder import now goes through it. |
| `src/components/civitai/CivitaiBrowserModal.jsx` | **Example prompts** in the detail panel, shown when the version has `hasMeta` images and loaded on request (one call, not one per card). Each example shows its prompt and settings; **Use prompt** opens the prompt library with the prompt as a draft to review and save, and **Import workflow** registers the ComfyUI workflow as a local workflow and reports missing nodes or models the same way the workflow-file import does. Mature thumbnails are blurred while the toggle is off. |
| `src/App.jsx` | The welcome screen also mounts the prompt library and the ComfyUI-required dialog, since the CivitAI browser opens there too. |

## Verification record

- `npm run test:civitai`: 31 tests, all passing (`src/utils/civitaiModels.test.mjs`, `tests/civitaiBrowser.test.mjs`).
- `npm run test:i18n`: en/ja parity holds with the new `civitai.*` and `settings.sections.civitai` keys.
- `npx vite build`: the modal is a separate lazy chunk (`CivitaiBrowserModal-*.js`, ~19 kB).
- Live, anonymous, from the dev checkout (2026-12-05):
  - `GET /api/v1/models?types=LORA&…&primaryFileOnly=true` → 200; the page normalizer produced 2 models, 43 versions on the first, cover image, `SHA256`, `virusScanResult`/`pickleScanResult` `Success`, folder `loras`, URL `…/api/download/models/1558543?fileId=1458454`.
  - `GET /api/v1/enums` → 123 base models; the filter row falls back to the built-in list when offline.
  - `sort=Top Rated` → HTTP 400 `ZodError`; detected, not rendered as "no results". The live error body is a large JSON dump, so the UI shows the error name plus a short line.
  - One real install: `add_detail.safetensors`, 37,861,176 bytes, downloaded through the 307 → signed R2 redirect, byte count exact, **SHA-256 matched CivitAI's published hash**, no `.part` left, progress ended `install finished / success / 100%`.
  - Resume: a 100-byte `.part` continued with `Range: bytes=100-` produced a byte-identical, hash-verified file.
  - Recent `ComfyWorkflows` files answered **401 without a token**, so browsing is public but many workflow/LoRA downloads now need the Bearer token — which the installer always sends when one is stored.
- Covered by unit tests rather than a live run at that point (the end-to-end section below covers them):
  token storage/Test with a `safeStorage` stand-in, and the cloud-only guard via the shared `ensureComfyFor`.

### End-to-end in the running Electron app (2026-12-06)

Scripted over CDP against the real app (`electron .` + Vite dev server), own scratch `--user-data-dir`,
`DS_SKIP_COMFY_GATE=1`, `DS_COMPANION_SKIP_REGISTRATION=1`, stand-in ComfyUI folder with `main.py` and
`models/`. **44 of 44 checks passed**, app log clean:

- Bridge: `electronAPI.civitai` exposes the whole surface; `enums` → 123 base models, 23 types;
  `search` → normalized models with covers from `image.civitai.com` and a next cursor; `getModel` detail.
- Install: `add_detail.safetensors` (37,861,176 bytes) installed into `<root>/models/loras` with a matching
  SHA-256 and no `.part` left; a `ComfyWorkflows` file (`Krea2_V2.zip`) installed into
  `<root>/user/default/workflows`. Progress events reach the renderer and end `finished/100%`.
  A descriptor without ids is refused with a readable error. Truncated responses keep a `.part` for resume
  and are reported as "install it again to resume".
- Token: stored through the real `safeStorage` (`hasToken` true, `encryptionAvailable` true), never echoed
  back, `Test token` answers `rejected` for an invalid token against the live API, the generic settings IPC
  cannot read the `civitai` key, and `forgetToken` clears it.
- Guard: in cloud-only mode the install returns `COMFY_REQUIRED` **and** raises the shared ComfyUI prompt.
- UI: the modal opens from the event with 24 live cards; a card opens the detail panel with file rows and
  Install buttons; the first NSFW enable shows the confirmation, persists `civitaiNsfw = true`, the toggle
  reflects it, turning it off persists `false`, and the second enable asks nothing (one-time).
  Escape closes the modal. Settings › CivitAI renders the token field, Test (disabled without a token),
  the browse button and the NSFW mirror.
- Still not covered: an installed/packaged build (asar, so the `build.files` entry for
  `src/utils/civitaiModels.mjs` matters — asserted by `tests/civitaiBrowser.test.mjs`), a valid real token,
  and macOS/Linux.

### Agent tools over CDP in the running app (2026-12-06)

Two scripted probes against the real app, scratch `--user-data-dir`, `DS_SKIP_COMFY_GATE=1`, and a stand-in
ComfyUI folder (`models/`, `custom_nodes/`, `user/default/workflows/`), calling the tools through
`electronAPI.mcp.callTool` — the exact path the chat panel uses:

- **11 of 11** (`search_civitai`, `get_civitai_model`, `install_civitai_model` preview, NSFW refusal, status):
  146 tools listed, live search for `MiniMax H3` LoRAs returns 5 results with ids/base models/page urls, the detail
  call lists versions and files, and the preview resolved
  `<root>/models/loras/minimax_h3_turbo_v4_step600_pruned_comfyui.safetensors` (592 MB, SHA-256 present) while
  leaving the folder empty. `nsfw: true` was refused with the opt-in message.
- **8 of 8** (a real download): `easynegative.safetensors` (24.1 KB, `TextualInversion`) previewed, applied,
  downloaded and hash-verified to `<root>/models/embeddings`, job status `done` at 100 %, no `.part` left, and the
  in-app progress pill was present in the DOM while it ran.

### Phase 2 (2026-12-13)

- `npm run test:civitai`: 59 tests passing, including `src/utils/civitaiImageMeta.test.mjs` against recorded live
  `/images` responses and main-side tests for `getImageExamples` / `getImageWorkflow` with a mocked fetch.
- Live, anonymous, through `createCivitaiBrowser` with Node's `fetch`: model 827184 → 16 `hasMeta` version
  images, the creator's examples (12 with `nsfw=None`) all matched on GUID; a community page for version 3460268
  had a ComfyUI workflow on image 149538485, and `getImageWorkflow` returned its 14-node UI graph.
- Not yet run: the buttons in the running app (prompt-library draft, import into a live ComfyUI).
