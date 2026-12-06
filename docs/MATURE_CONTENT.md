# Mature content (18+)

One opt-in switch governs every place Drama Studio can offer adult material:
the CivitAI browser, the assistant's CivitAI tools, Idea Pad's AI suggestions,
Motion Studio's adult recipe, and the 18+ badges in Generate. It is **off by
default** and asks for an 18+ confirmation once per machine.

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

## Rules the code holds itself to

- Off is the default everywhere; no surface may flip it silently.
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
- `npm run test:i18n` — every new key exists in English and Japanese.
- `npx vite build`.
