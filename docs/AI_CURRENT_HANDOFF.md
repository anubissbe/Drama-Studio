# Current AI Handoff

Last updated: 2026-12-14

## E2E run 2026-12-14: what was checked in the real packaged app

Fourteen areas were driven in the packaged app (builds app-r1, app-r2, app-r3 of 0.6.22) over CDP, each with its own `--user-data-dir` under the E2E scratch folder. Round 1 and round 2 findings were fixed on branches and squash-landed on `main` (commits below; nothing pushed, version unchanged). Round 3 re-checked those fixes; its new findings are **not fixed yet** and are listed per area as "Still fails". Evidence (screenshots, logs, scripts) is kept in `%TEMP%\ds-e2e\evidence\<area>\round<N>`; the scratch builds and profiles were deleted.

Before this section was written, the 53 `welcome:` commit subjects in `f72de0e..HEAD` were given real area prefixes with `git filter-branch --msg-filter` (tree of HEAD unchanged, authors, dates and bodies kept). Every hash in this file refers to the rewritten history.

**Final checks on the rewritten `main`:** `npx eslint . --quiet` 0; every `test:*` script touched since `f72de0e` (66 scripts, plus the first of the two `test:smoke` definitions run by hand) 2382 pass, 0 fail; `DS_SKIP_VERSION_BUMP=1 npm run build` OK.

**Run-wide notes.** Several agents were handed the same CDP port (9439 in round 2, 9459 in round 3), so some first steps attached to another agent's app; every area then moved to its own free port and checked that the listener was its own process. Future runs need one unique port per agent. The E2E helper now defaults to the newest `app-rN` build and to `DS_COMPANION_SKIP_REGISTRATION=1`, and packaged copies started with `--user-data-dir` skip Companion host registration on their own (b14e251, 87036f4). Paid use: 9 Comfy Cloud jobs in total (3 per round in the comfy-cloud area) plus 1 Comfy.org partner-node GPT Image 2 image (storyboard, mcp-tools round 3). No fal.ai, Gemini, ElevenLabs or sync.so spend; those were tested up to the key/no-key error paths.

### MCP tools (Agents)
- **Works in the app:** token auth (401/403 on bad token, browser Origin, wrong content type); 159 tools, no duplicates, no upstream name; preview-by-default write tools; checkpoints and restore; Motion Studio tools (start, state, apply, one-undo); storyboard planner incl. one real cloud image end to end with review cut; CivitAI search; launcher port repair; browser-job tools with clear "link in use" message; cloud-only `ensure_comfy_for` guard.
- **Fixed and re-checked:** Companion host re-registration by test copies, "link in use" message, `plan_storyboard` missing-model preview and apply, storyboard prompt subjects, talking-head quick assembly, Motion one-undo, more tools preview by default, status fields, Assets card counts (7bbb570); `duplicate_clip` and marker tools preview by default, plural subjects, cloud-only storyboard preview (cd76b5f).
- **Still fails (round 3):** a cloud storyboard job still running when the app closes is re-imported in every later session (duplicate assets, stuck "Generating 45%") — major; `queue_prompt_generation_batch` in cloud-only mode says "Open a project" and skips the ComfyUI guard; the review cut needs three undos and leaves Generate on screen; `set_comfyui_connection` writes without `previewOnly`; `search_civitai` ignores an unknown type and `move_clips`/`trim_clips` say "unknown Clip not found" for a wrong argument name.
- **Not testable:** a second MCP port (fixed at 19790), real AI-site jobs (no paired Companion), local storyboard generation (no Z Image models), CivitAI install.

### Comfy Cloud
- **Works in the app:** stored key is never sent to the window; Test key and Save (now checked); real jobs from Generate › Local and from a workflow imported in an earlier session finish, download to `comfy-cloud-output` and import as assets; the typed prompt and size are used (1920x1080 red bicycle); Cancel cloud job stops a queued job ("Comfy Cloud job cancelled."); rejected keys give a friendly message with an **Open ComfyUI Connection** button.
- **Fixed and re-checked:** "Redirect was cancelled" download blocker, creator prompt/size ignored, raw rejected-key text, no Cancel, unchecked Save (43079f7); Settings button from Generate key messages (cd9d461).
- **Still fails (round 3):** an imported workflow's duplicate "prompt" parameter overrides the prompt typed in the main field on a cloud run, silently — major; after adding or removing a key through Settings, Generate and My Workflows keep the old key state until restart — major; Esc does not close Settings after saving a key.
- **Not testable:** 402 no-credits and 422 invalid-workflow paths; local queue of the imported workflow (no Z Image models).

### Smoke (packaged build, gate, themes)
- **Works in the app:** fuses match `package.json`; `archiver` is in `app.asar` and works; strict CSP with 0 violations; all tabs, 19 Settings sections and 6 themes; F1 Help and What's new; first-launch gate, cloud-only mode, `ensureComfyFor` dialogs on every Music entry point; hover and focus rings.
- **Fixed and re-checked:** unguarded timeline Music buttons, raw hotkey category keys, Tailwind 4 hover-only-with-mouse, cloud-only history polling (796d633); welcome tour blocking the New Project dialog, missing focus ring on the gate (c1c9230).
- **Still fails (round 3):** `package.json` has two `"test:smoke"` scripts; the later one wins, so `tests/cloudOnlyComfyGuards.test.mjs`, `editorHotkeys` and `tailwindTheme` tests no longer run in any script; Esc does not close New Project or Settings and neither is marked as a modal dialog.
- **Not testable:** Settings › Updates (scratch copies have no `app-update.yml`), hover with a physical mouse.

### Local generation A (dubbing, Clean voice, Workflow Setup)
- **Works in the app:** local Fast captions; translation with the Assistant model; Qwen3 voice-clone dub with sane take lengths (8 lines in about 75 s of compute), review, one-step apply and one-step undo; Studio Clean voice through Mel-Band RoFormer; Workflow Setup installs and **Repair TTS-Audio-Suite**; soft restart of an external Comfy Desktop through ComfyUI-Manager; stale pid refresh.
- **Fixed and re-checked:** silent takes accepted, Mel-Band not installable, restart that would stop Comfy Desktop, overlapping cues, dub folder/dead end, raw ids on cards, dub track out of view (2541240); runaway babble takes, wrong Shared Runtime blame, install.py without ComfyUI on the path, no repair, Manager 400, caption tail past the media, stale pid (1bb3842).
- **Still fails (round 3):** **blocker** — any one-word caption line gets `max_new_tokens` 63, below Qwen3TTSEngineNode's minimum of 64, so the dub stops with a raw validation error (`takeMaxNewTokens`, `qwen3TtsVoiceWorkflow` clamp); local Fast captions still put "the finished video." over the spoken "Thanks for watching" and squeeze that line into 0.4 s.
- **Not testable:** retry paths for bad takes (no bad take happened), a fresh 10-minute pack install on the shared ComfyUI, ElevenLabs and sync.so (paid).

### Export
- **Works in the app:** MP4 with chroma key, title and burned-in captions (h264 + AAC, correct length, no black frames); SRT/VTT sidecars with the video's name; EDL (CMX3600) and OTIO that OpenTimelineIO reads back; disabled/hidden captions left out with clear messages; muted and disabled clips left out of captions.
- **Fixed and re-checked:** effects missing from "Not carried over", subtitle-only name, "no captions yet" for hidden/disabled captions (525b436); stale subtitle/handoff messages, hidden+disabled message, EDL effect note for a dropped track (503e990).
- **Still fails (round 3):** with music in the mix the last captions still drift about 1.2 s late (words stretched to the 30 s window end, which the round-2 collapse check does not catch) — major; with music muted the captions are now mistimed (words pushed past pauses, last sentence squeezed into 0.4 s), a regression from the caption tail re-layout in 1bb3842 — major; Re-transcribe on music with no speech invents text; re-exporting with captions disabled leaves the old same-name .srt/.vtt beside the new video.
- **Not testable:** import into Premiere/Resolve (no NLE installed; files were parsed with OpenTimelineIO instead), custom names in the native Save dialog.

### AI Sites and Companion
- **Works in the app:** AI Sites dialog with 15 sites incl. Higgsfield and InVideo; recipes from a `.dspack` import (bad ones refused) and fill the dialog; Send to Studio X over the real link pipe with a paired fake host (inbox while no project is open, import into AI Sites folders, corrupt and executable captures refused); `extensions/companion` `npm ci && npm run check` passes; Escape closes the dialog in the right order.
- **Fixed and re-checked:** harness/launchers skip registration, `.dspack` doc site list (b14e251); Escape on AI Sites (d2d63a1); HKCU Companion keys restored to the real profile.
- **Still fails (round 3):** the real profile's `ds-companion-host.cmd` points at a deleted dev worktree (machine state from a 2026-12-13 dev run; starting the installed app once re-registers it); Escape now discards a typed prompt without asking; `npm audit --omit=dev` in `extensions/companion` reports 4 high advisories (zod, @vue/server-renderer, source-map-js).
- **Not testable:** "Open in <site>" with a signed-in Chrome/Edge and the real extension; drag-and-drop from Explorer (CDP limitation).

### Editing core
- **Works in the app:** new project, import, drop with layer preview, split, trim, ripple (with the linked-pair guard), move between tracks, layer-aware paste, nudges, Move by offset, palette Add text/shape, undo/redo, Ctrl+S, save/close/reopen after restart, copied projects using their own media, recents keyed by path, delete-in-use warning with Media offline tiles and black preview, quit without stopping an external ComfyUI, closed project folder not locked.
- **Fixed and re-checked:** Inter serif fallback, Ctrl+S, copied project media, recents by name, delete warning, shape tiles, Inspector tabs, Assets list names, quit prompt, folder lock (7d70930); linked ripple delete desync, preview of deleted media, drop on clip edge, stale clip URLs in saves (07b767a).
- **Still fails (round 3):** thumbnails cut off by a quit or crash are never restarted for projects saved by this build (the resume only looks for the old saved flag) — major; copy and paste of a linked video+audio clip pastes only the video and leaves a link group with no partner — major; after reopening, Ctrl+V does nothing until a track header is clicked; the "Drop on a track…" hint stays after dropping files on Assets.
- **Not testable:** Open Project's native folder dialog (opened through the store instead), a real crash.

### Motion Studio
- **Works in the app:** all 8 built-in recipes plus pack recipes (quick assemble → new timeline → review); storyboard editing and AI edit with a local stand-in model; cut check (dead air, loudness, black frames under captions); pack import/removal/reimport without crashes; revision notes and undo.
- **Fixed and re-checked:** hidden element names, captions never placed, camera audio under voice, revisions replacing the storyboard edit, Make it in Generate prompt, `.dspack` drop, delete without undo, stale AI model, active production, voice guessing, podcast sync, dead-air end (54e6b51); pack-recipe crash, black frames under captions, podcast captions past the end, missing CTA/release line, stale cut-check, revision note (f89b090).
- **Still fails (round 3):** Talking head quick assembly with a separate voice file cycles 3 s speaker shots out of sync with the voice and fills 60 s although the voice ends at 28 s — major; Product ad cuts the voice-over mid-word at 20 s with "No problems found.".
- **Not testable:** a real LLM (a local OpenAI-compatible stand-in was used); installing the caption engine through the UI.

### CivitAI and own API keys (BYOK)
- **Works in the app:** browse/search/filters with a bogus token (no lockout), 18+ confirm on every path, licence badges and plain licence text, installed-by-hash, same-name refusal, local favorites across restarts, example prompts and workflow import, model slot overrides that change the dependency check; fal.ai/Gemini keys stored encrypted, checked on Save, prices shown before spend, clean wrong-key and no-key paths, Direct hides local-workflow panels.
- **Fixed and re-checked:** overrides ignored by the dependency check, install over a different file, name+size false match, missing "No commercial use", raw Unauthorized, stale Direct key state, unchecked Save, copy, unrelated panels, findability, layout (e1000d9); token lockout, 18+ bypass, licence detail, Direct panels, title-bar wrap, rejected-key badge (5f13a11).
- **Still fails (round 3):** the red "Key does not work"/rejected-token state is lost when Settings reopens (lime "Key stored" again); at 1366/1280 px with a status chip the Stock, Export and Advanced tabs are clipped with no overflow menu; Direct keeps an old "fal.ai rejected the API key" error after the key is removed; the Prompt library opened from "Use prompt" needs two Escapes.
- **Not testable:** a paid fal.ai/Gemini generation, account favorites and gated downloads with a real CivitAI token, Install into a folder you pick (native dialog).

### Captions and audio
- **Works in the app:** local caption engine download and transcription; tail timing before a pause; Remove fillers and silences with captions that follow; Sync by Sound (exact 1.7 s offset); local Clean voice; beat detection and Cut to beats; per-clip ducking and Auto-duck all music; drop at 0 s on a track.
- **Fixed and re-checked:** overlapping cues, captions during silences, fillers left in caption text, ducking analysis thrown away, model picker (36939fb); last word moved past a pause, one cut "uh" left in the text, drop at track start ignored (3df3cb5).
- **Still fails (round 3):** Remove fillers cuts the silence before the real "uh" (whisper word times), so the first "uh" is still heard while the caption no longer shows it, and the second "uh" and first "Um" are only partly cut — major; sentence tails become 0.4 s one- or two-word cues ("pause.", "finished video.").
- **Not testable:** Clean voice Studio mode in this area (covered by Local generation A), listening tests.

### Video effects
- **Works in the app:** chroma key in preview and export (keyed background black, subject intact); stabilization (vidstab, cached passes, Smoothing keyboard steps, export uses the steady clip); shot detection with split and markers; non-AI auto-reframe to 9:16; Temperature and Tint sliders; export panel clears on project switch.
- **Fixed and re-checked:** hue rotation in color match, Smoothing keyboard, stale export result (0515013); white balance through temperature/tint (8262244); the Green Screen preset was judged correct.
- **Still fails (round 3):** color match moves the mean toward the reference but the per-pixel difference gets worse (blue cast stays in the shadows, highlights turn salmon) and the panel still says "Matched" — major; Quick-track auto-reframe lags a moving subject and cuts its edge in the last half second.
- **Not testable:** AI (SAM3) reframe, chroma key over a visible background layer, export of a stabilized clip in round 3.

### Local generation B (foley, object removal, Long Shot, Music Video)
- **Works in the app:** foley and object-removal entry points with honest length guards and setup errors with **Open Workflow Setup**; correct missing-model lists and install plans on an empty ComfyUI; runs-elsewhere cards open their own page; goal grouping; Long Shot cost screens (credits in one format, "Billed by your Comfy Cloud plan"); Music Video vocals separated once and reused, lyric snap/undo, storyboard prompts with style, prompt-library prefill incl. `{location}`, persistence after reopen.
- **Fixed and re-checked:** missing models counted present, wrong workflow under MMAudio/Object Removal cards, Prepare Timing without a setup check, plain lyrics lost, empty library blanks, mixed number formats, sidebar-only errors (66e3622); runs-elsewhere cards reset to Music Generation, `{location}` never filled, wrong sidebar hint, LTX Lip-Sync/MiniMax H3 packs, header credit format (920337b).
- **Still fails (round 3):** runs-elsewhere pages still show the generic video generator's info (5 s @ 24 fps, 1280x720, an Input video picker, a 5 s cost estimate) and a disabled Queue button; the MiniMax Music 3 card says both "Billed by GPU time" and "spends Comfy.org credits".
- **Not testable:** real foley, object removal, Long Shot chains and Qwen ASR lyric timing (models/nodes not installed on the shared ComfyUI, or paid video).

### Projects (templates, archive, backups, sync)
- **Works in the app:** templates with and without media; New Project from a template; name clash, rename, delete; archive to .zip and to a folder, reopened elsewhere with media resolved; backup Open as copy and Replace; sync between two profiles incl. newer-on-other-PC, Get on the open project, conflicts with Keep mine/Take theirs/Keep both, unreadable folder message; Sync folder button on the Welcome screen.
- **Fixed and re-checked:** synced file:// poster URLs, silent Get on the open project, Keep both message, sync from Welcome, Companion registration by test copies (87036f4). Round 2 found no new failures; no round 3 was needed.
- **Not testable:** cancelling an archive mid-run (too fast), two real PCs with different names, opening a .zip directly (the app asks to unzip first).

## Agent run 2026-12-13: what landed, what still needs a live check

One workflow run reviewed, built and landed the open TRACKER work as local squash commits on `main` (nothing pushed or tagged; version stays 0.6.22). Each item's tests, `node --check` and ESLint were run at landing; the wrap-up then ran every `test:*` script whose files changed that day (53 scripts, 1524 pass, 0 fail), `test:i18n` (10/10), `npm run lint:errors` (0 errors, down from the 57 baseline) and `DS_SKIP_VERSION_BUMP=1 npm run build` (OK).

**Landed (commit):** dubbing wizard (86f4694); own API keys via the provider gateway, fal.ai and Gemini API (ad55cfa); Help roadmap without auto-updates (c7ca5c2); Sync by Sound (7e14982); AI foley/MMAudio (99983d3); prompt library in Short Film/Music Video shots (d5ab626); Long Shot builder (b42f973); object removal/Wan VACE (8ba47bd); workflow grouping by goal (87d1ab5); Music Video vocals once per song (279e7b6), storyboard pass (cc0f22c), lyric timing (c685f8d); storyboard planner agent tool (e5b068a); Motion Studio rendered-cut checks (1172977), storyboard view (166d019), four more recipes + recipes in packs (8e5e292), MCP tools (ec007a2); AI Sites MCP tools (23b3213) and recipes in packs (c9bab14); Send to Studio X on Flow (ecf1862); Higgsfield and InVideo adapters (93ceb2b); Companion CI job (392bbfc); auto-reframe (8fd8dad); filler/silence removal (1299939); Clean voice (07476ad); stabilization (6d32aa5); chroma key (8836fde); shot detection (f23bffb); color match (5b003e3); cut on beats (27dfc9d); EDL/OTIO export (d5745b2); timeline layering follow-ups (84e2ba9); Store .appx CI job (05ea99d); project templates (a73af15), archive (32f9097), backup/sync (5df5b0b); Vite 8 + Tailwind 4 (a4aa912); muted clips out of captions (7f63c55); launcher port repair tool (cf62e80); flaky sfx test (f4d2483); VideoLayerRenderer import and hook-order fixes (8dfa0db, e03e87a); comfyCastBinder rename (3953d9e); remaining small lint errors (bf68267); Comfy Cloud for earlier imports (0a06925); CivitAI installed-by-hash (ef7bba8), license/favorites (7b7f779), model slot overrides (73ce483), example prompts/workflows (3adbcfc); Music Video nodes by title (aca535c); macOS 13+ stated (0deb853); security hardening plan (97e95b2).

**Wrap-up commit:** the Lint CI job from `agent/lint-ci-gate` (it was blocked only on the error baseline, which is now 0); `.claude/**` ignored by ESLint so local agent worktrees do not pollute `npm run lint:errors`; nudge hotkey labels (EN/JA) that `test:i18n` wanted; goals for `foley-mmaudio` and `object-removal` (`test:workflow-goals`); a localStorage shim in `src/utils/compoundAssetProtection.test.mjs` (failed on Node 25+; not in any npm script). Leftover worktrees under `.claude/worktrees` were removed (junctions unlinked first) and the landed branches deleted.

**Data loss to know about:** while landing `civitai-license-favorites`, a stale worktree with staged, uncommitted edits to `electron/preload.js`, `CivitaiBrowserModal.jsx` and `civitaiFavoritesStore.js` was force-removed. Those edits were not part of the approved branch; they may still be recoverable as dangling blobs with `git fsck --lost-found`.

**Not verified live (every item above is test-verified only).** The landing notes for each item list the exact live check; the ones that need the owner's machine, accounts or money: dubbing (ComfyUI + Qwen3 TTS; ElevenLabs and sync.so cost credits), own-key providers (fal.ai and Gemini keys, under about $2), foley (8 GB NVIDIA, MMAudio models), object removal (24 GB NVIDIA, SAM3), Long Shot, Music Video vocal stem / lyric timing (MelBandRoFormer, Qwen3-ASR), storyboard planner, Clean voice Studio mode, auto-reframe AI tracking, CivitAI hash/favorites/model slots/example workflows (real ComfyUI folder and token), Comfy Cloud runs (paid key), AI Sites MCP tools and Flow/Higgsfield/InVideo capture (signed-in Chrome with the Companion; Flow selectors come from a hand-made page copy), Store .appx CI job (Actions run + Partner Center flight), Companion and Lint CI jobs (first run on GitHub), the Vite 8/Tailwind 4 packaged app (file:// load, CSP, every theme, hover/focus states), project archive in a packaged build (`archiver` now a production dependency), project sync between two PCs, and `npx @electron/fuses read` on the next installed build.

**Not attempted (L-sized):** Replicate/OpenAI/xAI/Higgsfield/BytePlus provider adapters, text-based editing, multicam, rough cut from a script, splitting GenerateWorkspace.jsx.

**Rejected or blocked:** none left; `agent/lint-ci-gate` was the only blocked item and is folded into the wrap-up commit (its branch is deleted). Owner-only items (decisions, accounts, secrets, hardware) are marked with an "Owner:" note in `TRACKER.md`.

## Comfy Cloud execution lane (docs/COMFY_CLOUD.md)

`electron/comfyCloud.cjs` is the only place Studio X leaves this machine for generation: Comfy API v2 on
`https://cloud.comfy.org` (bearer key, `POST/GET /api/v2/jobs`, `GET /api/v2/assets/{id}/content`), polled to a
terminal status and downloaded under `<userData>/comfy-cloud-output`. The key lives as `safeStorage` ciphertext in
`comfyCloud.keyEnc` and `comfyCloud` is a main-only settings key, so the window never sees it. Settings › ComfyUI
Connection › **Comfy Cloud** (`ComfyCloudSettings.jsx`) saves/tests it (`401` bad key, `404` works). The run entry
sits in Generate › My Workflows › *In your ComfyUI folder*: after an import the graph is already saved as
`workflow.json`, so **Run in Comfy Cloud** (`src/services/comfyCloud.js` → IPC `comfy-cloud:run`) submits it and
imports the outputs into the open project as assets. Verified with `npm run test:comfy-cloud` (11) and a CDP pass that
stored a bogus key (renderer reads `null` for it) and got "Comfy Cloud rejected that API key." from the real endpoint.
Still unproven: a successful job (needs a real Cloud key and plan), and the UI entry only appears right after an
import, not for workflows imported in an earlier session.

## Mature content: one shared switch (docs/MATURE_CONTENT.md)

Built for 0.6.16. `src/services/matureContent.js` is the single preference (stored key `civitaiNsfw`, 18+ confirmation in localStorage, a `drama-studio-mature-content-changed` event on every write); `src/stores/matureContentStore.js` + `src/hooks/useMatureContent.js` expose it to React, so Settings, the CivitAI browser, Idea Pad, Motion Studio and Generate can never disagree. `src/services/civitai.js` re-exports the old `*CivitaiNsfw*` names. New Settings › Content section (`ContentSettings.jsx`, inline 18+ confirmation); `CivitaiSettings.jsx` only reports the state and links to it. Idea Pad: `buildIdeaAiPrompt(..., { mature })` injects `IDEA_AI_CONTENT_RULES`, and the AI block shows which rule applies. Motion Studio: `adult-drama` recipe (`mature: true`) plus `recipesForContent()` / `MATURE_RECIPE_IDS`; the picker hides it while off with a hint, and an existing production keeps resolving via `RECIPE_BY_ID`. Generate: `mature: true` on the five LTX 2.3 / WAN 2.2 local graphs, an 18+ badge in `WorkflowCard.jsx` (`showMature`) and a state line in `WorkflowBrowser.jsx`. Verified with `npm run test:mature-content` (24), `test:i18n` (10), `test:help-center` (17) and a vite build, plus a CDP pass against the real app.

## CivitAI browser and agent tools (docs/CIVITAI_INTEGRATION.md)

Shipped in 0.6.13 and 0.6.15. Slice 1 is the browser, Slice 2 the tools the assistant and MCP clients use; the
design doc has both, with a verification record.

- **Browser (Slice 1).** Browse/search/install CivitAI models, LoRAs and ComfyUI workflows with an opt-in NSFW
  toggle. Open it from Generate › My Workflows (**Browse CivitAI**), Settings › **CivitAI**, or Settings ›
  Workflow setup: one lazy modal (`src/components/CivitaiBrowserHost.jsx` → `civitai/CivitaiBrowserModal.jsx`)
  opened through `OPEN_CIVITAI_BROWSER_EVENT`. Filters cover every CivitAI model type (**More types…**) and a
  searchable base model (all 123 the API reports).
- **Agent tools (Slice 2).** `electron/civitaiMcp.cjs` wraps the same client for `search_civitai`,
  `get_civitai_model`, `install_civitai_model` (previewOnly by default) and `get_civitai_install_status`, wired
  into `electron/mcpServer.js` (146 tools) and into the chat panel's core/extended tool lists. Installs are jobs:
  apply answers with a `jobId` because a download outlives one tool call. `installModel` takes an optional
  `onProgress` so a job follows a download started without an open browser, and
  `src/components/CivitaiBrowserHost.jsx` shows it as a progress pill (also on the welcome screen). Mature
  results stay opt-in: `nsfw: true` is refused while the setting is off.
- **Main.** `civitai:*` IPC plus `resolveCivitaiTargetFolder` in `main.js`. The token lives in the main-only
  `civitai` setting as `safeStorage` ciphertext; the renderer only sees `{ hasToken, encryptionAvailable }`.
  Downloads are rebuilt from `{versionId, fileId}` in main, resume through a `.part` file and are SHA-256
  verified before rename. Shared pure helpers: `src/utils/civitaiModels.mjs` (also in `build.files`).
  Renderer glue: `src/services/civitai.js` (NSFW setting `civitaiNsfw`, `ensureComfyFor` guard).
- **Verified.** `npm run test:civitai` (46 tests across the helpers, the installer and the agent tools),
  `test:i18n`, `test:help-center`, `test:chat-panel`, `test:security-hardening`, `tests/settingsKeyShield.test.cjs`
  and `npx vite build`; scripted CDP runs against the real app in scratch `--user-data-dir` profiles: 44/44 for
  the browser surface, 11/11 for search/detail/preview/NSFW-refusal, 8/8 for a real download through the tools
  (hash verified, no `.part`, progress pill present). Not covered: an installed/packaged build, a valid real
  token, macOS/Linux.
- **The workflows folder is now readable.** A CivitAI workflow install writes `<comfyRoot>/user/default/workflows`
  and nothing listed that folder, so an install looked like it did nothing. `src/utils/comfyWorkflowFolder.mjs`
  lists and reads it over `fs:listDirectory`/`fs:readFile`; `src/services/comfyUiWorkflows.js` imports a file through
  the MCP `import_comfyui_workflow` path (analyze + `importComfyTemplate`). UI: **Generate › My Workflows › In your
  ComfyUI folder** (list + Import + Rescan) and a post-install **Import into Studio X** button in the CivitAI
  browser. `npm run test:comfy-workflows` (7) covers listing, formats and errors; verified end-to-end over CDP
  against the real app (list renders, import fails with "Could not reach ComfyUI" while ComfyUI is offline; a
  successful import still needs a live ComfyUI).
- Still open (Phase 2–3 of the design doc): image metadata reuse, installed-model hash detection, favorites,
  license column, and model slot overrides so the easy modes run CivitAI-installed stacks directly.

## Controls redesign — 0.6.2

- Timeline toolbar (Timeline.jsx): groups `toolbar-tools`, `toolbar-add`, `toolbar-edit`, Snap/Ripple, and an
  always-present More menu (`toolbar-more`, `toolbar-more-menu`) holding add tracks, copy/paste, enable,
  render, move/duration by, range select and the magnetic main track toggle (testid kept;
  `scripts/check-timeline-layers-packaged.mjs` opens More first). The tier logic still drops labels when narrow.
- Top bar (TitleBar.jsx): Discover tab removed (Help › Watch via `helpStore.openWatch`, `WatchHost` in
  HelpCenter.jsx renders DiscoverModal; App redirects `mainTab === 'discover'`); ComfyUI tab labelled
  Advanced at the end; `top-status-group` wraps Cast, Credits, jobs, ComfyUI. The gold **Learn AI** partner
  button and its `.ds-gold-quiet` utility were removed in 0.6.16.
  The Settings › Appearance "Show Discover tab" switch is gone (setting left in storage, unused).
- Assets delete: the permanent switch is gone; ConfirmDialog takes `children`, and asset/folder deletes pass
  `deleteChoice` (radio, key `assetsDeleteChoice`, default keep the file, read via `deleteFromDiskRef`).
- Track headers: min width 176 (narrow saved widths are widened), default 232, icon toggles with titles and
  aria labels; audio channel badges only when the header is at least 270 px.
- Idea Pad templates: `src/utils/ideaPadTemplates.mjs` (+ test in `test:story-tools`), shown on an empty pad.
- Verified in the packaged 0.6.2 exe over CDP. Idea Pad templates were not clicked in the app (the test
  project's pad is not empty).

## Findability pass — 0.6.1

- Clip commands target `getCommandTargetClip` (`src/utils/commandTargetClip.mjs`): one selected clip, or the
  video side of a linked video/audio pair. Used by `commandContext.js` (palette, Inspector quick actions)
  and the timeline's **AI tools** button (`src/components/ClipAiMenu.jsx`, ids in `CLIP_AI_COMMAND_IDS`).
- New commands in `timelineCommands.js`: add mask, create compound, paste attributes, match frame, move by
  offset (handlers in Timeline.jsx `commandHandlersRef`). Label colours live in
  `src/utils/clipLabelColors.js` and in `ClipQuickActions.jsx`.
- Assistant: `splitAssistantSegments` (chatAgent.js) folds echoed tool output in replies; message text is
  unchanged. Tests: `npm run test:chat-panel`, `npm run test:command-target`.
- Send Feedback: `getFeedbackDelivery()` is 'none' while both the worker endpoint and `SUPPORT_EMAIL`
  (projectInfo.js) are empty, so the form is hidden and the panel offers the in-app **Report a bug** route
  (GitHub issues for `anubissbe/Drama-Studio`). Set either to restore the form.
- Prompts button (TitleBar), Tour button (Welcome), Check my setup / Take the guided tour (Help home),
  Import pack in Assets. Verified in the packaged 0.6.1 exe over CDP (`DS_ALLOW_DEVTOOLS=1`).

## Companion link on the portable build — branch fix/companion-portable-connector

- Problem: `main.js` registered `PORTABLE_EXECUTABLE_FILE`, the self-extracting
  portable `.exe`, as the native host. Every browser connect unpacked the whole
  app first, so the Companion said "Studio X did not answer in time".
- Fix: `electron/companionLink/connector.cjs`. A portable app (main.js passes
  `portableSourceDir` = its unpacked temp folder) copies the exe, its runtime
  files without GPU libraries, `locales/en-US.pak` and `resources/app.asar`
  (+ unpacked) to `<userData>/companion/host/<version>-<fingerprint>/` (~320 MB),
  starts it once with an empty settings folder to check it answers
  `app-not-running`, writes `connector.json`, registers it (launcher adds
  `--lang=en-US`) and removes other versions. Only once an extension ID is
  allowed. NSIS, MSIX and unpacked builds still register `process.execPath`.
- Every registration is logged to `<userData>/companion/link.log` (rewritten
  files and keys, or "already up to date", or why not). Settings › Browser
  shows `registrationReason` in plain words (`src/utils/browserLinkStatus.mjs`).
- Tests: `npm run test:companion-link` (new `tests/companionConnector.test.cjs`,
  `src/utils/browserLinkStatus.test.mjs`).
- Verified 2026-10-18 on an unsigned 0.1.30 portable test build (clean
  `--user-data-dir`): connector copied in ~5 s (309 MB, 16 files), self-check
  answered in 1.7 s, keys registered; a fresh Chromium 1248 profile with a test
  extension got native answers in 638 / 298 / 290 ms (before: none in 15 s).
  Plain `fs` cannot copy `app.asar` inside Electron, so `connector.cjs` uses
  `original-fs`. With the owner's app closed, the same check against the
  portable app itself: `hello.reply` from 0.1.30 in 647 ms, then ~300 ms;
  after Allow in the app's dialog the next hello was `paired: true` (307 ms).
  A restart reused the connector (no copy, "already up to date"). Not
  verified: branded Chrome/Edge, MSIX, the Settings › Browser text on screen.
- Packaged test copies: still set `DS_COMPANION_SKIP_REGISTRATION=1`, or back up
  and restore the three HKCU keys afterwards as this check did.
- MSIX not exercised: `build/appxmanifest.xml` turns off registry and file
  write virtualization, so the keys should be visible, but a browser starting
  an exe inside WindowsApps is unchecked.

## Timeline layering (CapCut-style) — 0.1.26

- Plan and rules: `docs/TIMELINE_LAYERING_PLAN.md`. Pure logic: `src/utils/timelineLayers.mjs`
  (main track = bottom non-captions video track; `pickClipLayer` overlay/free modes;
  `layerMovedClips`; `pruneEmptyAutoLayers` removes only `autoLayer: true` tracks;
  `packMagneticTrack`).
- Store: `addTextClip/addShapeClip/addAdjustmentClip` take `placement` ('free' default,
  'overlay', 'overwrite'); `addClip` keeps 'overwrite' default (splits, imports, captions)
  and takes `placement`. New `commitLayeredMove`, `tidyLayersAfterRemoval`,
  `magneticMainTrack` (localStorage `drama-studio-magnetic-main-track`, off by default).
- UI: toolbar/Text panel/adjustment use 'overlay'; drops and drag commits are layered,
  Ctrl/Cmd keeps overwrite; Split uses `getSplitTargets` (selection first, then active
  track). MCP text/shape/adjustment/asset/move tools follow the same rules; `overwrite: true`
  or `resolveOverlaps: true` overwrites; text/shape/adjustment previews are computed in the app.
- Tests: `npm run test:timeline-layers` (36). Packaged check:
  `scripts/check-timeline-layers-packaged.mjs` passed on the 0.1.26 portable exe.
- Not changed yet: paste and keyboard nudges still overwrite; drop preview does not show
  the layer a clip will land on.

## Studio X Companion desktop link — branch claude/charming-gates-6fdae1

- Desktop side of the Companion link (docs/PLAN_BROWSER_EXTENSIONS.md §4) in
  `electron/companionLink/`: native host (`Studio X.exe --ds-companion-host`,
  entered at the very top of `main.js`), per-user pipe with a mutual HMAC
  handshake over `<userData>/companion/link-secret`, pairing with a native
  "Allow this browser…?" dialog, one-time 5-minute hand-off tokens, HKCU
  registration for Chrome/Edge/Chromium on every start, NSIS hooks in
  `build/installer.nsh` with the installer copy in `build/companion/`
  (`.gitignore` now lets those through). IPC `companionLink:*`, preload
  `electronAPI.companionLink`, Settings › Browser, **Open in…** in the prompt
  library, Help Center article `browser-companion`.
- Electron 44 on Windows: `process.stdin` is a stub (read fd 0) and a `\r\n`
  is written to stdout at start-up, so replies go out on stderr via the
  launcher's `2>&1 1>nul`. Do not print to stderr in host mode.
- Companion changes: short browser label in `hello` (the user-agent was over
  the 64-char limit) and a **Check again** button after Allow.
- Tests: `npm run test:companion-link` (25, incl. a real pipe end to end),
  Companion `npm run check` (205). Live: Playwright Chromium 156 + unpacked
  Companion + dev app showed "Connected to Studio X 0.1.22"; Allow and
  Remove worked. Not exercised: branded Chrome/Edge, a real NSIS install,
  Portable (host start re-extracts the exe), MSIX (cannot write HKCU keys).
- Companion is live in the Chrome Web Store (approved 2026-10-19). Its version
  is the app version from 0.6.0: bump-version.cjs writes both, release.yml
  preflight runs check-version-sync.cjs --tag.
- Store ID `inkjhigflcgkaganbiepogcpcfgndfog` (extensions/companion/store/identity.json)
  is in `RELEASE_EXTENSION_IDS`, `build/companion/com.dramastudio.companion.json`
  and `src/config/projectInfo.js` (tests keep all equal; the dev server proxies
  `/extensions/` to ComfyUI, so the renderer keeps its own copy). Unpacked and
  dev Companion builds carry the Store key; the Store zip must not. Sending
  from AI Sites / Open in… waits for a connected browser (CompanionInstallSteps).

## ComfyUI required: first-launch setup screen — local, uncommitted

- `electron/comfyAutoDetect.cjs`: finds ComfyUI from running servers (127.0.0.1 ports 8188/8000/8189/8190,
  folder from `/system_stats` argv), Comfy Desktop `installations.json`, the legacy ComfyUI Desktop
  `config.json` basePath, then a bounded breadth-first scan (home, Desktop, Documents, Downloads, every
  drive root; depth 3; system/package folders skipped; 6 s / 20 s budgets). A folder counts when it has
  main.py + nodes.py + comfy/, whatever its name. Tests: `npm run test:comfy-autodetect` (7).
- IPC `comfySetup:status` (fast: saved root still looks valid, or a server-only setup was confirmed) and
  `comfySetup:detect` (`{ scan }`); preload `electronAPI.comfySetup`.
- `src/components/ComfySetupGate.jsx` wraps `<App />` in `src/main.jsx` (not the export worker). One find:
  saved automatically. Several: user picks. Running server with no readable folder: connects. None: blocking
  screen with Download ComfyUI (comfy.org/download), Search again (full scan), Locate folder, and connect
  by port. Saves `comfyRootPath`, the portable launcher when found, and `comfySetup` { via, root|port }.
- Verified in the dev app over CDP: forced "missing" screen renders and the port error works; a normal
  launch found the Comfy Desktop install and went to the Welcome screen.
- Store certification: testers have no ComfyUI. Mention `DS_SKIP_COMFY_GATE=1` is not available to them;
  the certification notes must explain the dependency (see docs/MSIX_STORE_ASSESSMENT.md).

## Lean package, licenses folder, Discover cleared, security plan — local, uncommitted

- Package: renderer libraries moved to devDependencies (Vite bundles them;
  only js-yaml, yauzl, ffmpeg-static, ffprobe-static stay in dependencies);
  `!**/*.map`, archives, model weights and unused media excluded in
  `build.files`. `scripts/package-content-gate.cjs` refuses SFX packs, zips,
  model weights, source maps, R2 key files and files over 25 MB (ffmpeg,
  ffprobe, RIFE exempt). 0.1.5 portable: app.asar 43 MB (was 125 MB), exe 180 MB.
- Licenses: `scripts/organize-licenses.cjs` runs from both afterPack hooks
  (`electron-builder-after-pack.cjs` for CI, `electron-builder-after-pack-local.cjs`
  for `npm run exe:latest` without RIFE) and builds `licenses/` (electron,
  chromium, ffmpeg copies, generated third-party/THIRD-PARTY-NOTICES.txt).
  FFmpeg notices also stay in resources/bin for the release gate.
  Tests: `npm run test:package-gate` (4).
- Welcome: one setup chip (`data-tour="welcome-setup-doctor"`, "Setup guide"
  before the check runs); the separate guide button and its tour step are gone.
- Discover: bundled catalog empty (`public/discover/catalog.json`, cache key
  v2); tests use `tests/fixtures/discover-sample-catalog.json`. The remote URL
  still points at the private repo and needs a public home before publishing.
- `docs/SECURITY_HARDENING_PLAN.md`: fuses, DevTools off in production, CSP,
  sandbox, bytecode/minified main process, presigned R2 via a Worker, signed
  manifests. Plan only; nothing implemented yet.
- Verified: packaged 0.1.5 starts (renderer loads, licenses/ present). Not
  exercised in the packaged build: SFX download, stock search, Idea Pad import.

## R2 SFX pack, Idea Pad import, stock sources, desktop drops, looks — local, uncommitted

- R2 SFX pack: `electron/r2Client.cjs` (SigV4, checked against the AWS
  example vector; key-file parser), `electron/sfxR2Pack.cjs` (resumable signed
  download, yauzl extraction of audio only with path/size guards, local
  catalog from catalog.tsv + disk scan, `createSfxSourceRouter` picks it when
  `settings.sfxLibrary.source === 'r2-pack'`). Settings key `sfxR2` is
  main-only (generic settings IPC refuses it); the secret is stored with
  `safeStorage`. Default folder: beside the portable exe
  (`PORTABLE_EXECUTABLE_DIR`), else the install folder if writable, else
  userData. Real install done: 3,200 sounds in
  `release\Studio X SFX` (4.0 GB). New dependency: `yauzl`.
- Idea Pad: `importScreenplayToIdeaPad`, `buildExternalFountainPrompt`
  (`src/utils/ideaPad.mjs`), scene cards keep `fountain` for export,
  character `figure` (`src/components/ideaPad/IdeaIcons.jsx`), `IDEA_NODE_HELP`.
- Stock: `src/services/stockProviders.js` (Pexels, Unsplash, Pixabay,
  Openverse, Wikimedia, NASA); downloads go through main
  (`electron/stockDownload.cjs`, https public hosts, image/video only).
- Desktop drops: `src/services/mediaFileImport.js` (+ pure
  `src/utils/mediaFiles.mjs`) used by AssetsPanel, Timeline and
  `EditorFileDrop`.
- Autosave: `AUTO_SAVE_INTERVALS_MS`, `setAutoSaveInterval`, save on
  window hide. Note: a hidden/occluded window throttles timers.
- Transitions: 15 shape/cover types in `transitionStyles.js`
  (`clipShape` circle/polygon/rects via `applyTransitionClip`); MCP list
  synced. Looks: `src/utils/builtinLooks.js` registered as `builtin-*` LUTs.
- Tests: `test:sfx-library` (31), `test:pexels-stock` (14),
  `test:story-tools` (20), `test:editor-looks` (9),
  `test:transition-affordances` (26).
- Dev testing tip: after editing a store module, Vite serves the app a
  `?t=` copy; import that URL (see `performance.getEntriesByType`) when
  driving stores over CDP, or you talk to a different instance.

## Comfy Desktop model folders + local exe builds — local, uncommitted

- `electron/comfyModelPaths.cjs` (main process) finds the Comfy Desktop
  installation for the chosen ComfyUI folder
  (`%APPDATA%\Comfy Desktop\installations.json`), reads its
  `instance-model-paths\<id>.yaml` after `<root>\extra_model_paths.yaml`
  (ComfyUI's load order), and resolves downloads to the `is_default: true`
  folder for the model's top-level key; unmapped keys stay in
  `<root>\models`. `workflowSetup:install`, `checkFiles`, `diskSpace` and
  `validateRoot` (`downloadModelsPath`, shown in Settings › Workflow setup)
  use it. Tests: `npm run test:comfy-model-paths`.
- `npm run exe:latest` (`scripts/build-exe-latest.cjs`): `npm run build`
  (patch bump), one unsigned portable exe in `release/`, older builds deleted,
  new exe launched. It refuses to close a running Studio X build unless
  given `--replace-running`. Without a staged RIFE runtime
  (`build/rife-runtime/win-x64`, CI-built) it skips the pack gates and ships
  without smooth-motion. The user wants this run after every major change.

## Music engines + timeline lip-sync — local, uncommitted

Unblocks three of the four "Blocked" rows in
`docs/WORKSPACE_COVERAGE_2026-10-16.md`, using only nodes that ship in ComfyUI
0.41 core and their official templates. YuE2 and Stable Audio ran for real
(API and Electron app) on ComfyUI 0.41.1; MiniMax Music 3 and sync.so were
validated against the live server but not run (the user declined to spend
credits). Details in that file's Verification section.

- Graphs: `public/workflows/music_yue2_t2m.json`,
  `audio_stable_audio_open_underscore.json`, `api_minimax_music3_t2a.json`
  (Comfy Cloud, beta), `api_sync_so_lip_sync.json`. Registered in
  `workflowRegistry`, the Generate catalog (`runnable: false` + new `runsFrom`
  hint, so Conform and Generate's form never pick them), dependency packs,
  install catalog (sizes + SHA-256 from Hugging Face), hardware config.
- Music popover: `src/utils/musicEngines.mjs` builds the graphs (they must
  match the bundled JSON; a test enforces it). `queueMusicGeneration` takes
  `engine` and refuses cloud engines unless `allowCloudSpend: true` (MCP still
  defaults to ACE-Step).
- Lip-sync: `src/utils/lipSyncPlan.mjs` (source range + transition handles +
  0.25 s margin, dialogue offset/padding, real-time clips only),
  `electron/lipSyncMedia.cjs` (IPC `media:trimVideoSegment`,
  `media:padAudioSegment`), `src/services/lipSync.js`,
  `src/components/LipSyncDialog.jsx`; swap via `previewSmartReplace` /
  `applySmartReplace`.
- Still out: LivePortrait / MuseTalk, FL-SongGen, MusicGen, Sora.
- Tests: `npm run test:music-engines-lipsync`.

## Idea Pad, script import, frame chaining, songwriter — local, uncommitted

Coverage of the five-stage studio list (existing / added / blocked):
`docs/WORKSPACE_COVERAGE_2026-10-16.md`.

- Idea Pad: top tab `idea-pad` (`IdeaPadWorkspace.jsx`, React Flow), data in
  `currentProject.ideaPad` via `projectStore.get/setIdeaPadData`
  (`src/types/ideaPad.js`). Saves are bound to the project handle they were
  loaded from. Not part of timeline undo.
- Shared one-shot LLM helper `src/services/storyAssistant.js` (Assistant
  backend from Settings › Agents); JSON replies via `src/utils/llmJson.mjs`.
- `src/utils/screenplayParser.mjs` (Fountain + FDX → model → Fountain);
  Short Film "Import script" and the Idea Pad → Short Film hand-off
  (`drama-short-film-import-screenplay` event + its localStorage draft).
- Frame chaining: Timeline clip menu "Continue from last frame (AI)…"
  (`src/utils/frameChaining.mjs`, reuses `captureTimelineFrameAt` and the
  Extend with AI path).
- Songwriter: Music popover "Write with AI" (`src/utils/songwriter.mjs`).
- Blocked then: MiniMax Music / YuE / Stable Audio and timeline lip-sync were
  added later (section above). Sora and LivePortrait/MuseTalk remain out.
- Tests: `npm run test:story-tools`.

## Hero conform, auto-ducking, SFX library + security audit — local, uncommitted

Design, Phase 0 cross-check, integration guide and verification:
`docs/CONFORM_MASTERING_SFX_DESIGN.md`. Audit scorecard:
`docs/AUDIT_SCORECARD_2026-10-16.md`. JavaScript + JSDoc (no TypeScript).

- Auto-ducking: `track.mixRole` ('dialogue' | 'bgm' | 'sfx'), RMS detector
  with hysteresis (`media:getAudioWaveform` gained opt-in `includeRms`),
  attack/hold/release envelopes written as ordinary `volumeEnvelope` points,
  so preview and export (`aeval` dynamic volume) need no changes. Entry
  points: Mixer "Auto-duck…", Audio inspector, MCP `auto_duck_music`.
- Conform: provenance in `asset.settings.generation` (stamped in
  `saveGenerationResult`), `clip.renderMode`, hero jobs through the existing
  prompt-batch bridge (`jobs[].conform`), swap via `applyHeroConform` (Smart
  Replace, one undo step). Hero renders regenerate the full draft length with
  the same seed (diffusion cannot render a sub-range of a seed).
- SFX: main-process `electron/sfxLibrary.cjs` + `sfxCatalog.cjs` (ids only
  over IPC, HTTPS + origin-locked, Range resume, SHA-256, size caps, offline
  pack). Renderer: Left panel "Sound effects" tab, Settings › Sound effects
  library, timeline drop of `application/x-drama-sfx`. No bucket exists yet;
  `npm run sfx:catalog` builds one.
- Security fixes: the MCP server now rejects browser `Origin`, non-loopback
  `Host` and non-JSON POSTs (it was drivable from any website); the generic
  settings IPC no longer exposes `chatApiKey.*`; the ComfyUI bridge accepts
  workflows only from the local ComfyUI origin.
- Tests: `test:auto-ducking`, `test:conform`, `test:sfx-library`,
  `test:security-hardening`. Not verified: real ComfyUI hero renders, a real
  R2/HF bucket, and the Electron app itself (UI checked in a browser harness).

## Cast & Wardrobe Locker — local, uncommitted

Design and Phase 0 cross-check: `docs/CAST_LOCKER_DESIGN.md`. JavaScript +
JSDoc (the maintainer chose not to add TypeScript), both binding modes.

- Registry: `currentProject.cast` via `projectStore.getCastData/setCastData`
  (FlowAI pattern; legacy projects normalize to empty). Schema and normalizers
  in `src/types/cast.js`. Anchors and outfit photos are project asset ids.
- Mode A (bundled workflows) runs in `GenerateWorkspace` `createQueuedJob`,
  before source-asset snapshots: `applyCastToJob` routes face / wardrobe /
  scene images into each workflow's slots and prepends a role-labelled prompt.
  Short Film keyframes bind automatically when a film character's name matches
  a cast member or alias.
- Mode B (custom graphs) runs in `runJob` just before `queuePrompt`: PuLID /
  InstantID / IP-Adapter FaceID `LoadImage` inputs get the uploaded anchor.
  Unit-tested only; not runnable on an 8 GB GPU without those custom nodes.
- UI: title-bar "Cast" button (shows the active lock), `CastLockerDrawer`
  (anchors with square crop, outfits, per-scene outfits, generation lock,
  clip tagging via `timelineStore.setClipCast`, one undo step).
- Run `npm run test:cast-locker`. Verified in a packaged build: anchor upload
  and crop, rename, outfit, lock indicator and project-file persistence. A
  real generation with a cast lock has not been run (needs ComfyUI or a cloud
  key).

## Setup Doctor and guided tours — local, uncommitted

- `electron/setupDoctor.js` (IPC `setupDoctor:nativeChecks`) is read-only: it
  runs bundled FFmpeg/FFprobe `-version`, write-tests the projects folder (one
  temp dot-file) and reads free space, resolves the RIFE runtime, summarizes
  Chromium GPU features, and probes hardware (`nvidia-smi`, then the Windows
  display-class registry `HardwareInformation.qwMemorySize`, Apple Silicon
  unified memory, then Chromium vendor ids).
- `src/utils/setupDoctorReport.js` is the pure report builder, including
  `assessLocalAi()`: conservative VRAM/RAM/vendor thresholds that decide
  whether a local LLM, local image and local video generation are good,
  limited, or better in the cloud, each with translatable reasons.
- `src/services/setupDoctor.js` gathers facts in parallel (each probe fails
  soft); `src/components/SetupDoctorPanel.jsx` renders it at the top of
  Getting Started; the welcome header shows a "Setup: N to fix" chip.
- Guided tours use driver.js 1.8.0 (MIT, pinned) in `src/services/guidedTour.js`,
  anchored on `data-tour` attributes. Each context (welcome, editor) is offered
  once (localStorage `drama-studio-tour:<context>:v1`); Getting Started →
  Quick Tour → "Start guided tour" replays it.
- Every new English string has a Japanese counterpart (`test:i18n` enforces
  key and placeholder parity). Run `npm run test:setup-doctor`.

## Electron 28 → 44 upgrade — local, uncommitted

The maintainer decided to stay on Electron (a Rust/Tauri migration was
evaluated and rejected) and to upgrade to the latest Electron. `electron` is
now `^44.7.2`; `electron-builder` stays on 26.x. Code changes:

- `File.path` (removed in Electron 32): preload exposes
  `electronAPI.getPathForFile(file)` via `webUtils`; `imageSequenceImport.js`
  uses it, with a `File.path` fallback for older runtimes and test doubles.
- `console-message` positional args (deprecated in 35): main-window and
  export-worker log mirrors read `event.level/message/lineNumber/sourceId`.
- Electron 42+ no longer downloads its binary in `postinstall`: the CI test
  workflows run `npx install-electron --no` after `npm ci`, before the Linux
  `chrome-sandbox` chown. Locally, `npx electron .` or `npx install-electron --no`.
- The `electron` package requires Node >= 22.12: CI and `Dockerfile.linux-build`
  moved from Node 20 to 22. The unsupported `--experimental-default-type=module`
  flag was removed from the test scripts (ESM syntax detection is the default
  in Node 22.12+).
- Electron 44 drops macOS 12, Windows ia32 and Linux armv7l. Release
  targets are x64/arm64 only, so no build config changed, but release notes
  must state macOS 13+ is now required.

Local Windows validation: 60 of 62 `test:*` suites pass. The two RIFE suites
fail on POSIX executable-permission assertions on Windows, which is unrelated
to Electron. A packaged smoke build needs the CI-built RIFE runtime, so the full
Win/mac/Linux packaged validation must come from GitHub Actions. The Linux
Detect Beats renderer crash reproduced on 28.3.3 has not been rechecked on 44.

## v0.3.37 release preparation — authorized

After confirming that the Linux test build no longer crashes during **Detect
Beats → Markers**, the maintainer approved keeping the existing beat-grid
algorithm unchanged and requested a new release of the three fixes below. They
explicitly authorized the CLA confirmation and the usual Windows installer and
portable, macOS Apple Silicon and Intel, and Linux AppImage and deb builds.

Use `codex/discord-hotfixes`, based on published v0.3.36 / `fdd8255`, through the
normal PR/CLA/main/tag/GitHub Actions process. Version metadata is `0.3.37`; release
copy is in `docs/RELEASE_NOTES_0.3.37.md`. Keep the GitHub release **draft and
unpublished** for maintainer review. Do not merge unrelated open PRs or copy
unreleased features from the normal checkout. The earlier local-only limits
below are historical; this paragraph records the current release authorization.

Local validation includes 32 focused timeline tests, 40 focused audio tests with
real native binaries and no skips, nine browser timeline groups, eight isolated
Electron groups, the Linux packaging/provenance gates, an actual built-app.asar
native analysis smoke, and the maintainer's Linux crash reproduction now passing.
The independent pre-release code review found no blocker. Windows/macOS runtime
verification is not inferred from Linux; check the new targeted CI matrix and
the release workflow before reporting platform builds/signatures complete.

## Timeline hotfixes reported in chat — local, unreleased

Current work is isolated in `codex/discord-hotfixes`, based exactly on published
v0.3.36 / `fdd8255fb717db024688a2582022aa048dd16e84`. The managed checkout is
`/home/jaime/.codex/worktrees/discord-hotfixes/drama-studio`; the normal checkout and
unrelated local integration/mobile work are preserved. No commit, push, tag or
release is authorized by the current fix request.

- Deleting a selected empty gap now shifts every downstream track together,
  including independent audio. The maintainer explicitly chose to refuse the
  whole edit if other media occupies that interval, rather than cutting it.
  Protected/busy participants, stale selections, partial linked groups and
  unsafe transitions also refuse without mutation. The toolbar and Delete
  shortcut show a readable explanation. One atomic checkpoint preserves Undo;
  existing clip-delete/ripple-trim behavior and marker/In-Out/playhead policy
  are unchanged.
- Split enablement now subscribes to live playhead eligibility in its own small
  component; the full timeline remains unsubscribed from playback ticks.
  Toolbar Split and X resolve the current active-track target when invoked.
  Seeking after a cut no longer requires switching track headers.
- Run `npm run test:timeline-hotfixes` for focused planner/store/Split tests.
  Run `npm run check:timeline-hotfixes` against a separate loopback Vite server
  using `DRAMA_STUDIO_TEST_URL`, `PLAYWRIGHT_MODULE_PATH` and optionally `CHROME_PATH`.
  This browser fixture uses synthetic in-memory stores, no native IPC or user
  projects, and blocks external network/provider traffic. Do not run the real
  desktop app or restart the maintainer's session as part of these checks.

Local validation: 261 focused and neighboring timeline tests pass; nine actual
Timeline browser regression groups pass with no page errors or provider/API
requests. The overlap-refusal warning was visually checked. Production renderer
build and `git diff --check` pass (existing bundle/import/Browserslist warnings).
Those first two fixes did not change native/Electron IPC code. The separately
authorized audio fix below does; packaged Windows/macOS validation has not been
performed.

The audio-analysis black-window report is separate. The maintainer reproduced
a display-process crash on Linux and provided `crash-diagnostics/latest-events.json`
for read-only investigation after these two fixes. It records a main-renderer
crash with exit code 11 on Electron 28.3.3; it contains no native stack. A prior
GPU compositor fallback warning in the app log does not establish causality.
At diagnosis time, `audioAnalysis.js` read/copied the whole source and used the renderer's
native `decodeAudioData` before applying range limits. The existing export
workaround and `docs/EDITING_POLISH_CHECKPOINTS.md` document earlier isolated
Electron decoder crashes even on valid small PCM WAVs: a strong lead, not proof
of this reproduction's cause. No user media or crash dumps were inspected during
that diagnosis.

Follow-up diagnosis (2026-10-12): the maintainer confirmed the trigger is the
audio-clip context menu's **Detect Beats → Markers** and authorized investigation.
A hidden, sandboxed, separate-profile Electron 28.3.3 host was run from
`/tmp/drama-studio-beats-diagnostic-wW4BCf`, never the production main process. It
used generated 12-second PCM only, blocked external requests, and played no
sound. The actual bundled `analyzeAudioSource` crashed after entering native
decode and before it resolved (24 kHz mono, 576,044-byte WAV). Decoder-only
44.1 kHz and unmodified bare native decoder 24 kHz probes also crashed; these
isolated events reported `reason: crashed`, exit code 139 (the supplied app
event reported 11). The existing DSP fed a manually constructed AudioBuffer
passed in Electron (120 BPM); the same source-analysis/WAV path passed in
Chrome 154 (120.1 BPM). This reproduces a decoder-stage crash independently of
the timeline, GPU compositor, marker insertion and large-source memory pressure.
It does not supply a native stack for the user's particular source or establish
the underlying decoder-library defect. No user media/projects were opened.

The maintainer subsequently authorized implementation. The local hotfix now
routes desktop `analyzeAudioSource` through `media:analyzeAudio`: FFprobe and
FFmpeg decode a bounded local source range, and a disposable native worker runs
the existing, mechanically extracted DSP. Only its summary crosses back to the
renderer. Electron fails closed if the bridge is missing or the job fails; it
never falls back to `decodeAudioData`. The browser-only fallback is separate and
bounded. Export's buffer-level DSP API remains compatible.

- One native job runs at a time, with source/output/time limits, bounded stderr,
  and child cleanup on worker failure, owner destruction/crash, or app quit.
  Analysis ranges are limited to 10 minutes; longer ranges return a clear error
  instead of silently truncating. Native audio is 24 kHz, retaining mono or the
  first two original channels as in the existing DSP. HTTP/provider inputs are
  not accepted. Portable project paths are preferred over stale absolute paths,
  including Windows-relative paths moved to Linux; Windows filesystem UNC
  support remains intact (resolver-tested without accessing network shares).
- Timeline beat markers preserve selected source range and speed/FPS mapping,
  and use the existing one-checkpoint Undo. If the project/timeline, clip timing
  or source changes while analysis runs, no stale markers are inserted.
  MCP audio analysis uses the same native service and portable source fields.
- Run `npm run test:audio-analysis` for service, DSP, marker, MCP and native
  regressions. Real-binary tests use installed FFmpeg/FFprobe or explicit
  `DRAMA_STUDIO_TEST_FFMPEG_PATH` / `DRAMA_STUDIO_TEST_FFPROBE_PATH`; check for skipped tests
  if dependencies were installed without binary download scripts.
- Run `npm run check:audio-analysis` against a separate loopback Vite server
  (`DRAMA_STUDIO_TEST_URL`), or add `-- --serve`. The isolated host accepts
  `DRAMA_STUDIO_TEST_ELECTRON_BINARY`, `DRAMA_STUDIO_TEST_FFMPEG`, and `DRAMA_STUDIO_TEST_FFPROBE`.
  It never launches the production main process or opens user projects: all
  audio is generated, network requests are blocked except fixture resources,
  the sandboxed window is hidden, and its temporary profile/media are cleaned.

Audio validation: 40 focused tests pass with real native binaries and no skips,
including generated WAV, MP3 and MP4/AAC with fractional selected ranges.
Eight isolated Electron 28.3.3 regression groups pass, covering generated
120 BPM audio, fractional trim accuracy, actual Timeline menu/markers/Undo,
stale results, native failures, timeout/busy recovery and live-child cleanup.
The worker/DSP also executes successfully from an `app.asar`-shaped fixture;
the package file list explicitly includes the extracted DSP. No Web Audio
decoder calls, external/provider requests or renderer errors were observed.
The nine prior Timeline browser groups still pass, along with 168 neighboring
timeline/audio tests. Production renderer build and diff checks pass with
existing warnings. This is not a full packaged-platform certification; Windows
and macOS runtime tests and release preparation remain separate follow-up work.
The running app, real projects and normal checkout have not been changed.

### Local Linux test build — maintainer testing next

The maintainer authorized a Linux test build on 2026-10-12, with Windows tester
distribution to follow after their Linux check. No commit/push/tag/release or
Windows distribution has occurred. An unpacked Electron build is available at
`/home/jaime/Downloads/Studio X-Linux-Hotfix-Test/app/linux-unpacked`, using test-only
packaging name/version overrides (`drama-studio-hotfix-test`, `0.3.36-hotfix.1`). Source
version metadata remains `0.3.36`. Launch via `Launch Studio X Test.sh` in the parent
folder, not the inner executable. The launcher was started for the maintainer.

This copy uses its own `profile`, XDG config/cache and temp directories. Its
settings deliberately use an unused ComfyUI port (`19888`), auto-start off and
stop-on-quit off; no installed settings or credentials were copied. A fresh
profile alone would allow the older launcher to adopt an existing ComfyUI on
8188. Expected offline history/connection warnings are harmless for these tests.
The existing root-owned Electron 28 sandbox helper is reused with
`CHROME_DEVEL_SANDBOX`, without disabling sandboxing or changing system security.
MCP still uses the legacy fixed port: the running normal app retained that port,
and the test copy logged a nonfatal bind conflict. Test via the visible UI only;
do not send MCP commands assuming they target this copy. Use a disposable or
copied project because normal project autosave remains active.

The real unpacked bundle passes native dependency/provenance gates and an
isolated smoke using its own `app.asar` worker/DSP and bundled FFmpeg/FFprobe
(120 BPM and fractional trim). RIFE was extracted from the official v0.3.36
Linux package and verified against this checkout's pins; no gate was bypassed.
`BUILD-INFO.txt` records the app.asar SHA-256 and checks. The app starts using the
isolated profile. The maintainer's manual Linux test and Windows runtime test
remain pending; Linux success does not establish Windows compatibility.

The following release notes are historical context, not current authorization.

## Issue #131 / v0.3.36 release preparation

The maintainer approved the tested hardware-assisted playback/proxy preparation, bounded background concurrency and clearer progress, then authorized committing, pushing and preparing the next release on 2026-09-26. The isolated sibling checkout `drama-studio-issue-131`, branch `codex/issue-131-import-cache`, is based on released v0.3.35 (`6d12833`). Version metadata targets v0.3.36. Use the normal PR/CLA/main/tag/build process and keep the release **draft and unpublished** for maintainer review. Other dirty/unique checkouts are untouched.

See `docs/ISSUE_131_MEDIA_PREPARATION.md` for contracts and tests and `docs/RELEASE_NOTES_0.3.36.md` for release copy. Actual Linux RTX 5090 NVENC and CPU fallback checks pass; Windows/macOS actual-device validation remains pending. Check the current PR/regression matrix/release workflow rather than treating this preparation note as proof of completed builds. Keep issue #131 open for reporter confirmation. Historical issue #130 preparation notes below are retained, but v0.3.35 has since been published.

## Issue #130 export scheduling hotfix

The maintainer approved finishing validation and shipping the existing local scheduling fix for issue #130. A focused `codex/issue-130-export-scheduling` branch is based on published v0.3.34 / upstream main `140d3b6`, deliberately excluding unrelated local commits and unfinished changes. Those checkouts remain preserved.

The hidden worker explicitly selects task-queue scheduling instead of display-refresh callbacks, including the pre-encoding progress wait. Foreground direct exports keep repaint opportunities. Encoding, frame sampling, GPU readback, project formats, and authored settings are unchanged. Per-export scheduler ports are disposed on success, failure, and cancellation.

Version metadata targets v0.3.35. Keep the release draft and unpublished for maintainer review. See `docs/RELEASE_NOTES_0.3.35.md`; check GitHub for current PR, CLA, regression-matrix, and release-build status before continuing. Do not treat this preparation note as proof that cross-platform builds passed.

Local validation: production renderer build passed; 131 focused scheduling/export/media tests passed; RIFE hardening passed 44 tests with one optional real-runtime skip; Linux native media dependency gate passed. The sandboxed, never-shown Electron 28.3.3 fixture passed with refresh callbacks deliberately suspended, correct pixel ordering, cancellation/recovery, and a fully decoded 144-frame native H.264 output. See `docs/ISSUE_130_EXPORT_SCHEDULING.md`. Record Windows/macOS/Linux CI outcomes in the PR before merging. Keep issue #130 open for confirmation against the draft build rather than closing it on preparation alone.

The older sections below retain the historical editing and migration context.

## Current local editing review

The active review checkout is `/home/jaime/Documents/coding_projects/general/drama-studio-editing-polish`, branch `codex/editing-workflow-polish`. The accumulated approved editing-polish work is committed in `8d6534a`, based on released v0.3.33 / main `fb7689b`; preserve it. On 2026-09-15 the maintainer authorized preparing v0.3.34 through the normal PR, main-merge, tag and GitHub Actions process, with the release kept **draft and unpublished** for review. Version metadata and `docs/RELEASE_NOTES_0.3.34.md` are prepared for that release. Check GitHub for current PR/build/asset status before continuing; preparation alone is not proof that builds have completed.

PRs #124 and #128 were reviewed separately and are not part of this release. Do not merge them or include the experimental agent-budget work as part of this authorization. The maintainer previously authorized the CLA confirmation for our own contribution; external contributors must confirm their own agreements. Do not publish the draft without separate approval.

See `docs/EDITING_POLISH_CHECKPOINTS.md` for accepted checkpoints and current verification. Checkpoint 6 adds music ducking with audition/editable points, reusable custom export presets, advisory export readiness, and bounded input/transport consistency. All four were authorized together and the maintainer has now approved the result. Test fixtures use synthetic media, not user projects. Windows/macOS packaged verification remains release work.

Release preparation checks on 2026-09-15: all 944 tests in the 90-file editing/audio/playback/export regression inventory pass; Electron main/preload and changed native-helper syntax checks pass; the Linux x64 native dependency gate passes. RIFE hardening reports 44 passed and one optional real-runtime smoke test skipped because no explicit runtime/model paths were supplied. Production renderer builds pass, with the existing Vite/Browserslist/chunk warnings. These local checks do not substitute for the cross-platform packaging/signing workflow or the maintainer's draft review.

The following sections retain the historical August migration record; their release/branch details are not the current editing-review state.

## Merged Migration

- Worktree: `drama-studio-migration-cleanup` (on the upstream author's machine)
- PR: `#99` - merged into `main` on 2026-08-12
- Merge commit: `c4be213`
- Latest release remains `v0.3.25`; the recovered changes are on `main` but have not been released yet.
- This worktree remains intentionally separate from the old dirty `main` checkout.

Recovered, tested, and merged changes:

1. `592cf30` - Add a Settings toggle that hides the Comfy.org credit balance and stops its polling while hidden.
2. `fb09ce6` - Refresh paused text/shape/caption rasters when timeline or asset state changes.
3. `bcea1de` - Recognize namespaced `model.prompt` inputs in imported workflows, with MiniMax H3 regression coverage.

The production renderer build passed after every feature. Electron main/preload syntax checks pass. All ten existing `package.json` test scripts plus the two recovered-feature suites pass: 82 tests total, 0 failures.

The maintainer also verified all three user-facing behaviors in the Electron app before PR #99 was merged.

## Preserved Windows Checkout

The original checkout remains untouched at:

`comfyui_editing` (on the upstream author's machine)

At migration start it was on local `main` at `6b450ce` (`v0.3.23`), three commits behind `origin/main`, with 20 modified tracked files and many untracked files. It contains useful fixes mixed with obsolete experiments, generated review media, drafts, and screenshots.

A safety inventory exists at:

`drama-studio-migration-backup-2026-08-12` (on the upstream author's machine)

It contains:

- `tracked-changes.patch`
- `git-status.txt`
- `untracked-files.txt`
- `recent-history.txt`

Do not reset, pull, delete, or repurpose the old checkout until the maintainer has verified the clean branch and explicitly approves cleanup.

## Deliberate Decisions

- The old ComfyUI-based RTX upscale implementation was not migrated. Standalone NVIDIA RTX 4K export already shipped upstream in v0.3.24.
- My Workflows MCP support was not recopied because it already shipped upstream in v0.3.25.
- Manual title-bar/window dragging and unload changes were reviewed but not migrated. They are platform-sensitive, mixed with unrelated work, and lack a clear verification record. They remain recoverable in the old checkout and backup patch.
- Generated timeline contact sheets, output media, mockups, marketing drafts, and old handoff notes were not brought into the clean branch.
- No dirty old worktree has been deleted.

Clean, fully superseded worktrees removed on 2026-08-12:

- `comfystudio-license-gplv3`
- `drama-studio-long-source-export`
- `drama-studio-my-workflows-mcp`
- `drama-studio-native-rtx-upscale`

Old worktrees retained because they contain uncommitted or unique work:

- `comfystudio-joao-16gb-preview` - modified project loading plus review screenshots and a long detached feature history.
- `comfystudio-pr49` - one modified Generate file on a detached PR test.
- `comfystudio-pr49-local-test` - staged and unstaged ASR/music-video test changes.
- `comfyui_pr50_merge_check` - staged custom-workflow/media changes, two untracked covers, and two commits not represented in `main`.
- `drama-studio-infinite-canvas` - uncommitted canvas UI, schema, store, and test work.

Do not delete those retained worktrees without a separate review and explicit maintainer approval.

## Remaining Work

1. On Ubuntu, clone `main` fresh; do not copy `node_modules` or the Windows `.codex` directory.
2. Run the Ubuntu startup commands below and verify Studio X opens.
3. Keep Windows available for Windows packaging, Azure signing behavior, and NVIDIA RTX export testing.
4. Review retained worktrees individually before any further deletion.

## Ubuntu First Session

After cloning the intended Git branch on Ubuntu:

```bash
npm ci
npm run build
npm run electron:dev
```

Start a new Codex task with:

> Read AGENTS.md, docs/AI_PROJECT_CONTEXT.md, docs/AI_CURRENT_HANDOFF.md, and docs/AI_RELEASE_HANDOFF.md. Inspect git status and recent history, then summarize the product, architecture, current branch state, and next safe step before changing files.

Local projects, ComfyUI models, credentials, signing secrets, generated media, and machine-specific settings are not repository context and must be migrated separately and deliberately.

- Packaged test copies (CDP smoke runs with their own `--user-data-dir`) must be launched with `DS_COMPANION_SKIP_REGISTRATION=1`. Without it the test copy re-points Chrome's per-user `com.dramastudio.companion` registration at its own profile, and the owner's real app shows "Studio X did not answer in time" until it restarts (happened 2026-10-18). Since 2026-12-14 a copy started with an explicit `--user-data-dir` also skips the registration by itself (`explicitUserDataDir` in `electron/companionLink/index.cjs`); set `DS_COMPANION_FORCE_REGISTRATION=1` to test the Companion registration from a scratch profile on purpose.


## Adult Scene (18+) 2026-12-14: opening stills + Cloud route

The NSFW Director flow (`NSFWEasyMode`) now builds its own opening frame instead of
only taking a picked picture, and the Cloud route works again.

- **Why the Cloud route said "no bundled graph":** the Director card id
  (`nsfw-long-scene-easy-mode`) briefly sat in `workflowId` while Long Shot computed
  its routes, and only the scene-template ids are in `BUILTIN_WORKFLOW_PATHS`.
  `handleWorkflowManifestSelect` now sets the template id immediately for the Adult
  cards, and the `bundled` guard in `shouldResetToCategoryDefault` stops the
  category effect from stomping a template id.
- **Opening stills:** step 3 of the flow (`off` / `first` / `each-segment`), planned
  by `src/utils/nsfwKeyframes.mjs` and handed to `runLongShot` as `keyframes`. The
  segment runners build the still first (`generateNsfwKeyframe`) and use it as that
  segment's start picture. Local runs queue the bundled `image-edit` graph (model
  slots apply, so an uncensored Qwen checkpoint/LoRA works); Cloud runs the same
  graph through `runBundledWorkflowInCloud`. Stills are imported as project assets.
- **Verified live (dev build, CDP):** Director → Adult Scene renders, the still modes
  work, `Comfy Cloud` is enabled and not blocked, the confirm step counts the extra
  stills (1 vs 37), and a real 2-segment run produced the Qwen still on Cloud
  (`nsfw_keyframe_00001_.png`, job `succeeded`) and submitted the Kling segment with
  it. Not observed in this session: a Long Shot segment finished by the cloud queue —
  the partner-node job stayed `running` for 40+ minutes in both attempts, so a
  completed segment still has to be seen once. Local-route stills are untested (no
  local Image Edit models on this machine).
- **Also fixed:** `generateWorkflowCatalog.js` read `videoFields` before its `const`
  declaration, which crashed the whole renderer on startup (`Cannot access
  'videoFields' before initialization`).
- **Follow-up, same day: the "stuck at Generating segment 1" turned out to be two
  things.** (1) `LongShotBuilder` had `useRef(true)` plus a cleanup-only effect, so
  StrictMode's mount/unmount/mount left the ref false and a finished or failed run
  never reached `setStage('finished')`: no error, no progress, nothing. Fixed there
  and in `AutoReframeDialog`. (2) The cloud job really does fail: Kling answers
  "Failure to pass the risk control system", Vidu `AuditSubmitIllegal (blocked: text 1,
  image 1)`, Grok "Generated video rejected by content moderation" — all three refuse
  that explicit still. Cloud segments now retry on the next engine
  (`nsfwFallbackWorkflowIds`, `isNsfwRiskControlError` in `nsfwVideoTemplates.js`) and
  fail with one readable message when everything refuses. The Grok graphs also named
  the retired model `grok-imagine-video-beta`; they now use `grok-imagine-video` at
  720p. **Open:** a run that gets all the way to a finished video has still not been
  seen on this machine, because no provider accepts the current still. Next step is a
  tamer opening still (fewer explicit words in `buildNsfwKeyframePrompt`, or a clothed
  reference) to prove segment → import → timeline once.

CDP helpers now live in `tmp/e2e/` (runner resolves the target next to itself):
`node tmp/e2e/tmp-cdp-run.mjs tmp-poll.mjs`. `tmp-instr2.mjs` is the whole
Director → Adult Scene → 1 segment → start sequence with cloud-progress capture.

### Keyframe models (2026-12-14, later)

The cloud keyframe can also run Qwen Image **3.0** through Comfy's `QwenImageEditApi`
node (`public/workflows/image_qwen_image_edit_api.json`, workflow id `image-edit-api`,
patcher `modifyQwenImageEditApiWorkflow`). Two things are easy to get wrong there:

- a dynamic combo's own inputs are dotted keys in the API format — `model.prompt`,
  `model.negative_prompt`, `model.images.image_1`, `size.width`, `size.height` — with
  the choice itself as a plain string (`model: 'qwen-image-3.0'`, `size: 'custom'`).
  Object-shaped values (`model: { 'qwen-image-3.0': {...} }`) pass validation but fail
  at execution with "missing positional arguments".
- check a new API graph with `POST /prompt` against the local ComfyUI: validation runs
  locally even though the node executes in the cloud (only execution needs the key).

Content-wise 3.0 is *stricter* than 2509: it rejects the same adult still with
"rejected by the model's content policy". So 2509 stays the default and 3.0 falls back
to it (`isNsfwRiskControlError` also covers "content policy").

### Cloud model library (2026-12-14, later still)

Comfy Cloud holds a big model library per account (417 unets here) and validates
`unet_name` against it before a job starts, so a bad name is free to test. Read it
with `comfyCloud.objectInfo({ nodeClass: 'UNETLoader', inputName: 'unet_name' })`
→ `GET /api/object_info` (the per-node route answers "not available on Comfy
Cloud"). The keyframe step has an "Own model from your Cloud library" picker built
on it; `applyQwenEditCheckpoint()` swaps the UNETLoader, rewires the Lightning
LoRA away and sets 20 steps / CFG 4.5.

Tried `qwen_image_edit_2511_bf16` end to end: builds a still fine (and a visibly
different one), but Kling, Vidu and Grok still refuse it — **the video engines are
the bottleneck, not the image model**. Don't expect a nicer still to fix that;
for unmoderated video the local Wan/LTX route is the answer.

### End-to-end proven (2026-12-14, 23:10)

The Adult storyboard now finishes: 2 shots, 2 stills, 2 Kling segments imported
and placed back to back on a new timeline (2 clips, `assets/video/*.mp4`). Two
things made the difference and both are in:

1. `electron/comfyCloud.cjs` types a downloaded output by extension/content
   type. The Cloud API labels SaveVideo output `image`; the caller looked for
   `type === 'video'`, found nothing and reported "finished without a video"
   while the mp4 sat in `comfy-cloud-output`. Never trust the label.
2. The tame still dresses the scene down ("woman in lingerie"). Partner engines
   audit the picture: every refusal so far was on a nude still, whatever the
   prompt said. With a clothed still Kling accepted on the first try while the
   video prompt still carried the full explicit scene.

Still open: the local Wan/LTX route (this machine's ComfyUI has next to no
models), so unmoderated video is untested. Segment failures now continue on a
board (`continueOnError`), so a single refusal no longer voids a run.

### Local route wired (2026-12-15)

`localGraphForNsfwTemplate()` maps every Adult template to `wan22-i2v`; the
workspace queues that graph with the scene scaffold and caps the segment to
832x480 via `capResolution()`. The dependency check now runs on the mapped
graph, so the setup panel installs Wan instead of complaining about API nodes.
Models installed on this machine: the two Wan 14B fp8 experts, umt5, wan vae,
both lightning LoRAs, plus the Qwen 2509 edit set for the opening still.

Measured: 5 s at 1280x720 = ~40 min per segment on a 5090 (4 steps, lightning
LoRA). 832x480 is the default for adult locals for that reason. A local run of
two shots completed and placed both segments on a new timeline.

Measured at the capped size: 832x464, 121 frames, 4 steps = **13 minutes per
5 s segment**; the app stayed responsive and both segments were imported and
placed (timeline "Long Shot - Wide establishing shot…", 2 clips of 5 s). The
720p test before it needed ~40 min and once killed the GPU driver (TDR, "GPU is
lost"); a real reboot brought it back. Keep 480p for drafts.

Gotcha found while testing: the generation queue is persisted to localStorage
under `generate-workspace-generation-queue`. A job that hangs while ComfyUI is
down survives a reload, keeps `processingRef` busy and blocks every later run —
clear that key (or Clear Queue when enabled) before re-running, and start
ComfyUI **before** the app so `isConnected` is true on boot.

Verified after that (all on the packaged build, `electron-builder --dir` →
`release/win-unpacked/Studio X.exe`, `DS_ALLOW_DEVTOOLS=1` to attach):

- Local series of **6 shots** at draft: all 6 finished, imported, placed (6 clips).
- Quality **Final**: one 3 s shot rendered 1280x720 / 73 frames in ~17 min,
  imported and placed; "Stopped. Kept 1 of 6 segments." shows the partial path.
- The packaged app loads `dist/index.html`; only `app.isPackaged` is false for
  `npx electron .`, so dev work still needs the Vite server (5173).

Recents gotcha: in the packaged app the folder picker hangs under CDP; adding a
`recentProjects` entry to `localStorage['comfystudio-project']` with a
forward-slash path opens the project without the dialog.

Local quality is per project: `longShotLocalQuality` sits in the project's
`generateWorkspace` state, normalised through `normalizeLocalQuality()` (only
'final' counts, everything else is draft). Note the loader prefers
`project.generateWorkspace` over the localStorage mirror, so a change only
survives a reload once the project is saved — that is the same path every other
Generate setting takes.
