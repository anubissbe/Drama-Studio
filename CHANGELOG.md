# Changelog

All notable changes to Drama Studio are listed here. Versions follow `major.minor.patch`.

Add notes under **Unreleased** as you work. When the version is bumped (every `npm run build`, or `npm run version:minor` / `version:major`), the notes move under the new version automatically. See [SETUP.md](SETUP.md#versioning).

## [Unreleased]

- Fixed: a solo film whose shot plan carries no character name blocked local keyframes, even with one cast member. With exactly one member that has a face anchor, that face now drives the keyframes.
- Fixed: the keyframe message read "No shot has no usable reference"; the two sentence forms are correct again.
- Fixed: the Short Film draft was stored once for the whole app, so a film started in one project appeared in every other project. Each project now keeps its own draft; an existing draft is adopted by the next project you open.
- Fixed: a character without a face picture blocked local keyframes even when the cast had that person's anchors. Step 2 now offers "Use <name>'s cast face", and the queue message names the character that lacks a reference instead of a generic count.
- Fixed: the sidebar's "Queue Short Film Keyframes" ran the Director ad/music lane, so it demanded a model or product reference image and never touched the film's own shots. In Short Film it now runs the flow's own keyframe or video queue, chosen by the step you are on.
- Fixed: a finished keyframe job whose imported still was lost (a restart before the project saved) counted as ready, so the video lane waited on a picture that never came. Such a job is queued again.

- Fixed: Short Film keyframes refused to queue when a shot had a cast member with a face anchor but no picture picked on the character itself ("No keyframes queued … needs a character or location reference"). The anchor counts as that reference now, since the cast binding already makes it the edit source. The refusal also names the three ways to supply an image.

- New: the six adult scenarios (Woman Solo, Solo Squirt, POV Close-Up, Missionary, Cowgirl, Doggy Style) are starters in Director › Short Film › step 1, in place of the single "Intimate drama" card. Each fills the premise with its scene and the direction with tone, look, sound, a six-shot ladder and continuity, so a scenario can run through the whole film pipeline instead of one short chain.

## [0.7.1] - 2026-12-15

### Adult scene flow and a local, unmoderated route

- New: Director › **Adult Scene (18+)** — a guided flow over six scene presets: pick a scene, a reference photo or a locked cast member, add direction, and let it build its own opening stills and chain them onto a new timeline. Installed out of the box, mature content on by default.
- New: a **storyboard** in the flow. It writes an editable shot list (wide to close and out again), gives every shot its own framing, its own still and its own video, and cuts them together instead of one continuous take. A refused shot no longer kills the run; the survivors still land on the timeline.
- New: the **Local route** runs those scenes on Wan 2.2 through your own ComfyUI — no provider, no moderation, no credits. The setup panel installs the models it needs. Draft (832 × 480) is the default and Final renders up to 1280 × 720; the choice is remembered per project.

### Comfy Cloud

- Fixed: a finished Cloud video was dropped before it reached the project on graphs whose save node the API labels "image". Outputs are typed by file and content type now, so an `.mp4` always arrives as a video.
- Fixed: cloud segments retry the next engine (Kling → Vidu → Grok) when a provider refuses the picture, with one readable message if all of them do.
- Fixed: paid partner nodes authorize again — Cloud runs carry the saved comfy.org partner key instead of failing with "Unauthorized: Please login first to use this node".
- Fixed: the bundled Grok graphs name the current `grok-imagine-video` model and ask for 720p.
- Fixed: the opening still can run on Qwen Image 3.0 or a checkpoint from your own Cloud library (CivitAI or Hugging Face import); a still the stricter model refuses falls back to 2509.

### Fixed, broadly

- Fixed: dub takes no longer run away — a take that babbles or comes back silent is spoken again with another seed and capped near its line; a still failing line is named instead of cut onto the track.
- Fixed: the cloned voice sample ends on a whole caption line, so the voice no longer babbles from a mid-line transcript.
- Fixed: captions keep the last word of a sentence before a pause, and the last line is laid out before the end of the media.
- Fixed: Workflow Setup can repair TTS-Audio-Suite, runs its installer with ComfyUI's own folder on the path, and restarts a ComfyUI it did not start.
- Fixed: a failed Long Shot segment no longer stays on "Generating…" forever, and the mount-ref bug behind it is gone from Auto Reframe too.
- Fixed: the credits balance uses the same number format as costs on Dutch and German Windows.
- Fixed: MMaudio, YuE2, Stable Audio Open, MiniMax Music and Object Removal cards open their own setup page again; several cloud workflows are labelled as such instead of Local.
- Fixed: the 2-second Adult presets are gone (the partner nodes reject under 3 s), the app boots past the NSFW catalog crash, and entering the flow no longer leaves Long Shot on the previous workflow.

Full per-patch detail is in the sections below.

## [0.6.75] - 2026-12-15

- Fixed: a storyboard counted its shots but the plan dropped the quality choice, so Final silently rendered at Draft size. The plan now carries it, with a test.

## [0.6.69] - 2026-12-15

- New: the Quality choice on the Local route is remembered per project: the project keeps its own draft or final setting, and a project without one starts on draft.
- New: the Local route has a Quality switch: Draft renders 832 × 480 in minutes, Final renders 1280 × 720 for a take that leaves the app. Draft is the default.
- New: the Local route on Adult scenes is real now. An 18+ template runs Wan 2.2 image-to-video on your own ComfyUI — no provider, no moderation, no credits. The route's setup panel offers the Wan models it needs, and its shots render at 832 × 480 so a storyboard takes minutes instead of an hour.

## [0.6.64] - 2026-12-14

- Fixed: a finished Comfy Cloud video was dropped before it reached the project on graphs whose save node is labelled "image" by the API. The Cloud lane now types an output by its file name and content type, so an `.mp4` always arrives as a video. This was the last blocker between a completed render and the timeline.
- Changed: the "keep stills tame" switch now dresses the picture as well — the still is built from the setting only and says "in lingerie" instead of nude. The video prompt keeps the full explicit scene. That combination is what the partner engines finally accept; a three-second test with a plain prompt was refused by Kling and Vidu until the still was clothed.

## [0.6.59] - 2026-12-14

- Fixed: the Adult Scene presets offered 2-second clips, and the partner nodes reject anything under 3 (Kling: `value_smaller_than_min`). The Adult flows now offer 3, 5 and 8 seconds, and all three partner patchers raise a too-short request to 3 instead of failing.
- Added: a refused shot no longer throws away a storyboard run. The other shots keep going, the refused ones are named in the outcome, and the survivors still land on the timeline.

## [0.6.57] - 2026-12-14

- Added: a storyboard in the Adult Scene flow (step 5). It writes a shot list for the scene — wide, mediums, details, close, settle — and every shot gets its own framing, its own opening still and its own video, cut together instead of one continuous take. Lines are editable per shot and the count runs from 2 to 12. The length follows the board (one shot, one segment). Without a board the flow is exactly the chain it was.

## [0.6.52] - 2026-12-14

- Added: the opening still can run on any checkpoint in your Comfy Cloud model library, shown in a picker right in step 3. Comfy Cloud imports CivitAI and Hugging Face links (Model Library → Import, Creator plan or higher, safetensors only, private to you), so an uncensored import works without touching this machine. Such a model replaces the bundled 2509 weights: the 4-step Lightning LoRA is dropped and the sampler goes to 20 steps at CFG 4.5, which suits open weights. Cloud checks the file name against your library, so a typo fails before a job costs credits.
- Added: `comfyCloud.objectInfo` (main, preload) lists a loader's model names from Cloud, used by that picker.

## [0.6.51] - 2026-12-14

- Added: the opening still has a model choice. **Qwen Image Edit 2509** (open weights, the default) or **Qwen Image 3.0** through Comfy's own API node — newest model, nothing to install, but hosted and stricter. A still 3.0 refuses on content policy is built with 2509 instead, so the run continues. A local run always edits with 2509, because only that graph has model slots for an uncensored checkpoint or LoRA.

## [0.6.48] - 2026-12-14

- Fixed: a Long Shot segment that failed stayed on "Generating segment 1 of 2…" forever with no error. The builder's mount ref only ever cleared itself, so under StrictMode it stayed false and a finished or failed run never showed its outcome. The same fix went into Auto Reframe.
- Added: a cloud segment that a provider refuses on content moderation retries on the next engine (Kling → Vidu → Grok and on) with the same still and scene, and says so in the ComfyUI log. Only when every engine refuses does the segment fail, with one readable message instead of a provider traceback.
- Fixed: the bundled Grok video graphs named the retired model `grok-imagine-video-beta`, which Comfy Cloud rejects as not in the list. They use `grok-imagine-video` now, and ask 720p from it (it has no 1080p).

## [0.6.47] - 2026-12-14

- Added: the Adult Scene (18+) flow builds its own opening frame. Step **Opening still** makes one still, a fresh still per segment (no identity drift down a long chain) or none, with Qwen Image Edit and the locked cast face as the edit source. Local runs use the Image Edit model slots, so an uncensored Qwen checkpoint or LoRA applies; Comfy Cloud runs the official 2509 graph. Every still is imported into the project and becomes that segment's start frame, and the confirm step says how many extra stills a run makes. Planner and prompts: `src/utils/nsfwKeyframes.mjs`.
- Fixed: entering the Adult Scene flow through a Director card left the workspace on the previous workflow, so Long Shot saw "no bundled graph for Comfy Cloud" and the Comfy Cloud route stayed disabled. The flow now keeps the workspace workflow on the selected scene.
- Fixed: the NSFW catalog crash on startup (`Cannot access 'videoFields' before initialization`) that left the app on a blank window in dev builds.
- Changed: mature content is on out of the box in this adult-first build, so the 18+ confirmation never stands between you and an Adult flow. The acknowledgement is still recorded, a stored value always wins, and Settings › Content turns it off again.

## [0.6.46] - 2026-12-14

- Fixed: Comfy Cloud jobs now carry `extra_data.api_key_comfy_org` (the saved comfy.org key), so paid partner nodes (Kling, Vidu, Grok) authorize on the cloud instead of failing with "Unauthorized: Please login first to use this node".
- Changed: the six NSFW scene templates are Director cards now — they appear under Director next to Adult Scene (18+) instead of as loose cards under Generate › Cloud. Picking one opens the Adult Scene flow with that scene preselected.

## [0.6.45] - 2026-12-14

- Added: Director › **Adult Scene (18+)** start pictures can be imported straight from disk (**Import photo**) and become the start frame right away; the Long Shot in the flow defaults to the Comfy Cloud route.
- Fixed: the Comfy Cloud lane now falls back to the saved comfy.org partner key when no dedicated Comfy Cloud key is stored. Both are the same comfy.org credential, so a machine that only saved the partner key no longer shows "Add a Comfy Cloud API key" on every cloud run and Long Shot route.

## [0.6.43] - 2026-12-14

- Added: Director › **Adult Scene (18+)** — a guided flow over the six NSFW scene templates: pick a scene, a reference image or a locked cast member, add direction, and Long Shot (default 3 minutes, up to 5) chains the segments onto a new timeline.

## [0.6.42] - 2026-12-14

- Added: six Studio X NSFW scene templates in Generate › Cloud (18+): Woman Solo and Solo Squirt on Kling 3.0 Omni, POV Close-Up and Missionary on Vidu Q2 Pro Fast, Cowgirl and Doggy Style on Grok Imagine Video. Each card carries a directed scene scaffold in front of the creator's prompt, takes a reference image as the start frame, and binds a Cast & Wardrobe Locker member (the face anchor becomes the start frame). All six chain in Long Shot up to 300 s for one finished video on the timeline.

## [0.6.23] - 2026-12-14

- Fixed: Dub This Video no longer stops on a one-word caption line with a ComfyUI validation error. Each Qwen3 TTS take now asks for at least the engine's minimum length.
- Fixed: Dub This Video no longer keeps runaway takes. A Qwen3 TTS take that babbles far past its line, comes back silent or nearly empty is spoken again with another seed (up to three tries), each take is capped near its line length instead of the engine's 164 s, and a line that still fails is named in the review ("10 of 11 lines are ready") instead of being cut onto the Dub track.
- Fixed: the cloned voice sample's transcript now matches its audio. The sample ends with the last whole caption line instead of mid-line, which made the voice clone babble.
- Fixed: one random silent line no longer stops the whole dub with a "Shared Runtime is not installed" message once earlier lines were spoken. Takes from a dub that stops or is canceled are removed from the Dub folder, so a rerun leaves no duplicates.
- Fixed: local captions no longer put the last line after the end of the media. Words the caption engine placed in the final silence are laid out before it, so "Thanks for watching." shows while it is spoken and the captions clip ends with the video.
- Added: Workflow Setup has **Repair TTS-Audio-Suite** on Text to Speech (Qwen3 TTS) and the other cards that use it. It runs the pack's install script again, which sets up the Shared Runtime for installs made before Drama Studio ran it. The silent-dub message points there.
- Fixed: installing TTS-Audio-Suite from Workflow Setup runs its install.py with ComfyUI's own folder on the Python path, as ComfyUI-Manager does. A step that fails after the pack is installed is reported on its own and the restart is still offered.
- Fixed: Restart for a ComfyUI that Drama Studio did not start (Comfy Desktop) works with ComfyUI-Manager 4.6, which refused the restart request without a JSON content type. The header chip also picks up ComfyUI's new process after a restart outside the app, instead of showing a gone pid and uptime.
- Fixed: the credits balance in the title bar uses the same number format as cost totals (7,395.96 credits). On a Dutch or German Windows it read "7.395,96" next to a cost of "177.24 credits".
- Fixed: Settings › Workflow Setup checks LTX 2.3 Lip-Sync and MiniMax H3 Reference + Audio to Video. They showed "No pack" with no setup path; LTX 2.3 Lip-Sync now lists its missing models. MiniMax H3 and the Seedance 2.0 Mini cards are labelled as cloud (API) instead of Local.
- Fixed: when Music Video's Prepare Timing stops because Caption Transcription (Qwen ASR) is not installed, the Generation message no longer says the job failed inside ComfyUI. Nothing was queued; it now points at Settings › Workflow Setup.
- Fixed: in Music Video, the prompt library fills {location} and {scene} from the "Scene 1: ..." heading above the shot. They always started empty.
- Fixed: Generate's MMAudio, YuE2, Stable Audio Open and MiniMax Music 3 cards open their own setup page again, with where to run them. They used to open the Music Generation form, with a Queue button and a Comfy Cloud run for Music Generation. The Object Removal card no longer opens an empty page.
- Fixed: local captions keep the last word of a sentence before a pause. Whisper sometimes moved it past the silence, so a cue showed "video." while "Thanks for watching" was spoken and the next sentence split into single-word cues.
- Fixed: **Remove fillers and silences** takes every cut filler out of the caption text too. A short "uh," was cut from the audio but stayed in the caption.
- Fixed: a file dropped at the very start of a track (0 s, under the playhead) now lands on that track as a clip. Before, it was only imported into the bin, with a new copy on every try.
- Fixed: with Ripple on, deleting a linked clip whose video and audio parts have different lengths no longer puts the linked clips after it out of lip-sync. Each track used to close up by its own length; Drama Studio now says why it can't ripple delete and changes nothing, like ripple trim.
- Fixed: video thumbnails no longer stay on "Generating..." for good after the app closed while they were being made. The job restarts when the project opens, saved filmstrips load again, and a stalled thumbnail job now gives up instead of blocking the queue.
- Fixed: after you delete an image or video that clips still use, the preview shows nothing for those clips, matching their Media offline tiles. It used to keep drawing the deleted media.
- Fixed: with Ripple on, dropping media from the Assets panel on the first or last pixels of a clip adds it where the drop preview showed. The drop used to do nothing there.
- Fixed: project files no longer save each clip's temporary blob: link or a file:// link into the folder the clip was added in. A copied project's clips used to point at the original project's media.
- Fixed: Motion Studio no longer shows "Workspace failed to load" when the open production uses a recipe from an imported pack. It waits for the pack recipes to load, and a production whose pack was removed shows the "Recipe not installed" screen again.
- Fixed: Motion Studio's **Check the finished cut** finds black frames under the captions clip. Captions over a gap used to count as picture, so a black stretch went unreported on every voice-led recipe.
- Fixed: captions made for the whole timeline end with the program. A last line that the speech engine stamped after the audio ended is moved back inside it, so the captions clip no longer adds black seconds at the end (Motion Studio › Podcast to clips) and the cut check no longer reports silence there.
- Fixed: Motion Studio's quick assembly puts the call to action (Social short) and the release line (Cinematic teaser) from the brief on an end card. The teaser shows its title just before the release line.
- Fixed: after Create timeline builds a new version, Motion Studio's cut check starts unchecked instead of showing the previous version's results, and the banner names the timeline as it was really called (for example "… (2)").
- Fixed: with no AI model set, Motion Studio's Review note says that a revision replaces your storyboard edit with a quick assembly, as the confirm dialog does.
- Fixed: timeline captions follow the speech when music plays under it. The local caption engine could lose the timing of the last lines of a 30-second stretch, packing them into a fraction of a second after the speech ended (and into the exported SRT/VTT). Drama Studio now notices that and transcribes the stretch again, so those lines appear when they are spoken.
- Fixed: Export › Subtitles no longer keeps an old message that contradicts the current captions (for example "Your captions clip is disabled…" after you enabled it again). The "Not carried over" list of Send to another editor is cleared when the timeline changes or a video export starts.
- Fixed: a captions clip that is both disabled and on a hidden track gets the message that names both, so showing the track and enabling the clip makes Save subtitles work.
- Fixed: the EDL "Not carried over" list no longer says a clip on a left-out video track (for example a Chroma Key clip on V2) shows without its effect; the note about the left-out track covers it.
- Fixed: Escape now closes the AI Sites dialog (Generate › AI Sites), like the other dialogs. Before, only the X button or a click outside closed it. With the Prompt Library open on top, Escape closes the library first.
- Fixed: a wrong CivitAI token saved in Settings › CivitAI no longer locks you out of the CivitAI browser. Search, filters, model details and example images now go out without the token, which only your account favorites and gated downloads use. CivitAI counted each request with the bad token as a failed sign-in and, after a few minutes, refused every search for about half an hour with "Too many failed authentication attempts". When the saved token is the problem, the message now says so and points at Settings › CivitAI.
- Fixed: turning on NSFW in the CivitAI browser asks the same 18+ question as Settings › Content ("I am 18 or older — turn it on"). The old dialog never mentioned age, yet it unlocked mature content across the app. Confirmations given in that old dialog no longer count, so you are asked once more.
- Fixed: the CivitAI model detail states the same license as its card: "No commercial use" when the creator allows none, and the allowed uses in plain words (for example "sell images you make with it") instead of CivitAI's internal names such as RentCivit or SellMerge.
- Fixed: Generate › Direct no longer shows the hidden local workflow's Workflow info (hardware tier, 20 GB runtime, needs an input image) or the "Assign selected asset to › Reference image" column. Direct has its own reference-image picker.
- Fixed: the title bar tabs stay on one line in a narrower window. With a status chip such as "1 failed", "Idea Pad" and "Motion Studio" used to wrap onto two lines.
- Fixed: after you save a wrong fal.ai or Gemini key, Settings › Cloud providers marks it "Key does not work" instead of a green "Key stored", and the message gives one instruction instead of sending you to the page you are on.
- Fixed: on Generate, Comfy Cloud messages that send you to Settings › ComfyUI Connection (no key yet, or Cloud rejected the key) now carry an **Open ComfyUI Connection** button. Generate has no Settings button of its own, so you had to switch to the Editor to find it.
- Added: Temperature and Tint sliders in Inspector › Color (global). They work in the preview, in export and in the multi-clip Inspector, and Paste Attributes copies them.
- Fixed: Color › Match to… now corrects a warm/cool white-balance gap with temperature and tint. A cool shot matched to a warm one used to get only a shadow lift, which made the blue cast stronger. A match that would not bring the shot closer to the reference is no longer written.
- Fixed: in cloud-only mode (Continue without ComfyUI) the plan_storyboard preview says that storyboard generation needs ComfyUI and that applying would stop, instead of "Local route: runs on your ComfyUI" and install advice. The preview no longer checks a ComfyUI you chose not to use and shows no setup prompt; applying still does.
- Fixed: plan_storyboard names a counted group in full in later shots. After "Two kids build a treehouse", "They paint it red" became "Two paint it red" in the shot prompt; it now reads "The two kids paint it red".
- Fixed: the assistant's duplicate_clip, set_timeline_marker_properties and remove_timeline_markers tools only preview unless the call passes previewOnly false, like the other timeline write tools. Left out, they used to change the timeline straight away.
- Added: a Sync folder button on the Welcome screen opens Settings › Projects & Storage, so a second PC can get a project from the sync folder before it has any project of its own.
- Fixed: Settings › Projects & Storage › Sync folder now says what happened when you get a newer version of the project you have open ("Updated … Your previous version is kept as a backup."). The message was lost when the project closed and reopened.
- Fixed: Send to sync folder › Keep both names the copy it added (for example "From Tpl Media (from DESK)") instead of only saying "Sent to the sync folder."
- Fixed: a project you get from the sync folder on another PC shows its video thumbnails. The poster links still pointed into the first PC's project folder, so the Assets panel showed a broken image once that folder was out of reach; they now point at this PC's copy, like every other path in the project.
- Fixed: a copy of Drama Studio started with its own `--user-data-dir` (test and scratch profiles) no longer takes over the Chrome and Edge Companion registration of your installed app. Set `DS_COMPANION_FORCE_REGISTRATION=1` to register such a copy on purpose.
- Fixed: Workflow Setup and the Generate setup cards count a model as missing when ComfyUI lists none for it. On a ComfyUI without models, Object Removal now lists all three of its models (not only the VAE), Install missing downloads them all, and workflows are no longer counted "Ready" or "Partial · 0 model". The Comfy Desktop folder Workflow Setup finds is used for these checks even before it is saved.
- Fixed: opening MMAudio or Object Removal in Generate shows that workflow's own setup and where to run it, instead of the previous workflow's fields, dependencies, Long Shot and a Comfy Cloud button that would have run the previous workflow.
- Fixed: Music Video › Prepare Timing checks that Caption Transcription (Qwen ASR) is installed before it uploads anything, and says which workflow to install instead of a raw ComfyUI "node not found" error. Lyric timing and Separate now errors show next to their button with Open Workflow Setup; the Foley and Object Removal dialogs have that button too.
- Fixed: Music Video keeps the plain lyrics you pasted for Align My Lyrics after saving and reopening the project.
- Fixed: Music Video library prompts start filled from the shot: the shot's artist for {character} and {subject}, the scene for {location}.
- Fixed: the Long Shot cost screen uses one number format (177.24, not 177,24 next to $0.84), a Comfy Cloud run reads "Billed by your Comfy Cloud plan" instead of "No credits", and "rounded to whole segments" only shows when the length really changed.
- Fixed: the Export panel starts clean in another project. After exporting in one project and opening another, the panel still said "Export complete" and "Saved to" the other project's render; switching projects now clears the previous export's status, result and messages (an export that is still running keeps reporting).
- Fixed: the Stabilize Smoothing slider takes every arrow-key press. Holding or tapping an arrow key used to start a rebuild on the first key release and lock the slider, so 10 presses moved it 2 steps; the change is now applied once you stop pressing keys (or leave the slider).
- Fixed: Color › Match to… no longer "fixes" a white-balance difference by rotating every hue. Matching a cool shot to a warm one of the same scene wrote a large Hue value that turned red subjects teal and pink backgrounds salmon; Hue is now only used when the reference really is hue-graded, and the match keeps the subject's colors.
- Fixed: captions made on this machine no longer come out blocked. When two words overlapped in the transcript, two cues could overlap and Generate captions stayed disabled until you shortened one by hand; each cue now ends where the next one starts.
- Fixed: captions made on this machine follow pauses in the speech. A caption no longer stays on through a silence, and the next line no longer shows up seconds before it is spoken.
- Fixed: Remove fillers and silences also takes "um" and "uh" out of the caption text, not only out of the sound, for captions made on this machine.
- Fixed: Music ducking keeps a finished analysis while Drama Studio finishes background work on newly imported media (playback cache, poster). It still asks you to start again when you change the timeline.
- Fixed: Captions › Transcription model marks the model it starts on (Fast) as Recommended and Best as "Most accurate", and the model description no longer squeezes into a narrow column next to the picker.
- Fixed: model swaps in Generate › Advanced: models now count. When you pick your own LoRA, text encoder or model for a slot, the dependency check and the Set up list ask for the file you chose instead of the bundled one it replaces, so you can queue once your file is there.
- Fixed: CivitAI Install no longer says "That file is already installed." when a different file with the same name is in the folder. It now says nothing was downloaded, your file was left alone, and points to Install into a folder you pick.
- Fixed: a small CivitAI file (embeddings, most LoRAs) with the right name and size is hashed before it shows as Installed, so a wrong or corrupt file can be replaced. Big checkpoints keep the quick name-and-size check.
- Fixed: the No commercial use badge shows again. CivitAI now sends an empty list instead of "None" for models that allow no commercial use.
- Fixed: CivitAI account favorites with a rejected token read "CivitAI rejected your token. Check it in Settings › CivitAI." instead of "Unauthorized".
- Fixed: Generate › Direct notices keys you add or remove in Settings › Cloud providers right away, instead of offering to spend and then refusing.
- Fixed: Save in Settings › Cloud providers checks the key, like Test, and says when the provider rejects it.
- Fixed: Direct price text reads "under $0.01" (not "about under $0.01"), and the Gemini messages say "Google Gemini API key" (not "API API key").
- Fixed: while Generate › Direct is open, the right column no longer shows the local Queue button, the ComfyUI dependency check or "Select an input asset".
- Fixed: imported workflows are also listed under Generate › My Workflows; the command palette reaches every Settings page (Content, CivitAI, Cloud providers, Browser and Updates were missing); the "Why do I need ComfyUI?" help mentions Direct.
- Fixed: the title bar's Search button no longer sits on the Advanced tab in a 1600 px window, and Back to workflows no longer covers the form's helper text.
- Fixed: the .dspack format guide now lists Higgsfield and invideo (`higgsfield`, `invideo`) among the AI Sites a pack recipe can target, as the importer already accepted.
- Fixed: Motion Studio's Elements list shows each file's name again; the role dropdown had grown to fill the whole row.
- Fixed: Motion Studio captions are really placed. When the summary says Captions: Yes, Create timeline now transcribes the new timeline and puts the captions on it (the button reads "Writing captions…" meanwhile). If that fails, the message says why.
- Fixed: Motion Studio no longer lays the camera sound of cut-away footage under the voice-over or the song. A talking head without a separate voice file still keeps the speaker's own sound.
- Fixed: Make it tighter / Make it calmer keeps an approved storyboard: the AI rebuilds the edit from your plan at the new pace. Without an AI model it asks before replacing the edit with a quick assembly, and Back to the previous edit undoes a revision.
- Fixed: Make it in Generate (a missing storyboard shot) opens Generate with the shot description filled in as the prompt.
- Fixed: a .dspack dropped on a tab without its own drop zone (such as Motion Studio) opens the pack review, like a .zip.
- Fixed: deleting a Motion Studio production shows an Undo that brings it back with its brief, plan and edit.
- Fixed: Motion Studio picks up an AI model chosen in Settings › Agents right away, and comes back to the production you had open after switching tabs.
- Fixed: Motion Studio guesses voice files named with underscores (speech_take2.wav) as Voice, not Music.
- Fixed: Podcast to clips keeps the speaker footage in sync under a highlight when the video is a few milliseconds shorter than the audio.
- Fixed: Check the finished cut reports silence at the very end of the program up to the real end, not up to where the last sound stops.
- Fixed: Comfy Cloud results arrive again. A finished Cloud job no longer ends in "Redirect was cancelled": the output is downloaded and imported into the project. If a download still fails, the message names the job so the paid result can be found on comfy.org.
- Fixed: Run in Comfy Cloud uses what you typed. For a bundled workflow the cloud run now sends your prompt, negative prompt and image size along with the seed, like a local Queue. When a workflow has its prompt or size built in, the result message says so.
- Fixed: a wrong Comfy Cloud key gets a clear message. A key Cloud rejects now reads "Comfy Cloud rejected that API key. Check it in Settings › ComfyUI Connection." on run, upload and polling, instead of the raw server text.
- Fixed: saving a Comfy Cloud key checks it. Save makes the same quick check as Test key, refuses a key Cloud rejects, and warns when the key could not be checked.
- New: Cancel a running Comfy Cloud job. While a cloud job runs, Cancel cloud job stops it, and a cancelled job reads "Comfy Cloud job cancelled." instead of "The job failed."
- Fixed: without ComfyUI, or with ComfyUI stopped, Drama Studio no longer keeps asking ComfyUI for its job history in the background (which filled the console with "Failed to fetch" errors). Auto-import of ComfyUI-tab outputs only checks while that tab is open, and is off in cloud-only mode.
- Fixed: buttons and lists lost their hover highlight on PCs where Windows reports no mouse (touch, pen or some remote-desktop setups) since the Tailwind CSS 4 upgrade; hover colors show again whenever the pointer is over them.
- Fixed: Settings › Hotkeys showed "settings.hotkeys.categories.undefined" under Play around edit and the two nudge keys; they now show their category (Timeline navigation, Precision editing).
- Fixed: without ComfyUI ("Continue without ComfyUI"), the timeline's Music buttons now explain that music generation needs ComfyUI, like the command palette already did, instead of opening the music generator.
- Fixed: when your captions are disabled or on a hidden track, Export › Subtitles now says so (and how to turn them back on) instead of "This timeline has no captions yet", which pointed you at making new captions that would replace yours.
- Fixed: Export › Subtitles › "Save subtitles only…" now suggests the same file name as the video (spaces kept), so players load the subtitle file automatically.
- Fixed: Send to another editor (EDL and OpenTimelineIO) now lists clip effects such as Chroma Key under "Not carried over", so you know a keyed shot will arrive in the other editor with its full green-screen background.
- Assistant and agent tools: adding text, shapes, markers and tracks, enabling or disabling clips and setting label colors now preview first unless the call says previewOnly false, like the other editing tools. Lookups no longer say they "applied" anything, and a create or duplicate project plan is no longer reported as a failure.
- Fixed: Motion Studio's quick talking-head edit keeps the speaker's clip in one piece with its own sound and captions on, instead of cutting the speech into 3-second pieces between stills.
- Fixed: one Undo now removes a whole Motion Studio build (its new timeline) instead of taking it apart one clip at a time.
- Fixed: the active timeline's card in Assets now shows its real clip and track count right away, not the count from before your latest edits.
- Fixed: the assistant's motion_start preview no longer shows a production id that the saved production does not use.
- Fixed: the assistant's storyboard planner now checks that the workflow's models are installed. The preview lists what is missing and points to the installer, and applying stops before it makes a checkpoint or an empty Storyboards folder. Each shot's prompt now names its subject ("The lighthouse keeper reads it by candlelight" instead of "Medium shot of She reads it…"), so every still shows the right character.
- Fixed: a second Drama Studio window (one that cannot open the browser link because another window has it) no longer re-points Chrome and Edge at itself, so Drama Studio Companion keeps reaching the window that serves the link. The assistant's AI Sites tools now say that another window has the link instead of "still getting the browser link ready".
- Fixed: dubbing with Qwen3 TTS no longer reports a finished dub when every line came back silent. A silent take now stops the dub with a clear message (usually TTS-Audio-Suite's Shared Runtime is missing), and Workflow Setup now runs TTS-Audio-Suite's own installer, which sets that runtime up.
- Fixed: Workflow Setup can now install the Mel-Band RoFormer nodes and model (Vocal Extract, Studio voice clean-up, the dub's background without voices). The model goes into models/diffusion_models, where the nodes look for it. Setup errors in the dubbing wizard and the Clean voice panel now have an "Open Workflow Setup" button, and a failed setup no longer leaves an empty Dub folder.
- Fixed: "Restart ComfyUI now" no longer stops a ComfyUI that Drama Studio did not start and cannot relaunch (such as Comfy Desktop). It restarts it through ComfyUI-Manager instead, or asks you to restart it yourself.
- Fixed: local (Fast) caption transcription no longer makes overlapping cues, so "Generate captions" works straight away.
- Dubbing: the new Dub track scrolls into view after "Add dub to timeline", a translation made in the wizard is kept when you close it, and the Translate button shows the line count instead of sitting at 0%.
- Fixed: Workflow Setup cards show workflow names instead of ids such as "qwen3-tts", and Generate's info panel for Text to Speech shows its hardware tier instead of music fields.
- Security: your Comfy.org API key (for paid API nodes) is now stored encrypted, like the Comfy Cloud and CivitAI keys, and the app window can no longer read it back. A key saved by an older version is encrypted automatically on first start and keeps working.
- Fixed: the two timeline nudge keys (Alt+Left and Alt+Right) now have names in Settings › Hotkeys, in English and Japanese.
- Fixed: AI sound effects (foley) and object removal now show under their goal (Sound and music; Fix and upscale) in Generate's By goal view instead of Other workflows.
- Under the hood: the app is now built with Vite 8 and Tailwind CSS 4. The look and theme colors are unchanged, apart from a few subtle tints that were always meant to show: active toolbar toggles and the audio meter ticks.
- New "Clean voice" switch for dialogue: one click removes background noise and room echo from an audio or video clip (Light, Medium or Strong, or Studio with ComfyUI), and turning it off brings back the original sound.
- New: Stabilize shaky footage. Select a video clip and turn on Stabilize in Inspector > Motion (or run "Stabilize shaky footage" from the command palette). Smoothing and "Crop to fill" can be adjusted, the result is kept in the project cache, speed changes keep working, and toggling it off brings back the original.
- New: Auto-reframe in a video clip's AI tools keeps the subject in frame on a vertical or square timeline (AI tracking with ComfyUI, or Quick track without it), adds position keyframes you can edit, and is one undo step; assistant batch exports can use "Follow subject" instead of center crop.
- New: save any project as a template (Drama Studio menu, Ctrl+Shift+P, or the project card on the welcome screen) and pick it under "Start from" in New Project. Media stays out unless you tick "Include media used in the project".
- In the CivitAI browser, a model version's example images now show the prompt they were made with: "Use prompt" saves it to your prompt library, and "Import workflow" adds the image's ComfyUI workflow to your local workflows.
- New "Detect shots…" on videos in the media bin and on timeline clips: finds the cuts in your footage, then adds a marker at each one or splits the clip at every shot in one Undo.
- Generate › Local workflows now have an "Advanced: models" section: swap the bundled checkpoint, diffusion model, LoRA or text encoder for any file in your ComfyUI folder, such as one installed from CivitAI.
- Run in Comfy Cloud now works for workflows you imported in an earlier session, from Generate › Local (using your prompt, seed and reference image) and from My Workflows › In your ComfyUI folder.
- Use your own fal.ai or Gemini API key: add it in Settings › Cloud providers, then make images and videos from Generate › Direct (FLUX, Kling, Hailuo, Nano Banana, Veo). You see the price and confirm before anything is spent, and it works without ComfyUI.
- CivitAI browser: cards now show whether commercial use is allowed. You can heart models to keep them in Favorites without an account, or, with a CivitAI token saved, see your CivitAI account favorites. The NSFW toggle still applies to favorites.
- New Cut to Beats: line up selected shots (or a whole track) end-to-end with every cut on a beat marker, every N beats or downbeats only, in one undo step. Pacing hints flag shots that run long, and clips now snap to markers and beat markers while you drag and trim.
- New: Archive project… saves a project and all of its media, including files from outside the project folder, as one .zip or folder that opens on another computer without relinking. Find it on a project card on the Welcome screen, in the Drama Studio menu, or with Ctrl+Shift+P.
- Music video shots no longer break silently when the bundled workflow is re-exported from ComfyUI: nodes are found by name, and a missing node now gives a clear error instead of a broken render.
- Restore a project from its automatic backups (Welcome screen › Restore a backup…), and move projects between PCs through a sync folder such as OneDrive or Dropbox (Settings › Projects & Storage), which asks before overwriting anything.
- New Chroma Key effect (Effects › Keying): remove a green or blue screen with an eyedropper, tolerance, edge softness, spill suppression and a matte view, all keyframeable.
- The CivitAI browser now shows which files you already have: if the same file (same SHA-256, or same name and size) is already in your ComfyUI folder, its Install button reads "Installed" and shows where it is. Agents can see this too.
- New: AI tools › Remove fillers and silences… finds the "um"s, "uh"s and long pauses in a dialogue clip, lets you untick any you want to keep, and cuts the rest in one undo step, with linked sound and captions kept in sync.
- Fixed a possible preview crash when a clip appears or disappears under the playhead, and a preload error during transitions between clips.
- AI agents can now fix a ComfyUI launcher port that doesn't match Drama Studio. They show both options first and change the launcher only when you approve, without restarting ComfyUI.
- Export panel: "Send to another editor" can now write a CMX3600 EDL or an OpenTimelineIO (.otio) file, and lists anything the format could not carry over.
- Drama Studio now needs macOS 13 Ventura or newer (Intel or Apple Silicon), Windows 10/11 64-bit or 64-bit Linux, because of the Electron 44 upgrade; the README, setup guide and Help Center list these requirements.
- New: right-click a video clip › "Remove an object (AI)…" to describe or draw over an object and paint it out with Wan VACE on your own ComfyUI; the cleaned take swaps in as one undo step and the original is kept.
- New Long Shot in Generate › Video: make one longer video from chained segments, each starting on the last frame of the one before. You see the credit total before anything runs, can stop after the current segment and keep what finished, and get the result on a new timeline.
- New: Sync by Sound lines up a separate audio recording or a second camera with your main camera by listening to the sound (a clap or the dialogue). Select the clips, right-click › Sync by Sound, check the list and click Line up. One Undo reverts it.
- Paste and clip nudges (Alt+Left/Right, Move by…) no longer cut clips: they take a free layer, and holding Ctrl overwrites (Ctrl+Shift+V to paste over). The timeline now shows which layer a drop or drag will land on, and Add text, Add shape and Add adjustment layer are in the command palette.
- Fixed a preview error that happened when the playhead was inside a transition between two clips.
- Fixed: Transcribe Timeline no longer picks up words from muted tracks, hidden tracks or disabled clips. If the unmuted tracks are silent, it now stops with "No audible speech in the unmuted tracks." instead of making up captions.
- The Assistant (and connected agents) can now storyboard a brief: it previews a numbered shot list with prompts, generates the shots after you Apply, and builds a "Storyboard review" timeline with a title card on each shot.
- New: right-click a video clip and choose "Make sound effects (AI)…" to have MMAudio (runs on your PC through ComfyUI) make footsteps, doors and ambience that match the picture. The sound lands on a new audio track under the clip; one Undo removes it.
- New: Dub This Video. Right-click a captions clip to speak every line in another language on its own track, timed to the captions. Voices can be Qwen3 TTS (local, preset or cloned from the original speaker) or ElevenLabs. The original dialogue is ducked or muted, with optional background separation and sync.so lip-sync. It is all one undo step.
- Color match between shots: Inspector › Color › "Match to…" (or the command palette) makes the selected clips look like a reference shot with editable grade values and a Strength slider, in one undo.
- Google Flow now shows the Send to Drama Studio button when you point at a result, like Grok Imagine. Results the site only keeps inside the page show how to download them instead.
- The Assistant can now list the AI sites, prepare a job for one (it shows exactly what it will send before you approve), and find results you sent back from your browser. You still press Generate on the site yourself.
- Release CI can now build the Microsoft Store package on request; it is a download from the CI run, not part of the normal release.
- AI Sites and the Companion now support Higgsfield (video and images) and InVideo AI (video): Drama Studio opens the site with your prompt and references filled in, and Send to Drama Studio brings results back.
- Motion Studio has four new recipes (Explainer, Cinematic teaser, Podcast to clips, Product ad), and packs can now add their own Motion Studio recipes, marked with the pack's name.
- AI agents (Claude Desktop, Codex) can now run a Motion Studio production: pick a recipe, start it, approve the plan and build the edit on a new timeline, with a preview before every change.
- Music Video: Prepare Timing now listens to the isolated vocal stem when there is one, and a new "Snap shots to lyric lines" button moves shot start times onto the nearest lyric line (within 0.75 s), with a change list and Undo.
- Motion Studio can now check the finished cut for silent gaps, loudness off the -14 LUFS target and accidental black frames, with clickable timestamps.
- Music Video now separates the vocals of a finished song once and reuses them for every performance shot, so shots render faster; Audio Mode shows "Vocals separated" with a Redo button.
- Packs (.dspack) can now include AI site recipes: after import, pick one in Generate › AI Sites › From packs to fill in the site, shape and prompt. Nothing is sent until you press the button.
- The Help Center no longer lists automatic app updates as a planned feature, because they already ship.
- Music Video keyframes are now built from each shot's own reference prompt, with performer, framing and song-style cues, and no longer carry ad and product wording.
- Motion Studio's plan is now a storyboard with a thumbnail for each shot. Before you approve it you can swap, reorder or remove shots, change each scene's length and text, or jump to Generate to make a missing shot.
- Short Film and Music Video prompt fields now have prompt library buttons, and blanks like {character} and {location} start filled from your cast and the shot.
- Generate can now group workflows by what you want to make (product ad, talking head, music video shot, b-roll and more), and the Short Film, Ad and Music Video creators link straight to their matching workflows.
- Fixed: titles render in Inter again. New text clips use Inter, but only the bundled *Inter Variable* face is loaded, so on a machine without Inter installed titles showed up in a serif fallback in the preview, on the timeline tile and in exports. Inter, Sora and JetBrains Mono now fall through to the bundled faces.
- Fixed: a copied project uses its own media. Copying a project folder and opening the copy kept reading, playing and exporting the original project's media and thumbnails as long as the original still existed. Project-owned media now resolves inside the project folder you opened.
- Fixed: recent projects are kept per folder. Opening a copy of a project with the same name no longer drops the original from Recents, and saving one no longer updates the other's thumbnail. A recent project whose folder was moved or deleted now says the folder was not found (instead of *Permission denied*), and its card shows the placeholder instead of a broken image.
- Fixed: deleting an asset that is on the timeline warns you first. The **Delete asset?** dialog now names the asset and says how many clips use it. Clips whose asset was deleted show a striped **Media offline** tile instead of a broken image.
- Fixed: shape clips have their own timeline tile with a shape badge and swatch, instead of looking like a video clip with a *VIDEO* placeholder.
- Fixed: Inspector tabs no longer run into each other. Tabs now size to their labels, so *Transform* and *Color* stay readable at the default Inspector width.
- Fixed: the Assets list view shows asset names at the default panel width. A narrow panel now keeps Name, Type and the row actions, and the Source and Date columns appear once the panel is wide enough.
- Fixed: quitting no longer offers to stop a ComfyUI you started yourself. When Drama Studio connected to a ComfyUI that was already running (for example Comfy Desktop), closing the app asked *Drama Studio started ComfyUI* with **Stop ComfyUI & quit** as the default. That question now only appears for a ComfyUI Drama Studio launched itself; an adopted one keeps running when you quit.
- Fixed: a closed project's folder can be renamed or moved. Preview videos kept the closed project's media files open, so Windows refused to rename or move the folder until Drama Studio quit. Closing a project now releases them.
- Fixed: Ctrl+S saves the project (Cmd+S on macOS), from anywhere in the app, also while you are typing in a field.
- Fixed: the welcome tour steps aside when New Project opens. On first launch the tour points at **New Project**; clicking it opened the dialog under the tour's dimmed overlay, so **Create Project**, **Cancel** and the close button did nothing. The tour now ends as soon as a dialog opens.
- Fixed: tabbing through the first-launch ComfyUI setup now shows the lime focus ring on its buttons, like everywhere else in the app.

## [0.6.22] - 2026-12-08

### Added
- **Director › Short Film starts from a template.** The Story step now opens with starter briefs you fill in instead of an empty box: **Character portrait** and **Two-hander dialogue**, plus **Intimate drama (18+)** once mature content is switched on. A template fills the title, premise and creative direction — a tone, a look, sound, pacing, a six-shot ladder with framing and durations, and continuity notes — and leaves everything editable. The adult preset stays structure only: it sets the shots, the light and the pacing, and an open **Your direction** line is where you write the scene itself.

## [0.6.21] - 2026-12-07

### Added
- **Bundled workflows run on Comfy Cloud too.** Every workflow Drama Studio ships in **Generate › Local** (multiple angles, image edit, the LTX/WAN shots) now offers **Run in Comfy Cloud** under Queue, next to the local lane. It sends that workflow's own API graph, uploads the reference image to comfy.org first so `LoadImage` resolves there, and applies the seed you picked; prompts and model names stay as the workflow defines them. The outputs come back into the project like any other generation, and the button works without a local ComfyUI — a Cloud key and an active Cloud plan are what it needs. Cloud still has to have the workflow's nodes and models, so the Qwen-Edit based helpers only run there when your Cloud workspace has them.

## [0.6.20] - 2026-12-07

### Fixed
- **Install missing now installs into the ComfyUI you are actually running.** When the file was already sitting in the ComfyUI folder Drama Studio knew about, the download was skipped, the install was reported as finished, and the workflow kept saying the file was missing — because the ComfyUI you are connected to reads its models from a different folder (Comfy Desktop keeps them in its shared models folder, and a second ComfyUI copy has its own). Drama Studio now notices the skipped download, switches to the ComfyUI it found (the one that is running, or the Comfy Desktop install) and installs there, and when no such folder is known it says which two folders disagree instead of silently doing nothing.

## [0.6.19] - 2026-12-07

### Fixed
- **Install missing now works when you connected to an already running ComfyUI.** Setup that passed the first-launch screen by connecting to a running ComfyUI never stored a ComfyUI folder, and the folder is what one-click installs need: in **Settings › Workflow Setup** every **Install missing** button was disabled, so clicking it did nothing at all — the only hint was a tooltip. Workflow Setup now adopts the folder the running ComfyUI was started from (that path is saved) or a Comfy Desktop install (kept for the session, so the setup screen still owns that choice), and when no folder can be found the button turns into **Choose ComfyUI folder**, with the reason spelled out in the expanded workflow instead of staying grey.

## [0.6.18] - 2026-12-06

### Added
- **Run a workflow on Comfy Cloud.** A Comfy Cloud API key in **Settings › ComfyUI Connection** lets an imported workflow run on cloud.comfy.org instead of a ComfyUI on this machine: **Generate › My Workflows › In your ComfyUI folder** offers **Run in Comfy Cloud** after an import, the job is polled with its status and progress shown, and the images, video or audio it produces are downloaded and imported into the open project as assets. The key is stored encrypted in the main process and never read back by the window; `Test key` reports whether Comfy Cloud accepts it. Cloud needs an active Cloud plan and the same custom nodes as the graph. See `docs/COMFY_CLOUD.md`.

### Fixed
- **An imported workflow says where it actually went, and whether it can run.** The success line claimed the graph was in **My Workflows** (that list only holds graphs you saved yourself) and hid the real blockers in a trailing note. It now points at **Generate › Local**, where the import lands, and shows missing node packs or models in red when the graph cannot run yet.

## [0.6.17] - 2026-12-06

### Changed
- **The mature prompts no longer moderate your work.** With mature content on, Idea Pad and the Motion Studio adult recipe used to add taste rules ("keep it grounded", "never gratuitous", "intimacy through framing rather than explicit depiction"). Those are gone: the prompt names the audience and stops there. One line stays in both, the same one an adult production cannot ship without: nobody is a minor. The 18+ confirmation no longer lectures either — it says what the switch does and who it is for.

## [0.6.16] - 2026-12-06

### Added
- **Mature content (18+) is one opt-in switch for the whole app.** **Settings › Content** holds it, off by default, with a one-time 18+ confirmation. When it is on: CivitAI also returns mature models, LoRAs and workflows (the browser header toggle and the assistant's CivitAI tools follow the same value); Idea Pad's AI collaborator may suggest adult themes for your story; Motion Studio offers an **Adult drama (18+)** recipe that cuts from your own footage with an adults-only director briefing; and the local LTX 2.3 / WAN 2.2 workflows you can run with your own models are badged **18+** in Generate. Nothing you already have on disk is hidden when it is off, and cloud workflows stay provider-moderated. See `docs/MATURE_CONTENT.md`.

### Fixed
- **A workflow installed from CivitAI now appears in My Workflows.** Workflow files went into ComfyUI's own `user/default/workflows` folder, which nothing in Drama Studio read, so an install looked like it did nothing. **Generate › My Workflows** now lists that folder (*In your ComfyUI folder*) with a one-click **Import** that registers the workflow so it runs like any other, and the CivitAI browser offers the same import right after a workflow download. Files you already installed, or dropped in by hand, show up there too; API-format graphs are refused with a message that points at ComfyUI's "Save to Drama Studio".

## [0.6.15] - 2026-12-06

### Added
- **The AI assistant can find and install CivitAI models, LoRAs and workflows.** Ask for a model by name or by use ("MiniMax H3 motion LoRAs", "a ComfyUI workflow for WAN image-to-video") and the assistant searches CivitAI, compares versions and files, and shows the exact file, size, checksum and destination folder before anything downloads. Downloads run in the background with a progress bar over the app, resume after an interruption, are verified against CivitAI's published checksum, and never overwrite a file you already have. Mature results stay opt-in. An installed workflow can then be imported and run from its path in one step, and the same four tools work for external MCP clients.

### Fixed
- **Installing a CivitAI file that is already on disk no longer reports a failure.** The skip path referred to an undefined value, so "already exists, skipping" came back as an error instead of a success.

## [0.6.14] - 2026-12-06

### Fixed
- **Every CivitAI model type and base model is now reachable in the browser.** Only a dozen types had a filter chip, so types such as LoCon, DoRA, MotionModule or Poses could not be selected at all; a **More types…** menu now offers every type. The base-model filter suggests the whole list CivitAI reports instead of a short fixed one, so newer base models such as MiniMax H3 can be searched and filtered too.

## [0.6.13] - 2026-12-06

### Fixed
- **Updates come from this project's own releases.** The update checker asked a different GitHub repository for releases, so builds from this repository never offered their own updates. It now reads this project's releases, and the download, bug-report, security and Discover links point here as well.

## [0.6.12] - 2026-12-06

0.6.11 was tagged but its release build failed in preflight, so nothing shipped under it; everything below ships in 0.6.12.

### Added
- **CivitAI browser: find models, LoRAs and ComfyUI workflows and install them in one click.** Open it from **Generate › My Workflows** (**Browse CivitAI**) or **Settings › Workflow setup**, search or filter by type, base model, sort and period, then pick the file that fits your ComfyUI setup. Files land in the folder ComfyUI actually reads (your shared models folder when you use one), workflows go to `user/default/workflows`, and any file can be sent to a folder you choose. Every download is checked against the SHA-256 CivitAI publishes, resumes after an interruption, and moves into place only when it is complete.
- **A CivitAI token is optional and stays encrypted.** Browsing needs no account; gated or early-access downloads use your own CivitAI token from **Settings › CivitAI**, stored encrypted on this computer and never read back by the window. The **Test token** button tells you whether it works.
- **Mature content is opt-in.** The NSFW toggle in the browser and in Settings is off by default, asks once before it turns on, and always badges or blurs mature cards while it is off.

## [0.6.10] - 2026-12-05

### Fixed
- **Testing a valid Comfy.org API key no longer says it does not work.** The **Test** button asked Comfy.org a question that only a signed-in browser session can answer, so every API key looked rejected. It now checks the key the way Comfy.org accepts it.
- **The Credits counter shows your balance when you use a Comfy.org API key.** It used to stay on unknown unless you were signed in to Comfy.org in the ComfyUI tab.
- **You are told when your project could not be saved.** If saving fails (for example the drive was disconnected or is full), a warning stays at the top right until a save works again, with a **Try again** button. Closing Drama Studio asks first instead of closing without the save.
- **A save can no longer overwrite a newer one.** If you saved while an autosave was still running, the older save could finish last and undo your latest edit on disk.
- **"Stop ComfyUI & quit" can no longer close the wrong program.** After a restart, Windows can give another program the number of a ComfyUI that Drama Studio left running; Drama Studio now checks it is still ComfyUI before stopping it.

## [0.6.9] - 2026-10-20

0.6.8 was built but never published (its Mac build failed); everything below ships in 0.6.9.

### Added
- **Sponsor link in the footer.** The bottom bar now has a Sponsor link, the same page as the Sponsor button on GitHub. (Removed again in 0.6.16.)
- **Mac downloads are back.** Each release now has a Mac version for Apple Silicon and Intel. It is not signed with an Apple Developer ID yet, so open it once and then click **Open Anyway** in System Settings › Privacy & Security. Smooth motion is not available in the Mac version until it is signed.

### Fixed
- **Cancelling an export never destroys an earlier file.** Exports are finished in a temporary file and replace the old one only when complete; before, cancelling a re-export without audio left a broken file in place of the good one.
- **A crashed export no longer blocks the next one.** If the export window crashed, the video encoder kept running and kept the file locked until you restarted Drama Studio.
- **Automatic backups reach back about 50 minutes, not 5.** The 10 backup copies are now at least 5 minutes apart.
- **Closing Drama Studio no longer loses your latest edits.** It now saves the open project before the window closes. Before, changes made since the last autosave (up to 30 seconds by default) could be lost on quit.
- **Edits made while the project was saving are kept.** If you changed something during a save, it could be marked as saved without being written, and a timeline you added during a save could disappear.
- **Media with # or % in the file name plays and exports.** Clips like "Scene #1.mp4" showed as black in the preview and failed in export.
- **Captioning, upscaling and lip-sync work on long videos.** Videos are sent to ComfyUI straight from disk, so files over 2 GB no longer fail and large files no longer use double the memory.
- **Long audio no longer uses lots of memory for its waveform.** Drawing the waveform of a one-hour clip briefly used about 460 MB; it now uses a few MB, and waveforms from earlier in the session no longer pile up.
- **An AI agent can no longer restore a checkpoint from a different project.** Before, it could switch you back to the other project and drop the open project's unsaved edits.
- **On a Mac, cancelling the "ComfyUI is still running" question on quit** no longer makes the next window close quit Drama Studio.

### Security
- **The local caption engine is checked before it runs.** Drama Studio downloads it on first use and now refuses a download that is not exactly the expected file.

### Removed
- The hidden Flow AI, MoGraph and Agent workspaces, which could no longer be opened. Projects that contain Flow AI data still open normally.

## [0.6.7] - 2026-10-20

### Added
- **Report a bug from the app.** Click **Report a bug** at the top (the bug icon next to Help), describe what went wrong, and Drama Studio opens a filled-in issue on the Drama Studio GitHub page for you to submit, with your version and system info if you want. You can preview everything before it is sent. Also in Ctrl+Shift+P and Settings › Send Feedback.
- **Drama Studio updates itself.** It checks for a new version shortly after it starts and every few hours. The Windows installer and the Linux AppImage download the update in the background and install it when you restart, or the next time you quit; your project is saved first. The portable Windows app, the Linux .deb and the Mac app tell you when a new version is out and open the download page. See your version, check now, or turn off automatic downloads in **Settings › Updates**.

### Security
- **Only Drama Studio can use its own file and settings access.** Requests to read or write files, change settings or start tools are refused unless they come from Drama Studio's own window, and its windows can no longer be sent to local files or other kinds of links. Web and email links still open in your browser.
- External MCP is off by default and requires a private bearer token when enabled. The built-in Assistant remains available without the HTTP listener.
- Assistant provider keys use OS-backed encryption. Existing plaintext keys migrate atomically when the keychain is available; cloud requests fail closed while keys are locked.
- Pull requests and release preflight run the security boundary and Assistant regression suites.

### Fixed
- Assistant guidance now supports GPL open-source contributors instead of describing the app as proprietary.

## [0.6.6] - 2026-10-20

### Security
- **Codex stays locked down after updates.** When the Assistant uses your ChatGPT subscription, every Codex feature it does not need is switched off, including ones added in newer Codex versions. If Codex still tries to run a command, open a file or use another tool, the Assistant stops and tells you, and nothing is changed. Codex no longer loads your own Codex memories, skills or settings for these answers, and you stay signed in to Codex as before.

## [0.6.5] - 2026-10-20

### Added
- **The Help Center in Japanese.** With the app in Japanese, every guide, diagram and the Help search are in Japanese.
- **Drama Studio is open source.** It is free software under the GNU GPL v3. The license and credits ship with the app, and the README explains how to build it yourself and how to contribute.

### Security
- **Safer Assistant on your subscription.** When the Assistant uses your Claude or ChatGPT subscription, the tools Claude Code and Codex use to run commands, browse the web or control your computer are switched off. Each answer uses its own private scratch folder, which is deleted afterwards and is kept away from where your API keys are saved.

## [0.6.4] - 2026-10-19

### Added
- **Use your Claude or ChatGPT subscription for the Assistant.** Two new choices, **Claude (your subscription)** and **Codex (your subscription)**, use the Claude Code or Codex app already signed in on your PC, so there is no API key and requests count against the plan you pay for. Every edit is still a preview you Apply, and the app's own tools stay switched off. Answers take a few seconds longer because the app starts Claude Code or Codex for each turn.
- **Pick the Assistant's AI from the Assistant itself.** Click the model name under **Assistant** to switch between your subscription, a free local model or an API key, without opening Settings.

## [0.6.3] - 2026-10-19

### Added
- **Idea Pad Story Board.** Idea Pad now opens on a board that gives your story a shape: each column is a part of the story (Act 1, Act 2, Act 3, or your own sections such as episodes), and each row is a plotline running alongside the others (the main plot, a romance, a character's change). Beats and scenes sit in the cells, and reading left to right is the order of your story, which is also the order **Copy script** and **Send to Short Film** use. Drag cards between cells, add a beat or scene in any cell, rename, reorder or add sections and plotlines, and pick **who is in** each card from your cast, shown in a row above the board.
- The free canvas is still there as the **Relationship map**, for linking characters with "loves", "rivals" or "family".

### Changed
- **Drama Studio Companion shows all its sites.** The Companion's side panel now opens on a **Sites** tab listing all 13 supported sites, what it does on each (fills the prompt, adds references, sets the shape, how results come back) and an **Open** button. The old batch tool, which only works on Grok Imagine, is now called **Grok batch**.
- Cards from older Idea Pads wait in **Unsorted** at the top of the board until you drag them into place; nothing is lost and their old order still works until then.
- The **Three-act short** and **Micro-drama episode** templates now open as a filled-in Story Board.

## [0.6.2] - 2026-10-19

### Added
- **Idea Pad starter templates.** An empty Idea Pad offers **Three-act short** (two characters, an arc and eight beats from opening image to final image) and **Micro-drama episode** (a hook, twist and cliffhanger for a 1 to 2 minute vertical episode). Every card is yours to rename and rewrite.
- **Help › Watch** shows the video tutorials that used to be on the Discover tab. The welcome screen button is now called **Watch**.

### Changed
- **Timeline toolbar, regrouped.** Tools (Auto, Move, Trim, Razor, Slip, Slide, each with its own icon), then **Add** (Text, Shape, Captions, Music, Marker, Adjustment layer), then **Edit** (Split, Cut all, Delete), then Snap and Ripple. Everything else is in **More (…)**: add tracks, copy, paste, enable or disable, render, move by, change duration by, select ranges and the magnetic main track. Buttons show labels when the timeline is wide.
- **Top bar.** Cast, Credits, AI jobs and the ComfyUI status sit together in one status group. The Learn AI link is now quiet gold text instead of a shining button, and an open Assistant no longer competes with the active tab.
- **The ComfyUI tab is now Advanced**, at the end of the top bar, since you do not need it to make videos. The Discover tab moved into Help as **Watch**.
- **Deleting media asks what to do with the file.** The Delete Disk / Project Only switch is gone from the top of the Assets panel. Each delete confirmation now asks: **Keep the file** (the default) or **Also delete the file**. Your last answer is remembered.
- **Track headers** are wider, show the full name on hover, and use icons with tooltips: solo is a target (video) or headphones (audio), the cut target is a crosshair, and lock and mute say what they do.

## [0.6.1] - 2026-10-19

### Added
- **AI tools button on the selected clip.** Select a clip on the timeline and click its **AI tools** button for Continue from last frame, Lip-sync, Smart Replace, Translate captions and Detect beats, without hunting through the right-click menu.
- **Editing tools in the Inspector.** The quick actions at the top of the Inspector now have an **AI** row and an **Edit** row: Add mask, Create compound clip, Paste attributes, Match frame, Move by offset, and label colours. They are also in Search (Ctrl+Shift+P).
- **Prompts** button in the top bar, next to Cast, opens the prompt library.
- **Check my setup** and **Take the guided tour** at the top of the Help Center, and a **Tour** button on the welcome screen.
- **Import pack** in the Assets panel: the package button next to Import, or right-click an empty spot.

### Changed
- The Assistant folds raw tool output that a model writes into its reply behind a **details** toggle, so the chat shows only the answer.

### Fixed
- **Send Feedback** no longer shows a form that sends nothing. Until in-app feedback is ready it points you to the community chat and lets you copy your system info for a bug report.

## [0.6.0] - 2026-10-19

### Added
- **Drama Studio Companion is in the Chrome Web Store:** get it from [the Store](https://chromewebstore.google.com/detail/inkjhigflcgkaganbiepogcpcfgndfog) in Chrome or Edge. Drama Studio knows the Store version, so it connects without adding an extension ID. Generate › AI Sites and **Open in…** in the prompt library ask you to add the Companion first when no browser is connected, with an **Add to Chrome** button, and carry on by themselves once your browser connects. Settings › Browser has the same button.

### Changed
- **One version number for the app and the Companion.** Drama Studio and Drama Studio Companion now always have the same version, starting with 0.6.0, so it is easy to see which ones go together.

## [0.1.31] - 2026-10-18

### Added
- **Grok Imagine in your browser:** a job sent from Generate › AI Sites now also sets Grok's shape (16:9, 9:16, 1:1…) after the prompt and your reference files. If Grok can't take that shape, the Companion says so and you pick it yourself. You still press Generate on Grok. Needs Drama Studio Companion 0.5.1.
- **Send to Drama Studio button on Grok Imagine:** point at a picture or video Grok made and press the button in its corner; it lands in your project under AI Sites, the same as the right-click menu. Needs Drama Studio Companion 0.5.1.

### Fixed
- **Drama Studio Companion now connects to the portable version.** Chrome and Edge used to give up with "Drama Studio did not answer in time". The portable version now keeps a browser connector (about 320 MB) in its settings folder, set up once per version in a few seconds, and Settings › Browser says when it is ready or why the browser link can't work.
- **Suno:** lyrics keep their line breaks, the style box is found reliably, and a simple song switches Suno to its Simple tab first. Checked on Suno's live create page. Needs Drama Studio Companion 0.5.1.

## [0.1.30] - 2026-10-18

### Added
- **Songs on Suno.** In Generate › AI Sites, pick **Suno** under Music. **Simple** sends a song description; **Custom** sends the style of music, the lyrics and a title, and Drama Studio Companion fills each of Suno's boxes. Tick **Instrumental** for a song without vocals. You press Create on Suno, then right-click its player › **Send to Drama Studio** (or download it and drag it in). The Music popover in the timeline has **Make it on Suno instead**, which sends the style and lyrics you wrote there, including ones from the AI songwriter. Needs Drama Studio Companion 0.4.0.
- Songs (MP3, WAV, M4A) can now be sent back from the browser, not only pictures and videos.

## [0.1.29] - 2026-10-18

### Added
- **AI Sites: make images and videos on the sites you already use.** In Generate, click **AI Sites** (or press Ctrl+Shift+P and type "AI site"). Pick Google Flow, Grok Imagine, Kling AI, Runway, Hailuo AI, Luma Dream Machine, Pika, ChatGPT, Gemini, Midjourney, Ideogram or Leonardo, write the prompt (or take one from the prompt library), and tick up to eight pictures or clips as references. The site opens in your own browser with the prompt typed in and the references added; you press Generate there, then right-click the result › **Send to Drama Studio** to bring it into the project under AI Sites. It uses your own account on each site and needs no ComfyUI, so it is also offered when ComfyUI is not set up. Needs Drama Studio Companion 0.3.0.
- **Open in…** in the prompt library also lists the new sites.

## [0.1.28] - 2026-10-17

### Added
- **Bring pictures and videos back from Grok.** With Drama Studio Companion 0.2.0, right-click a picture or video on Grok and pick **Send to Drama Studio**. It is added to the open project under **AI Sites › Grok** in the Assets panel, with the prompt it was made from, and a short message says when it has arrived. If no project is open, it is added when you open one.

### Security
- Drama Studio checks that every file sent from the browser arrived whole before keeping it, and only accepts pictures and videos from a browser you allowed.

### Fixed
- Files Drama Studio adds to a project for you, such as from a pack or from the browser, show their preview straight away instead of after reopening the project.

## [0.1.27] - 2026-10-17

### Added
- **Motion Studio: let AI edit a whole video.** A new workspace at the top of the window. Pick a recipe (Talking head, Documentary montage, Music video or Social short), tick the clips, images, voice and music to use, and answer a few questions. The AI writes a scene plan for you to approve, then builds the edit: shots in order, titles, music that dips under the voice, transitions and captions, on a **new timeline** you keep editing. Your current timeline is never changed. No AI model set up? **Quick assemble** builds a first cut without one. The Review step points out problems such as too many still images or music that ends early, and **Make it tighter** or **Make it calmer** makes a new version.

## [0.1.26] - 2026-10-17

### Changed
- **The timeline now works in layers, like CapCut.** Adding text, a title, a shape or an adjustment layer at the playhead puts it on its own layer above your video, reusing a free layer or making a new one. It never cuts the video under it any more.
- **Dropping or dragging a clip onto a spot that is taken** puts it on a free layer next to that track instead of cutting the clip underneath. Hold **Ctrl** (Cmd on a Mac) while you drop or let go to overwrite the old way.
- **Layers the app made for you disappear when they become empty.** Tracks you added yourself stay.
- **Split (X) cuts the selected clip** (with its linked sound) and nothing on other layers. With nothing selected it cuts the clip on the active track. Shift+X still cuts every track.
- **The AI Assistant and connected agents** follow the same rules when they add text, shapes, adjustment layers or media, or move clips. Asking for overwrite still works.

### Added
- **Magnetic main track** (off until you turn it on): **Main track** in the timeline toolbar. Deleting or moving clips on the bottom video track closes the gaps, and clips dropped there are inserted.
- Help Center: **Layers: how clips stack, move and drop**.

## [0.1.25] - 2026-10-17

### Added
- **Send a prompt straight to an AI site.** In the prompt library, **Open in…** opens ChatGPT, Gemini, Claude, Grok, Perplexity or Manus in your browser with the prompt already filled in by Drama Studio Companion, ready for you to check and send. The prompt never goes into the web address, and each send works once, for a few minutes. Windows for now.
- **Settings › Browser.** The first time Drama Studio Companion connects, Drama Studio asks "Allow this browser to send files to Drama Studio?". Allowed browsers are listed in Settings › Browser, where you can remove them.
- **Use pack shot lists, scripts and prompts in Short Film Creation.** In the Script step, **From an imported pack…** lists the templates kept by Import pack. Pick one to preview it: a shot list (.csv or .tsv, with columns such as shot, prompt, description or duration) becomes the Shot Plan, a .fountain script becomes the screenplay, and a .txt or .md prompt becomes the screenplay or the premise. Nothing you typed is replaced until you click Use, and **Undo** puts it back.

### Security
- The browser link only answers the Companion's own extension, only while Drama Studio is open, and only after you allow the browser.

## [0.1.24] - 2026-10-17

### Added
- **Learn AI Content Generation** button at the top of the app, in gold: opens a course on making AI content in your browser (a partner link).

### Fixed
- **Generate › Text to Speech (Qwen3 TTS)** card now opens Text to Speech. It used to open Music Generation.

## [0.1.22] - 2026-10-17

### Added
- **Prompt library.** Keep and reuse prompts: ready-made ideas, loglines, outlines, shots, styles, characters, voices, music, sound effects and things to avoid; prompts from packs you import; and your own. Words in curly brackets, like {character}, are blanks you fill in each time, with names from your Cast Locker suggested. Open it from the Drama Studio menu › **Prompt library**, Ctrl+Shift+P, or **Library** above the prompt boxes in Generate and Idea Pad. Star favorites, see recently used prompts, and copy any prompt to use in ChatGPT, Gemini or Claude.
- **The AI Assistant can use your prompt library.** Ask it for prompts from the library, or to save one (it asks before saving).

## [0.1.21] - 2026-10-17

### Added
- **Import packs that creators share.** Generate › My Workflows › **Import pack…** (or drop a .zip on the app, or search "pack" with Ctrl+Shift+P) opens a review of everything in the zip before anything is kept: ComfyUI workflows with a check of the nodes and models your ComfyUI has, prompt templates and shot lists, reference images, audio, video and LUTs. Tick what you want: workflows go to My Workflows › *pack name*, media to Assets, LUTs to the LUT library, and templates are kept with the pack's read-me. **Code in a pack is never run or installed**: Chrome extensions, scripts, programs and installers are listed with a plain explanation (and, for long-video tools, where Drama Studio does the same thing built in). Hostile zips are refused: files that point outside the pack, zip bombs, and packs with too many files.
- **`.dspack` format** for creators who want to share with Drama Studio users: a zip with a manifest that gives the pack a name, author, version, license, titles and cover images. Declarative only. See docs/DSPACK_FORMAT.md.

## [0.1.20] - 2026-10-17

### Added
- **Ask the Assistant how to do things.** The Assistant (and connected AI agents) now answer how-to questions from the Help Center, so answers match the guide.
- **Free local voices and voice cloning.** New **Text to Speech (Qwen3 TTS)** in Generate › Audio speaks a line on your own GPU, no account or credits needed. Pick one of nine preset voices (with an optional delivery note such as "whispering"), or **Clone a voice** from a 3 to 30 second clip in your assets, optionally with what the clip says for a closer match. Ten languages. The audio lands in Assets › Generated › Audio. Short Film Creation can use it too: in the Voices step pick **Qwen3 TTS** and set a preset or a clone clip per character. It runs on the TTS-Audio-Suite node pack that captions already use; the voice model (Apache-2.0) downloads on the first run.

### Security
- Downloads of stock media and sound effects refuse more kinds of private network addresses.
- Subtitle files saved by AI agents always stay inside the project's renders folder.

## [0.1.18] - 2026-10-17

### Added
- **Start without ComfyUI.** No strong graphics card? The first-launch setup screen now has **Continue without ComfyUI**. Editing, captions, caption translation, subtitle files and export work right away. Features that need ComfyUI (Generate, the ComfyUI tab, music, lip-sync, masks, Topaz upscale) explain why and offer **Set up ComfyUI**, which opens setup over your project without closing it. Setup Doctor shows this as optional instead of a problem.

## [0.1.17] - 2026-10-17

### Added
- **Search every action (Ctrl+Shift+P).** One search box for everything Drama Studio can do, including actions that normally hide in right-click menus (Translate Captions, Lip-sync, Continue from last frame, Detect Beats, Smart Replace, Capture Still, Auto-duck, Generate Music) plus every workspace, panel and settings page. Each result says where the action normally lives; actions that need a selection explain what to select. Matching Help articles show up too. Open it from **Search** at the top right or the Drama Studio menu.
- **Quick actions in the Inspector.** Select a clip and the actions that fit it appear at the top of the Inspector: Translate and Save .srt for captions, Continue shot, Lip-sync and Smart Replace for video, Detect beats for music.
- **More in the Drama Studio menu:** Search actions, Help Center, What's new, Check my setup and Guided tour.
- **What's new** in the Help Center lists the latest features and where to find them.

## [0.1.16] - 2026-10-16

### Fixed
- The in-app Assistant can now save subtitle files and translate captions when asked ("translate the captions into Spanish"). Clicking **Apply** on a translation preview uses the translation it already made instead of translating again.
- Translate Captions suggests Spanish first instead of English.

## [0.1.15] - 2026-10-16

### Added
- **Subtitle files.** Save your captions as **SRT** or **WebVTT** for YouTube, Vimeo, social apps and web players. In Export › **Subtitles**, pick a format and the file is saved next to the video with the same name (it follows the In/Out range). Or right-click the captions clip › **Save Subtitles (.srt)…**, or use **Save subtitles only…** in Export.
- **Translate captions.** Right-click the captions clip › **Translate Captions…**, pick a language (20 built in, or type any other), check every line next to the original, edit what you like, and apply. Timing and style stay the same, the original is kept, and one captions clip can hold several languages you switch between. Uses your Assistant model (free with Ollama or LM Studio). Export can save one subtitle file per language.
- **Agents can do it too.** New MCP tools: `export_subtitles`, `translate_captions`, `get_caption_translation` and `set_caption_language` (preview first, one undo step per change).

## [0.1.14] - 2026-10-16

### Fixed
- The welcome screen line "Projects and media are saved to" ran its words together; the spacing is back.
- Empty preview and scene placeholders use the theme's clapperboard icon instead of an emoji.

## [0.1.13] - 2026-10-16

### Added
- **Help Center.** Click **Help** at the top right (or press **F1**) for a searchable, plain-language guide: where files are saved, local vs cloud AI, text to image, image to video, text to video, music, voices, lip-sync, sound effects, editing, captions, export, the AI Assistant and fixes for common problems. Articles include step-by-step instructions and diagrams, and some have buttons that open the right setting or start the tour. Search understands everyday wording such as "is it saved locally" or "sfx". The guide is in English for now.

### Changed
- **A more polished look.** Cleaner type, slimmer scrollbars, one consistent focus highlight on text fields, deeper dialog shadows with a soft blur behind them, a subtle finish on lime buttons, and rounded workspace tabs. Colors and themes are unchanged.
- **Brand fonts are built in.** Inter, Sora and JetBrains Mono now ship with the app, so the interface looks right offline and no longer contacts Google Fonts on start.

### Fixed
- The keyboard focus ring on buttons and sliders (shown when you move around with Tab) was never drawn. It now appears.

## [0.1.12] - 2026-10-16

### Added
- **Connect an AI agent in one paste.** Settings → Agents (MCP) has a setup prompt for Claude Code and for Codex: paste it into the agent's chat and it connects itself to Drama Studio, checks the connection and explains what it can do. A plain-language summary of agent capabilities replaces the old tool list (all tools are still one click away).

### Changed
- **Finished the rename to Drama Studio.** The MCP server is now registered as `drama-studio`, custom workflow marker titles are `DRAMA_STUDIO_*`, and ComfyUI outputs are saved as `drama_studio_*`. Workflows tagged with older marker titles and earlier MCP tool names keep working.
- **Settings move automatically.** On first launch the app moves its settings folder to `%APPDATA%\Drama Studio` (or the macOS/Linux equivalent) and carries over saved preferences such as language and panel layout. If the move is not possible, it keeps using the old folder.
- Environment variables for advanced setups now start with `DRAMA_STUDIO_` (for example `DRAMA_STUDIO_FFMPEG_PATH`, `DRAMA_STUDIO_MCP_ALLOWED_ORIGINS`).

### Security
- **Stock and sound-effect downloads stay on the public internet.** Before connecting, Drama Studio now checks every address a download's web address points to, on every redirect. A public-looking address that leads to your own computer or local network (for example ComfyUI or the agent server) is refused.
- **Your Unsplash key only goes to Unsplash.** The key is sent only to `api.unsplash.com` over https. NASA downloads only read file lists from NASA's own servers.
- **ComfyUI setup asks before it trusts a folder.** On first launch, a ComfyUI folder found on your drives is shown with its full path, and Drama Studio uses it only after you click **Use this folder**. The launcher script next to it (for example `run_nvidia_gpu.bat`) is shown too, and is only saved when you pick it, choose another file, or skip. A ComfyUI that is already running is still connected to automatically.

## [0.1.10] - 2026-10-16

### Added
- **Version badge** in the editor footer and on the Welcome screen, in the same style as the README badge. It shows the version of the build you are running (hover for the Electron, Chromium and Node versions); development runs show `-dev`.

## [0.1.8] - 2026-10-16

### Added
- **Plain-language hints for technical choices.** The New Project and New Timeline windows say what each size is good for (YouTube, Shorts/TikTok/Reels, Instagram posts, 4K, cinematic) and what each frame rate is for (film look, online video, smooth motion, PAL regions). Export settings explain the chosen format, codec, quality, encoder speed, keyframes and audio options; Generate explains resolution, frame rate, duration, seed and smoothing; captions explain the transcription models; auto-ducking explains each slider; the Inspector has info tips on Blend Mode, Track Matte and Speed.

### Fixed
- **Easier-to-read text.** A disabled "Create Project" (and every other disabled lime or blue button) no longer shows dark text on a dark button. Dimension lines under the size presets, the Inspector's smallest labels, Settings help lines and caption cue labels are larger and brighter. Grey or lime text inside a lime button now turns dark like the rest of the label, and the primary export button uses dark text on lime.
- **Sound-effects pack in Program Files installs.** When Drama Studio is installed for all users (in Program Files), the sound pack now goes to your user folder instead of failing to unpack in the read-only install folder. Portable builds and per-user installs keep it next to the app as before.

## [0.1.7] - 2026-10-16

### Added
- **ComfyUI setup on first launch.** Drama Studio finds ComfyUI wherever it is installed: a running ComfyUI, Comfy Desktop installs, the older ComfyUI Desktop app, or a ComfyUI folder anywhere on your drives (any folder name). If ComfyUI is not installed, a setup screen stays up until you install it (Download ComfyUI), locate its folder, or connect to a ComfyUI running in Docker or on another port. You only do this once.

### Security
- **Locked-down app runtime.** Installed builds can no longer be started as a plain Node.js runtime, ignore `NODE_OPTIONS` and `--inspect`, refuse a modified or unpacked app package, and encrypt their cookie store.
- **No DevTools in installed builds.** F12 and Ctrl+Shift+I only open DevTools in development; support can still enable them with `DS_ALLOW_DEVTOOLS=1`.
- **Content Security Policy.** The interface only runs Drama Studio's own scripts: injected scripts, inline handlers and `eval` are blocked. Project media, ComfyUI, stock sources and YouTube embeds work as before.
- **Sandboxed windows.** The main window, export worker and splash screen run in the Chromium sandbox explicitly.
- **No remote debugging in installed builds.** Drama Studio refuses to start with `--remote-debugging-port` or `--remote-debugging-pipe`, which would let another program control the app; support can still allow them with `DS_ALLOW_DEVTOOLS=1`.

## [0.1.5] - 2026-10-16

### Changed
- **One setup button on the Welcome screen.** The separate "Open guide" button is gone; the setup chip always shows ("Setup guide" until the setup check has run) and opens the same guide.
- **Discover is empty for now.** The bundled sample videos were removed; new Discover content will be published later.
- **Licenses in one folder.** The installed app keeps every license under `licenses/` (Electron, Chromium, FFmpeg and a generated third-party notices file) instead of loose files next to Drama Studio.exe.
- **Smaller install.** Libraries that are already bundled into the interface are no longer copied a second time into the app package, and no source maps ship.

## [0.1.4] - 2026-10-16

### Changed
- **Smaller download.** The app no longer ships about 100 MB of unused promo and test videos, source maps or a second copy of the workflow cover images. Sound-effect packs and AI models are never part of the installer: they download after install (Sound effects tab, workflow setup). Builds now fail if a pack, archive, model file, key file or any file over 25 MB slips into the package.

## [0.1.3] - 2026-10-16

### Added
- **Sound-effects pack from Cloudflare R2.** Settings › Sound effects library can now download a sound pack zip from your private R2 bucket (import the keys from a key file or type them; they are stored encrypted on this computer). The pack unpacks next to Drama Studio (beside the portable exe, or in the install folder) or any folder you choose, and then works offline. The Sound effects tab installs it with one click, with progress, pause and resume.
- **Sound effects tab:** sort by name, length or folder, **group by folder** with collapsible folders, search also matches each sound's description, and every sound is reachable with **Show more**. Drag a sound onto an audio track as before.
- **Idea Pad: import .fountain scripts** (button or drag-and-drop on the canvas): characters become character cards, scenes become linked scene cards that keep their dialogue for export, and each character is linked to the scenes they speak in.
- **Idea Pad: AI prompt.** Copy a ready-made prompt for ChatGPT, Claude or Gemini that writes a Fountain screenplay from your Idea Pad; save the reply as a .fountain file and drop it back on the canvas.
- **Idea Pad: character figures and help.** Character cards show a figure (woman, man, child, elder, group, creature or person) you pick in the inspector; every card type has an icon and a hover explanation.
- **More free stock sources.** The Stock tab adds **Unsplash** and **Pixabay** (free API keys) and **Openverse**, **Wikimedia Commons** and **NASA**, which need no key. The author and license of every imported photo or video are saved on the asset.
- **Drag files from your desktop into the Editor.** Drop videos, audio or images on a timeline track to import and place them at the drop point, on a folder in the Assets panel to import into that folder, or anywhere else in the Editor to add them to the bin. Also accepts .m4v, .m4a, .aac and .flac.
- **Auto-save interval.** Settings › Storage › Auto-save every 15 seconds, 30 seconds, 1 minute or 2 minutes (it only saves when something changed). The project is also saved when Drama Studio is minimized.
- **15 new transitions:** Iris Open, Iris Close, Diamond, Clock Wipe, Box Grow, Barn Door (both directions), Blinds (both directions), two diagonal wipes and four Slide Over directions. They render the same in preview and export.
- **14 one-click color filters** in the Inspector (Black & White, Noir, Sepia, Vintage, Warm, Cool, Teal & Orange, Vivid, Faded, Cinematic, Golden Hour, Moonlight, Pastel, Cyberpunk) with an intensity slider. They work on video, image, text and shape clips and on adjustment layers.
- MCP / Assistant: `add_transition` and `update_transition` accept every transition type (34).

### Fixed
- The Idea Pad top tab showed `topTabs.idea-pad` instead of its name.
- Files dragged from the desktop onto a folder tile in the Assets panel were silently ignored.

## [0.1.2] - 2026-10-16

### Added
- **Auto-duck music under dialogue.** Mark audio tracks as Dialogue or Music (BGM) in the Mixer or the Audio inspector, then **Auto-duck…** writes editable volume points on every music clip so it dips while people speak. Reduction, attack, hold, release and the speech threshold are adjustable (defaults -14 dB, 60 ms, 500 ms, 300 ms). Detection reads dialogue loudness (RMS) locally; nothing is uploaded and no AI or credits are used. Listen before applying; applying is one Undo step and running it again replaces the previous pass. Export uses exactly the same curve.
- **Draft → hero conform.** Generated clips are drafts until you swap them. **Inspector › Render pass › Conform…** lists the drafts on the timeline and re-renders each one with the same prompt and seed at a higher resolution, optionally with a different (full-quality) workflow. Queueing asks for confirmation first because it uses your GPU or cloud credits. **Swap** puts the finished hero renders on the timeline in one Undo step without moving any cut, trim, transition or audio.
- **Sound effects library.** A new **Sound effects** tab searches a sound catalog (fuzzy search, categories), plays previews instantly by streaming, and lets you drag a sound straight onto an audio track: it downloads while you drag and is copied into the project. Connect a catalog in **Settings › Sound effects library**, where you can also download the whole pack for offline use with pause, resume and integrity checks.
- **Idea Pad.** A new top tab for pre-production: plot characters, relationships, story arcs, episodes, beats and scenes as linked cards. The AI collaborator suggests plot twists, deepens a character's conflict or expands a beat into a scene outline (using your Assistant model). Export the linked story as a Fountain screenplay, or send it straight to Short Film. Saved with the project.
- **Import scripts.** Short Film's screenplay step imports Fountain (`.fountain`), Final Draft (`.fdx`) and plain-text scripts, including scene headings, characters, parentheticals and dual dialogue.
- **Frame chaining.** Right-click a clip › **Continue from last frame (AI)…** opens Generate with the clip's exact last frame as the next shot's first frame, so lighting and pose carry across the cut.
- **AI songwriter.** The Music popover's **Write with AI** writes a title, style tags, BPM, key and `[verse]`/`[chorus]` lyrics from a one-line scene description.
- **More music engines.** The Music popover has an **Engine** choice: ACE-Step (as before), **YuE2** songs from your lyrics (local; the YuE2 weights are licensed for non-commercial use only), **Stable Audio Open** instrumental underscore beds up to 47 seconds (local), and **MiniMax Music 3** on Comfy Cloud (beta). The cloud engine spends Comfy.org credits billed by GPU time, so the popover asks you to confirm each run before it is queued. Missing models download from the popover; these engines need ComfyUI 0.41 or later.
- **Lip-sync existing footage.** Right-click a video clip › **Lip-sync to dialogue (sync.so)…** re-syncs the mouth to a dialogue clip on the timeline. It sends only the seconds the edit uses, shows the estimated cost first (about $0.19 per second, paid in Comfy.org credits), and swaps the result in with Smart Replace as one Undo step, keeping trims, transitions and linked audio. The clip must play at normal speed. Requires a Comfy.org API key.
- MCP / Assistant tools: `set_track_mix_role`, `auto_duck_music` and `conform_draft_clips` (all preview first).
- `npm run sfx:catalog` builds a catalog (with SHA-256 checksums) from a folder of sounds for publishing to Cloudflare R2 or Hugging Face.
- `npm run exe:latest` builds a local, unsigned Windows portable exe for testing, deletes older builds in `release/` and launches the new one. Releases still go through GitHub Actions.

### Fixed
- Music popover takes now get a fresh random seed each time. Before, every take used seed 0, so generating again with the same settings gave the same music.
- Model downloads from workflow setup now go to Comfy Desktop's shared models folder (the one set in Comfy Desktop's settings) instead of the ComfyUI install folder, and models already in that folder are found. Settings › Workflow setup shows where downloads go, and the free-space check measures that drive.

### Security
- The local MCP server (`127.0.0.1:19790`) now refuses requests from web pages (any browser `Origin`), requests with a non-local `Host`, and non-JSON posts. Before, a website open in your browser could send it commands. Command-line MCP clients (Claude Code, Codex, Cursor) are unaffected.
- Assistant API keys can no longer be read or overwritten through the general settings channel; only the Assistant settings can set them.
- Workflows sent from ComfyUI are accepted only from the local ComfyUI you are connected to.

## [0.1.1] - 2026-10-16

First Drama Studio version, disconnected from the upstream Drama Studio project. The version numbering restarts here; earlier `docs/RELEASE_NOTES_0.x` files are upstream history.

### Added
- AI assistant chat panel that docks beside the editor, opened from **Assistant** in the title bar. Works with Ollama, LM Studio, Claude, OpenAI and DeepSeek; choose the backend in `Settings > Agents (MCP) > Assistant AI` and test the connection there.
- Assistant edits run through the existing tool layer: every change is previewed first, applied only when you click **Apply**, and can be undone.
- `tighten_track_gaps` tool: shortens the pauses between clips on one track (for example dialogue) in a single undo step.
- Drama Studio logo and wordmark at the top left of the window.
- Bottom bar footer with copyright (current year), app version, a community chat link and a project website link. (Both removed in 0.6.16.)
- Automatic versioning: the patch number increases on every build; `version:minor`, `version:major` and `version:set` scripts for bigger changes.
- `SETUP.md` and this changelog.

### Changed
- Workspace tabs moved from the center of the title bar to the left, next to the logo.
- Active workspace tab text on the lime accent is now charcoal.
- Repository, issues and homepage now point at the Drama Studio repository and project website.
- The Discover catalog, the macOS Whisper download and the community chat links point at Drama Studio's own repository and server.

### Removed
- In-app feedback no longer posts to the upstream project's feedback service. It asks users to share feedback in the community chat until Drama Studio has its own endpoint.
- Upstream funding link (`.github/FUNDING.yml`) and upstream social links.
