# Studio X NSFW Templates

Scene-templates voor 18+ video generatie via Comfy Cloud (Kling O3 Omni, Vidu Q2, Grok Imagine Video).

## Templates

Definities staan in `src/config/nsfwVideoTemplates.js` (scene, engine, prompt-scaffold).
Elke template is een catalog-entry in `src/config/generateWorkflowCatalog.js` en een
registry-entry in `src/config/workflowRegistry.js`; alle template-ids laden het graf van
hun engine:

| Template id | Engine | Grafiek |
|---|---|---|
| `nsfw-woman-solo` | Kling 3.0 Omni | `nsfw-kling-o3-i2v.json` |
| `nsfw-solo-squirt` | Kling 3.0 Omni | `nsfw-kling-o3-i2v.json` |
| `nsfw-pov-closeup` | Vidu Q2 Pro Fast | `nsfw-vidu-q2-i2v.json` |
| `nsfw-missionary` | Vidu Q2 Pro Fast | `nsfw-vidu-q2-i2v.json` |
| `nsfw-cowgirl` | Grok Imagine Video | `nsfw-grok-video.json` |
| `nsfw-doggystyle` | Grok Imagine Video | `nsfw-grok-video.json` |

## Gebruik

**Director (aanbevolen voor lange video's):** Generate › Director › **Adult Scene (18+)**.
Kies een scene-template, een referentie-image of lock een cast-lid, kies hoe het
openingsbeeld gemaakt wordt, optionele direction, en Long Shot (standaard 180 s,
max 300 s) chain de segments op een nieuwe timeline.
Component: `src/components/generate/NSFWEasyMode.jsx` (catalog-id `nsfw-long-scene-easy-mode`).

**Single shot:** Generate › Cloud: kies een NSFW-kaart (18+-badge; Settings › Content → Mature content aan).
1. **Startbeeld**: selecteer een referentie-image, of lock een cast-lid in de
   Cast & Wardrobe Locker — het face-anker wordt dan automatisch het startframe
   (i2v-start profiel in `src/services/comfyCastBinder.js`).
2. **Openingsbeeld**: met een cast-lock of referentiebeeld bouwt de flow het
   openingsframe met Qwen Image Edit (lokaal of op Comfy Cloud) in plaats van een
   bestaande foto te gebruiken.
3. **Prompt**: optioneel; het scene-scaffold van de template gaat altijd vooraan.
4. **3-minuten video**: kies **Long Shot** onder de workflow — chain segments tot
   300 s (max 5 min), elk segment start op het laatste frame van het vorige, en
   alles komt op de timeline voor export.

## Openingsbeeld (Qwen Image Edit)

Een scene-template animeert een startbeeld. Zonder eigen beeld begint de chain op een
stockfoto of één geïmporteerd portret, en over 37 segments drijft het gezicht steeds
verder weg van het cast-lid. Daarom maakt de flow het openingsbeeld zelf:

- **Stap 3 · Opening still** — `One opening still` (alleen het eerste frame),
  `A still per segment` (elk segment opnieuw vanaf het face-anker, geen drift) of
  `No new still` (direct vanaf het gekozen beeld).
- Het anker van het vergrendelde cast-lid is de edit-bron, de scène is de instructie,
  op de gebundelde **Image Edit**-graaf (Qwen Image Edit 2509).
  Planner en prompts: `src/utils/nsfwKeyframes.mjs`.
- Lokaal draait die graaf op je eigen model-slots: kies in Workflow Setup een
  uncensored Qwen-checkpoint of LoRA (Settings › ComfyUI → Image Edit). Comfy Cloud
  draait de officiële 2509-graaf zoals hij meekomt.
- Elk gegenereerd beeld komt als image-asset in het project en is het startframe van
  dat segment; de video-prompt blijft het volledige scene-scaffold houden.
- De beelden zijn losse runs: ze tellen niet mee in de créditschatting van de
  segmenten (het bevestigingsscherm zegt hoeveel het er zijn).

## Instellingen

- Settings › Content: Mature content aan.
- Settings › ComfyUI: Comfy Cloud API key geconfigureerd.
- Cloud runs kosten credits per segment (Kling/Vidu/Grok partner-nodes) plus per
  gegenereerd openingsbeeld.
- Lokaal: ComfyUI met de Image Edit-modellen (of je uncensored vervangers) en de
  Kling/Vidu/Grok API-node met comfy.org-sleutel.

## Toevoegen van een nieuwe template

1. Voeg een entry toe in `NSFW_VIDEO_TEMPLATES` (`src/config/nsfwVideoTemplates.js`).
2. Zet het id in `LONG_SHOT_WORKFLOW_IDS` (`src/utils/longShotPlan.mjs`) voor Long Shot.
3. Zet het id in `BUNDLED_WORKFLOW_GOALS` (`src/config/workflowGoals.mjs`).
   Registry en catalog volgen automatisch uit de template-lijst.