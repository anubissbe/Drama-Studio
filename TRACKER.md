# Drama Studio work tracker

The one list of what is still to do. Update it in the same commit as the work:
tick the box, add the version, move it to **Done**. Sources: `docs/FEATURE_AUDIT_2026-10-17.md`
(audit), `docs/PLAN_CLOUD_ALTERNATIVES.md` (cloud plan), `ROADMAP.md`, `docs/BACKLOG.md`.

Effort: **S** = days, **M** = 1–2 weeks, **L** = a month or more. Last updated 2026-12-14.

## In progress

- [ ] **Free local voices and voice cloning (Qwen3 TTS)** — shipped in 0.1.20; still needs a run against a live ComfyUI. *(audit #2)* Owner: run Generate › Audio › Text to Speech once with a preset voice and once with Clone a voice (3–30 s clip), and via Short Film › Voices, on a live ComfyUI with the TTS-Audio-Suite nodes; report any node or field mismatch.
- [ ] **Drama Studio Companion** — `extensions/companion` 0.1.0: both extensions merged and rebranded, account gate removed, batches stop on CAPTCHA/limit/moderation/sign-in, links ask before filling, Grok site adapter with health check, desktop-link client stub. Needs a live low-volume check of the stop signals on an owner account. *(extensions plan §3)* Owner: run a 2–3 job batch on your own signed-in Grok (and one other site) and check each stop signal halts the batch with a reason in the side panel.

## Next up (suggested order)

1. [x] **One-click dubbing wizard** — M. Translate captions (done) → speak each line (local voices or ElevenLabs) → fit to the original timing → lip-sync → mix over the original background. *(audit #1)* (done 2026-12-13, agent)
2. [x] **Your own API keys for cloud providers** — M per provider. fal.ai, Replicate, Gemini API (Veo, Nano Banana), OpenAI, xAI (Grok), Higgsfield, BytePlus (Seedance); prices shown before spending. *(cloud plan §2)* (done 2026-12-13, agent; fal.ai and Gemini API via the provider gateway, the other providers can plug into it later)
3. [x] ~~**Automatic app updates**~~ — done 2026-10-20 (0.6.7): the Windows installer and AppImage update themselves from published GitHub releases; portable, .deb and Mac get a notice. Still open: once Windows signing is set up, signed builds will refuse unsigned updates (good); Mac auto-update needs a zip target and `latest-mac.yml`. *(audit #17)* Owner: Mac auto-update needs an Apple Developer ID certificate, notarization secrets and a real Mac to test.
4. [x] **Line up separate audio / cameras by sound** — M. *(audit #4)* (done 2026-12-13, agent)
5. [x] **AI sound effects that match the video (foley)** — M. *(audit #5)* (done 2026-12-13, agent)

## AI and generation

- [x] Prompt library inside Short Film / Director shot prompts — S *(pack shot lists, scripts and prompts in Short Film: merged 2026-10-17; **Open in…** an AI site: done)* (done 2026-12-13, agent)
- [x] **Long Shot builder** (long videos from chained shots, cost estimate up front) — M *(cloud plan §5)* (done 2026-12-13, agent)
- [x] Object removal / video inpainting — M *(audit #14)* (done 2026-12-13, agent)
- [x] Workflow grouping by goal ("product ad", "talking head", "music video shot") — S–M *(roadmap phase 3)* (done 2026-12-13, agent)
- [x] Music Video: separate the vocals once per song, not on every shot — S *(backlog)* (done 2026-12-13, agent)
- [x] Music Video: dedicated storyboard pass from each shot's reference prompt — S *(backlog)* (done 2026-12-13, agent)
- [x] Music Video: lyric-to-shot timing from the vocal track — M (done 2026-12-13, agent)
- [x] Music Video shot workflow: find nodes by title, not only hard-coded ids — S (done 2026-12-13, agent)
- [x] Agent tool: storyboard planner (brief → prompts → results → review cut) — M *(backlog)* (done 2026-12-13, agent)
- [x] CivitAI: detect already-installed models by hash — S (done 2026-12-13, agent)
- [x] CivitAI: license column and favorites — S (done 2026-12-13, agent)
- [x] CivitAI: model slot overrides for bundled local workflows — S–M (done 2026-12-13, agent)
- [x] CivitAI Phase 2: reuse an example image's prompt/workflow — S–M (done 2026-12-13, agent)
- [x] Run in Comfy Cloud for workflows imported in an earlier session — S (done 2026-12-13, agent)
- [ ] Own API keys: Replicate, OpenAI (GPT Image), xAI (Grok Imagine), Higgsfield, BytePlus (Seedance) adapters on the provider gateway — L (not attempted 2026-12-13; fal.ai and Gemini API are built)
- [ ] Cloud counterpart to Music Video Creation — M. Owner: un-park it and choose providers (GPT Image keyframes, Seedance 2.0 Mini) and how they are paid (own keys or Comfy Cloud).
- [ ] More engines: LivePortrait/MuseTalk, FL-SongGen, MusicGen, Sora — M each. Owner: decide which, if any (Sora needs a paid API).
- [ ] OpenFX plugin hosting (Sapphire, Neat Video, Filmbox) — L. Owner: decide whether to resume; needs licensed plugins and Win/macOS/Linux hardware.

## Motion Studio (AI does the edit)

Plan: `docs/PLAN_MOTION_STUDIO.md`. Built natively: the Assistant plans; plain code applies the plan to an editable timeline.

- [x] Edit plan → timeline applier (cuts, title track, voice, music + ducking, SFX, captions, transitions) on a new timeline after a checkpoint; golden tests — M *(built; switch overlays to the new text layers when the timeline layering redesign lands)*
- [x] Motion Studio workspace: Elements → Brief → Plan → Edit → Review with approval gates; recipes Talking head, Documentary montage, Music video, Social short; Quick assemble without AI — M–L *(built)*
- [x] Review checks (no shots, slideshow risk, long stills, length, music too short, no hook, captions) + Make it tighter / calmer — M *(built)*
- [x] Review checks that need the rendered cut: dead air, loudness, black frames — M (done 2026-12-13, agent)
- [x] Storyboard view with thumbnails per scene; edit a scene's shots by hand — M (done 2026-12-13, agent)
- [x] More recipes (explainer, cinematic teaser, podcast to clips, product ad); recipes in packs — M (done 2026-12-13, agent)
- [x] MCP tools for agents (motion_list_recipes, motion_start, motion_get_state, motion_approve, motion_apply_edit) — S (done 2026-12-13, agent)
- [ ] **Owner decisions:** optional Motion engine add-on (separate AGPL program); first recipes; free or Pro *(plan, open decisions)* Owner: decide on the AGPL engine add-on (yes/no/when), confirm the shipped recipe set (now 8 plus pack recipes), and free or Pro.

## Browser extensions (Drama Studio Companion)

Plan: `docs/PLAN_BROWSER_EXTENSIONS.md`. Code: `extensions/companion`.

- [ ] **Owner decisions:** ~~rights to the Companion code~~ settled 2026-10-20 (the owner wrote and owns it); store publisher account and fixed extension ID; ship batch mode or not *(plan §7)* Owner: decide whether to ship app-driven assisted batch mode, on which sites (Grok, Flow) and with what pacing.
- [x] ~~Keep or drop the old sign-in, Stripe and dashboard~~ — dropped 2026-10-17
- [x] ~~If the old account API is kept: fix the v1 downgrade and global rate-limit lockout~~ — not needed, API deleted
- [x] Merge both into one **Drama Studio Companion** (WXT + Vue), rebranded
- [x] Automator: stop the whole queue on a CAPTCHA, usage-limit, moderation or sign-in page (no retry; retries only for timeouts/network)
- [ ] Live check of the stop signals and Grok selectors on an owner-controlled account — S Owner: low-volume run on your signed-in Grok to see the limit, CAPTCHA, moderation and sign-in pages and the site health check.
- [x] Long Prompt Helper: CloudFront/WAF wording gone, asks before filling from a plain link, remote bookmarklet removed, ported to WXT with tests
- [x] Desktop link: native messaging host, pairing with your OK, Settings › Browser, prompt library **Open in…** (text hand-off, Windows) — merged 2026-10-17
- [ ] **Your browser** route (plan `docs/PLAN_AI_BROWSER_WORKSPACE.md`): ~~protocol v2 jobs + reference images + Capture import — M~~ (step 1 built 2026-10-17: jobs, reference reads, capture into AI Sites, Companion 0.2.0 with Send to Drama Studio); ~~Grok recipe steps + Capture — M~~ (built 2026-10-18: after the prompt and references, Grok's shape menu is set from the job and checked; Send to Drama Studio button on Grok results; Companion 0.5.0; **needs a live check** on the owner's signed-in Grok); ~~Generate cards + Browser jobs panel — M; Flow adapter — M~~ (built 2026-10-18: Generate › AI Sites dialog for 12 sites — Google Flow, Grok Imagine, Kling, Runway, Hailuo, Luma, Pika, ChatGPT, Gemini, Midjourney, Ideogram, Leonardo — with reference upload, Send to Drama Studio on each, Companion 0.3.0; **needs a live check per site** on the owner's signed-in Chrome); ~~Suno~~ (built 2026-10-18: simple and custom mode — style, lyrics, title, instrumental — songs back as audio, Music popover › Make it on Suno instead, Companion 0.4.2; **checked end to end 2026-10-18** on the owner's signed-in Suno: Drama Studio 0.1.30 › AI Sites › Suno › Custom filled style, multi-line lyrics and title, Create left to the owner); Short Film assisted batch — M (owner's batch decision); ~~recipes in packs — S~~ (done 2026-12-13, agent); ~~Assistant/MCP tools — S~~ (done 2026-12-13, agent) Owner: only Short Film assisted batch is left, and it waits on the batch-mode decision above; the live per-site check (prompt fill, reference upload, shape, Send to Drama Studio on all 12 sites plus Higgsfield and InVideo) needs your signed-in Chrome.
- [x] **Capture** ("Send to Drama Studio") on Grok and Flow — M (Grok context menu built in step 1; capture button on results and Flow still to do) (done 2026-12-13, agent)
- [ ] **Assisted batch** on Grok and Flow — M each Owner: waits on the batch-mode decision (ship or not, which sites, pacing).
- [x] Site adapters: Google Flow, ChatGPT images, Higgsfield, InVideo — S each (done 2026-12-13, agent)
- [x] CI job: `npm ci && npm run ci` in `extensions/companion` — S (done 2026-12-13, agent)
- [x] Chrome Web Store listing: approved 19 Oct 2026, ID `inkjhigflcgkaganbiepogcpcfgndfog` (https://chromewebstore.google.com/detail/inkjhigflcgkaganbiepogcpcfgndfog); Store ID built into Drama Studio, install prompt in AI Sites and Open in…; Help Center updated
- [x] Companion version = app version (0.6.0), kept by `scripts/bump-version.cjs`, checked by `scripts/check-version-sync.cjs` in the release workflow
- [ ] Edge Add-ons listing; publish `extensions/companion/PRIVACY.md` on a public URL (a GitHub page works) Owner: submit the Edge listing with your Partner Center account and confirm the privacy URL for both stores.

## Editing

- [ ] Edit by deleting words from the transcript — L *(audit #7)* (not attempted in the 2026-12-13 agent run; too large for one pass)
- [x] Auto-reframe that follows the subject (today: center crop) — M *(audit #6)* (done 2026-12-13, agent)
- [x] Filler-word ("um", "uh") and silence removal (today: close pauses) — S–M *(audit #8)* (done 2026-12-13, agent)
- [x] One-click voice clean-up: noise, echo — S–M *(audit #9)* (done 2026-12-13, agent)
- [x] Stabilization — M *(audit #10)* (done 2026-12-13, agent)
- [x] Green screen (chroma key) — S *(audit #11)* (done 2026-12-13, agent)
- [ ] Multicam editing — L, needs "line up by sound" *(audit #12)* (not attempted 2026-12-13; Sync by Sound, its prerequisite, landed)
- [x] Shot detection on imported footage — S *(audit #13)* (done 2026-12-13, agent)
- [x] Color match between shots — M *(audit #15)* (done 2026-12-13, agent)
- [x] Pacing assistant / cut on beats in the editor — M *(roadmap phase 4)* (done 2026-12-13, agent)
- [ ] Rough cut from a script for footage you shot — L *(roadmap phase 5)* (not attempted 2026-12-13)
- [x] EDL / OpenTimelineIO export — S *(audit #16)* (done 2026-12-13, agent)
- [x] Timeline layering follow-ups: paste and keyboard nudges still overwrite; drop preview does not yet show the layer a clip will land on; command-palette entries for Add text / Add shape — S *(TIMELINE_LAYERING_PLAN)* (done 2026-12-13, agent)

## Projects, product and release

- [ ] **Microsoft Store release, free** — 0.1.24 submitted for certification on 2026-10-17 (Store ID 9NL24VSTBRVQ, Desktop only, publish held until "Publish now"; rated Microsoft 12+ / ESRB Teen). Next: answer any certification report; replace the test-project screenshots; the public release should be a CI-built package (smooth motion). *(release plan, status)* Owner: in Partner Center answer any certification report for 0.1.24, replace the screenshots and press Publish now; build the public package with the new on-request CI .appx job once Azure signing is set up.
- [x] CI job that builds the Store .appx package (Release workflow, on request; uploaded as a CI artifact, not to the release) — S (done 2026-12-13, agent)
- [ ] **macOS and Linux releases with a one-time price** — plan in `docs/PLAN_MAC_LINUX_AND_PAYMENTS.md`: Microsoft Store only on Windows; direct sales on macOS and Linux through Stripe with signed license keys (Cloudflare Worker); 14-day trial then read-only, auto-update for direct builds, CI secrets and uploads, real-hardware pass. Paid comes later; free for now (2026-10-17). *(release plan)* Owner: decide when to start charging; needs Stripe, a Cloudflare account for the license Worker, Apple Developer ID, and real Mac and Linux hardware.
- [x] Project templates (save as template, new from template) — M *(roadmap phase 5)* (done 2026-12-13, agent)
- [x] Project backup / sync between PCs — M–L *(audit #18)* (done 2026-12-13, agent)
- [x] Archive a project into one folder / zip — S *(audit #19)* (done 2026-12-13, agent)
- [x] ~~Help Center content in Japanese — S *(audit #21)*~~ (done: merged from main, PR #2, 2026-10-20)
- [x] ~~**Hidden workspaces: Agent, Flow AI, MoGraph** — owner decision.~~ Done: removed in 0.6.9 (Ponytail audit, commit 5ba7b09); projects with Flow AI data still open. They are built but switched off in the top bar. Options: MoGraph feeds Motion Studio title cards; Flow AI merges into Motion Studio or is removed; Agent stays retired (the Assistant panel replaces it). *(UX map 2026-10-19)*
- [ ] Review links with client comments — L, needs a cloud service *(audit #22)* Owner: choose a hosting service and account (storage, auth, cost, privacy terms) before any build.
- [ ] Own Azure code-signing account — S, owner task. The upstream names are gone (2026-10-20); set the `AZURE_*` secrets and the `AZURE_CODE_SIGNING_ACCOUNT` / `AZURE_CERTIFICATE_PROFILE` variables (`docs/CI_SECRETS.md`) and releases sign themselves Owner: create the Azure Trusted Signing account and certificate profile and set the secrets.
- [ ] **Open-source release blockers** (`docs/OPEN_SOURCE_AUDIT.md`), owner tasks before the repo goes public:
  - [x] ~~Companion code rights~~ — settled 2026-10-20: the owner wrote and owns it; no outside credit needed
  - [ ] Branch protection on `main` (PR + 1 approval + Code Owners + status checks) and private vulnerability reporting, right after going public — S Owner: add the ruleset in GitHub settings (required checks now include CI, PR Checklist and the new Lint job), enable private vulnerability reporting, confirm the CODEOWNERS login and the single-maintainer bypass.
  - [ ] Review internal docs before publishing (payments plan, MSIX notes, AI handoffs with local paths, `PLAN_BROWSER_EXTENSIONS.md`) — S Owner: decide which documents stay public.
  - [ ] ~~Label or make configurable the Learn AI partner link~~ (link removed in 0.6.16); decide CLA vs the contribution-rights checkbox — S. Owner: keep the inbound=outbound checkbox or adopt a lawyer-drafted CLA.
- [x] Merge `drama-studio-rebrand-agent-setup` into `main` and cut a tagged release — S *(done 2026-10-18: v0.1.31, GitHub draft release; Windows unsigned and macOS skipped until signing secrets exist — see `docs/CI_SECRETS.md`)*
- [x] Dependency majors from the audit triage (`docs/OPEN_SOURCE_AUDIT.md` §7): Vite 5 → 8, Tailwind 3 → 4, icon-gen 2.1; build-time only, none ship in the app — M (Vite 8 and Tailwind 4 landed; icon-gen 6 waits for Node 24 on CI, see the audit) (done 2026-12-13, agent)
- [ ] Signing secrets for GitHub releases: Azure Trusted Signing (Windows) and Apple Developer ID + notarization (macOS) — S, owner task Owner: Apple Developer Program membership, Developer ID certificate and app-specific password as GitHub secrets (plus the Azure item above).
- [ ] Publish the Mac caption engine: run `whisper-mac-engine.yml` with publish=true, then pin the zip's SHA-256 in `electron/captionWhisper.js` (darwin `sha256`). Until then Mac captions use ComfyUI — S, owner OK needed (creates a public prerelease) Owner: OK to run the workflow with publish=true; an agent then pins the hash.
- [x] State that macOS 13+ is required (Electron 44) in the README, setup guide and Help Center — S (done 2026-12-13, agent)
- [x] Security hardening plan (fuses, sandbox): `docs/SECURITY_HARDENING_PLAN.md` refreshed, guarded by `tests/securityHardeningPlan.test.cjs` — S (done 2026-12-13, agent)
- [ ] **In-app feedback service** — S. Send Feedback offers Report a bug (GitHub issues) and copies system info. Deploy the feedback worker (set its endpoint in `src/services/feedback.js`) or set `SUPPORT_EMAIL` in `src/config/projectInfo.js` to turn the form back on. Owner: needs a support address or a worker.

## Bugs and checks

- [ ] Split `src/components/GenerateWorkspace.jsx` (20,500 lines) by job, like the creators in `src/components/generate/`; one flow at a time, each with a test first (audit 2026-10-21, finding 7) — L (not attempted 2026-12-13)
- [x] ~~Model downloads ignore Comfy Desktop's shared models folder — S *(audit #20)*~~ Done in 0.1.2, 0.6.12 and 0.6.20: `electron/comfyModelPaths.cjs` (extra_model_paths and the Comfy Desktop instance YAML) feeds workflow-setup downloads and CivitAI installs; `npm run test:comfy-model-paths`.
- [x] Muted clips still appear in timeline captions — listed in BACKLOG, not re-checked (done 2026-12-13, agent)
- [x] ComfyUI launcher port mismatch repair (agent tool) — S *(backlog)* (done 2026-12-13, agent)
- [ ] Live checks never run: MiniMax Music 3; sync.so lip-sync; Qwen3 TTS preset voices (caption translation with a local model and the Qwen3 voice-clone dub were checked live in the 2026-12-14 E2E run) Owner: needs real ComfyUI renders and paid or signed-in services on your machine (Comfy.org credits for MiniMax and sync.so, a GPU ComfyUI with Qwen3 TTS, an LLM for translation). The per-feature live checks for everything landed on 2026-12-13 are listed in `docs/AI_CURRENT_HANDOFF.md`.
- [x] `test:sfx-library` failed once during a full test run and passed on three reruns: find the flaky test (done 2026-12-13, agent)
- [x] Help Center roadmap still listed Automatic app updates as Planned (done 2026-12-13, agent)
- [x] Rename useAsInput in comfyCastBinder (false rules-of-hooks hits) (done 2026-12-13, agent)
- [x] VideoLayerRenderer: getTransitionClipIds is used but never imported (runtime ReferenceError) (done 2026-12-13, agent)
- [x] Clear the remaining 13 small ESLint errors (irregular whitespace, setter returns, constant expressions, regex spaces) outside VideoLayerRenderer (done 2026-12-13, agent)
- [x] Fix 40 conditional-hook errors in VideoLayerRenderer layers (hooks after early return) (done 2026-12-13, agent)
- [x] Run ESLint (errors only) in CI: `.github/workflows/lint.yml`, landed once `npm run lint:errors` reached 0 errors (done 2026-12-13, agent)
- [x] Hotkey labels for the timeline nudge keys (EN/JA), so `test:i18n` passes again (done 2026-12-13, agent)
- [x] Goals for the new Foley and Object removal workflows, so `test:workflow-goals` passes again (done 2026-12-13, agent)
- [x] `src/utils/compoundAssetProtection.test.mjs` failed on Node 25+ (no global localStorage); it now brings its own (done 2026-12-13, agent)
- [x] Prove a successful Comfy Cloud job end to end — S (done 2026-12-14 E2E run: real jobs from Generate › Local and from an earlier import finished, downloaded and imported as assets; Cancel works; see `docs/AI_CURRENT_HANDOFF.md`)
- [ ] CivitAI: packaged build with a real token, and a macOS/Linux check — S. Owner: needs your CivitAI token and Mac/Linux hardware.
- [ ] Recheck the Linux Detect Beats crash on Electron 44 — S. Owner: needs real Linux hardware with the packaged AppImage.
- [ ] Live checks not covered elsewhere: cast lock generation, hero conform renders, Companion on branded Chrome/Edge and in the MSIX build — S. Owner: needs a real ComfyUI render, your signed-in Chrome/Edge and an installed MSIX.
- [ ] v0.6.19–v0.6.21 shipped without the macOS Apple Silicon build — S. Owner: re-run the cancelled "Build macOS (arm64)" job for those tags or accept the gap (v0.6.22 has arm64), and check why the job was cancelled.

- [ ] **Open findings from the 2026-12-14 E2E run (round 3, not fixed yet)** — details, repro and evidence paths per area in `docs/AI_CURRENT_HANDOFF.md`:
  - [ ] Dubbing: one-word caption lines get Qwen3 `max_new_tokens` 63, below the node minimum 64, so the dub stops (blocker) — S
  - [ ] MCP: a cloud storyboard job still running at close is re-imported every session (duplicate assets, stuck 45%) — S
  - [ ] Comfy Cloud: an imported workflow's duplicate "prompt" parameter overrides the typed prompt; Generate keeps the old key state after Settings changes it until restart — S
  - [ ] Captions: with music in the mix the last captions drift ~1.2 s late; with music muted the tail re-layout now mistimes words (regression); music-only re-transcribe invents text; 0.4 s orphan tail cues — M
  - [ ] Remove fillers cuts the silence before the real "uh" (whisper word times), so the filler stays audible while the caption drops it — S
  - [ ] Editing: interrupted thumbnails are never restarted for new saves; paste of a linked video+audio pastes only the video; Ctrl+V after reopen needs an active track; drop hint stays after an Assets drop — S
  - [ ] Motion Studio: Talking head with a separate voice cycles out-of-sync speaker shots and runs past the voice; Product ad cuts the voice mid-word without a warning — S
  - [ ] Color match: per-pixel distance to the reference still gets worse (cast sits in the shadows; needs a per-range color path) — M
  - [ ] Auto-reframe Quick track lags a moving subject and clips its edge at the end — S
  - [ ] `package.json` has two `"test:smoke"` scripts; merge them so `tests/cloudOnlyComfyGuards.test.mjs`, `editorHotkeys` and `tailwindTheme` tests run again — S
  - [ ] Small UI items: Esc on New Project/Settings and a doubled Esc on Prompt library; AI Sites Esc discards a typed prompt; key "does not work" badge lost on reopen; title-bar tabs clipped at 1366 px; stale Direct error; runs-elsewhere pages show generic video info; MiniMax billing text; MCP review cut needs 3 undos; `set_comfyui_connection` not preview-by-default; `queue_prompt_generation_batch` cloud-only message; CivitAI unknown type; old .srt/.vtt left beside a re-export — S
  - [ ] Companion: `npm audit --omit=dev` in `extensions/companion` reports 4 high advisories (zod, @vue/server-renderer, source-map-js) — S

## Done

- [x] Ponytail audit fixes (2026-10-21): save before close, edits during a save kept, # and % in media file names, uploads to ComfyUI from disk (no 2 GB limit), save tests, hidden Flow AI / MoGraph / Agent workspaces removed (about 7,000 lines).
- [x] Report a bug from the app (2026-10-20): top bar, welcome screen, Ctrl+Shift+P and Settings › Send Feedback open a form that fills in a GitHub issue the user submits. A fully automatic relay (no GitHub account needed) would need `infra/feedback-worker` deployed with an issues token; not done.
- [x] Help Center (F1), What's new, guided-tour step — 0.1.13
- [x] Visual polish, bundled brand fonts — 0.1.13–0.1.14
- [x] Subtitle files (SRT / WebVTT) and caption translation — 0.1.15–0.1.16
- [x] Action search (Ctrl+Shift+P), Inspector quick actions, app-menu items — 0.1.17
- [x] Start without ComfyUI (cloud only) — 0.1.18–0.1.19
- [x] AI agents follow Drama Studio's rules, answer from the Help Center — 0.1.20
- [x] Workflow-pack importer (.zip / .dspack) with safety review — 0.1.21
- [x] Prompt library (starter set, pack prompts, my prompts, blanks, Assistant tools) — 0.1.22
- [x] Assistant on your subscription: Claude Code and Codex CLIs as text-tool backends (no API key, tools off, previews kept); backend switcher in the Assistant header — 0.6.4
- [x] Idea Pad Story Board: sections × plotlines grid with drag and drop, cast row and who-is-in-it, Unsorted tray for older pads, templates as boards; the canvas stays as the Relationship map — 0.6.3
- [x] Controls redesign: timeline toolbar in Tools / Add / Edit groups with a More menu; top-bar status group, quiet Learn AI, ComfyUI as Advanced; delete asks about the file instead of a permanent switch; wider track headers with icon buttons and tooltips; Idea Pad starter templates; Discover moved into Help as Watch — 0.6.2
- [x] Findability pass: AI tools button on the selected clip; AI and Edit rows plus label colours in Inspector quick actions (also for linked video/audio pairs); Prompts in the top bar; Check my setup / guided tour on the welcome screen and in Help; Import pack in Assets; Assistant folds echoed tool output; Send Feedback no longer pretends to send — 0.6.1
- [x] Timeline layering like a modern editor: text, shapes and drops take their own layer and never cut clips; drag onto a clip makes a layer (Ctrl/Cmd overwrites); empty auto layers removed; Split cuts the selected clip only; optional magnetic main track — 0.1.26 (plan: `docs/TIMELINE_LAYERING_PLAN.md`)
