# Mature content (18+)

One opt-in switch governs every place Studio X can offer adult material:
the CivitAI browser, the assistant's CivitAI tools, Idea Pad's AI suggestions,
Motion Studio's adult recipe, and the 18+ badges in Generate. It is **on by
default** in this adult-first build, so nothing asks for confirmation before an
18+ surface works; the claim is still recorded once per machine for surfaces
that check it, and turning it off sticks.

## Where it lives

| | |
|---|---|
| Setting | **Settings › Content** (`src/components/settings/ContentSettings.jsx`) |
| Stored key | `civitaiNsfw` in `settings.json` — the preference that predates this switch, kept so the browser, the MCP tools and the editors can never disagree (`src/services/matureContent.js`) |
| 18+ confirmation | `localStorage['drama-studio-civitai-nsfw-confirmed']`, set once |
| React state | `src/stores/matureContentStore.js` + `src/hooks/useMatureContent.js`; every write dispatches `drama-studio-mature-content-changed`, so all open surfaces follow one toggle |
| CivitAI browser header | The NSFW toggle there is the same setting, and its confirm dialog still runs the first time it is turned on from the browser |

`src/services/civitai.js` re-exports the shared helpers under its old names
(`readCivitaiNsfwSetting` and friends) so existing callers and tests keep
working; there is one implementation, in `matureContent.js`.

## What it changes, surface by surface

**CivitAI browser and tools.** Off: only general-audience results, and mature
cards are badged or blurred. On: `nsfw: true` is sent on search, and
`search_civitai` / `get_civitai_model` / `install_civitai_model` accept mature
results. The user's own CivitAI account settings and region still filter on top
of this. Nothing is deleted or hidden locally when it is turned off.

**Idea Pad.** `buildIdeaAiPrompt(action, input, focusId, { mature })`
(`src/utils/ideaPad.mjs`) carries one audience line into every AI request: write
for a general audience when off, write for adults when on (`IDEA_AI_CONTENT_RULES`).
There are no taste rules in the on state — no "keep it grounded", no "nothing
gratuitous" — only the audience and the one limit below. The "AI collaborator"
block in the Inspector states which rule is in force
(`data-testid="idea-pad-mature-hint"`).

**Motion Studio.** `RECIPES` in `src/utils/motion/contracts.mjs` carries one
adult recipe, `adult-drama` ("Adult drama (18+)"): slower pace, dissolves, close
framing, titles only when asked. `recipesForContent({ mature })` decides what
the picker shows, `MATURE_RECIPE_IDS` lists the gated ones. Its director prompt
is a plain creative brief — pace, framing, dissolves, music, title only when
asked — and works from footage already in the project. A production created while
the setting was on keeps working after it is turned off: the recipe stays
resolvable through `RECIPE_BY_ID`, only the picker stops offering it, and the
picker then shows `data-testid="motion-adult-locked"` instead.

**Generate.** Local workflows that people run with their own CivitAI checkpoints
and LoRAs (`mature: true` in `src/config/generateWorkflowCatalog.js`: the LTX 2.3
and WAN 2.2 image-/text-to-video graphs) get an **18+** badge
(`WorkflowCard.jsx`, `showMature`) while the setting is on, and the browser
carries one line explaining the state (`data-testid="generate-mature-hint"`).
Cloud workflows stay provider-moderated and are not marked. Mature models
themselves arrive through the CivitAI browser; Generate only badges what runs
locally.

The one exception is the Studio X scene templates (Generate › Director ›
**Adult Scene (18+)** and the `nsfw-*` cards): they are built for adult work and
keep their 18+ badge regardless of the switch, because every one of them is a
scene preset. They run on Comfy Cloud *and* locally, and the opening still is
built with Qwen Image Edit from the locked cast face instead of a stock photo
(`src/utils/nsfwKeyframes.mjs`); on the local route that graph uses the user's
own model slots, so an uncensored Qwen checkpoint or LoRA applies there.

## Rules the code holds itself to

- Off is the default only for a build that says so; here it is on from the
  start, and a stored value always wins.
- One confirmation per machine, never a per-screen nag.
- Turning it off hides nothing the user already has on disk.
- Nothing in the app generates adult material by itself: Idea Pad text and
  Motion Studio edits use the user's own footage, and generation stays in
  ComfyUI with the user's own models.
- **No editorial moderation.** With the switch on, the prompts do not police
  taste: they name the audience and stop there. There is no "keep it tasteful",
  no "nothing explicit", no suggested framing choices presented as rules.
- **One hard limit, everywhere an adult prompt is built:** nobody is a minor.
  That line stays in `IDEA_AI_CONTENT_RULES.mature` and in the Motion Studio
  director briefing.

## Verification

- `npm run test:mature-content` — the shared setting (storage, event,
  confirmation), the Motion recipe gate, and the Idea Pad audience rules.
- `npm run test:nsfw-flows` — the scene templates, the opening-still planner and
  prompts, and the Long Shot keyframe hand-off.
- `npm run test:i18n` — every new key exists in English and Japanese.
- `npx vite build`.

## Which Qwen makes the opening still

The Adult Scene flow builds its own opening frame. Two models are offered for it
and the choice matters for adult work:

| Model | Where | Adult behaviour |
|---|---|---|
| Qwen Image Edit 2509 | Cloud on a plain open-weights graph, or fully local | Takes explicit scenes. Local runs use the Image Edit model slots, so an uncensored Qwen checkpoint or LoRA applies. |
| Qwen Image 3.0 | Cloud only, through Comfy's API node (`image-edit-api`) | Newest model and nothing to install, but hosted: it rejects some adult stills with "rejected by the model's content policy". |

3.0 stays an opt-in for that reason; a still it refuses is retried with 2509 so
the run never stops on it. The four video engines have the same problem on the
segment itself and are handled the same way: a segment one provider refuses on
content moderation is retried on the next engine (Kling → Vidu → Grok).

### Own checkpoints on Comfy Cloud

Comfy Cloud imports models from CivitAI and Hugging Face links (left sidebar →
Model Library → Import). Needs a Creator plan or higher, `.safetensors` only,
no chunked files, private to your account. Imported models land in the account
library and can be picked in step 3 of the Adult Scene flow, which points the
still at that file and drops the 2509 Lightning LoRA (20 steps, CFG 4.5).

Worth knowing: a different image model does **not** fix the video engines. A
still that Kling, Vidu and Grok all refuse stays refused whichever Qwen made it
— those three moderate the picture, not the graph. Uncensored *video* means a
local ComfyUI with Wan 2.2 or LTX, where nothing is checked.

### Storyboard versus one take

Adult Scene step 5 builds a shot list: a wide that places the bodies, mediums
and details that carry the action, a close on the face, a wide to settle. Each
shot gets its own still from the cast face and its own video, so the result is
cut rather than one long take. Every engine call stays cheaper to replace: a
refused shot costs one still and one segment, not the whole render.

Without a board the chain keeps working as before, one continuous take with the
still only on the first segment.

### What actually gets through moderation (measured)

The partner engines audit the *picture*, not the prompt. Runs with a park
prompt, a six-word prompt and a full scene prompt were all refused as long as
the start picture was nude: Kling answered "failure to pass the risk control
system", Vidu `AuditSubmitIllegal (blocked: text 1, image 1)`. The same run with
the still dressed in lingerie — the tame switch's default — went through on
Kling on the first try, with the full explicit scene still in the video prompt.

So: keep the tame switch on for cloud runs. An explicit still is a coin flip;
a clothed one is not.

### The Local route

Cloud partners are convenient, but they moderate. The Local route runs the same
scenes on Wan 2.2 image-to-video through the ComfyUI on this computer: nothing
is checked, nothing is billed, and the tame-still switch is not needed. Every
Adult template maps to `wan22-i2v`; the route's setup panel lists the six model
files it needs and installs them.

Two things to know before switching:

- Cost is time. The Quality switch defaults to Draft (832 × 480, minutes per
  shot); Final renders up to 1280 × 720 and costs several times longer. Use
  Final only for the take that leaves the app. The choice is stored with the
  project, so a project that only builds drafts never starts on Final by
  accident; a project without a stored choice starts on Draft.
- The opening still is built by the local Qwen Image Edit graph, so the Qwen
  models have to be installed as well. Without them the segment has no start
  picture and the card says so.

### Scenario starters in Short Film

Director › Short Film › step 1 offers the six scenarios (Woman Solo, Solo
Squirt, POV Close-Up, Missionary, Cowgirl, Doggy Style) next to the clean
templates while mature content is on. A starter fills the premise with its
scene and the direction with tone, look, sound, a six-shot ladder and
continuity, so the same scenario can run through the whole film pipeline when a
single chain is not long enough. The last line stays open for your own
direction; runtime, aspect ratio and resolution are yours.

