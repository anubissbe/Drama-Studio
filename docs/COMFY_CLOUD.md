# Comfy Cloud (comfy.org) execution

Every generation path in Drama Studio runs on a ComfyUI on this machine
(`127.0.0.1`). Comfy Cloud is the one exception: a workflow can be submitted to
`cloud.comfy.org`, executed there, and its outputs pulled back into the project.

## Contract

[Comfy API v2](https://docs.comfy.org/api-reference/v2/overview), base
`https://cloud.comfy.org`, auth `Authorization: Bearer <api key>`:

| Call | Purpose |
|---|---|
| `POST /api/v2/jobs` `{ workflow, extra_data? }` | submit an API-format graph; `201` + Job |
| `GET /api/v2/jobs/{id}` | poll: `status`, `progress`, `outputs[]` |
| `POST /api/v2/jobs/{id}/cancel` | stop a job |
| `GET /api/v2/assets/{id}/content` | output bytes, redirects to a signed URL |
| `POST /api/upload/image` (multipart) | input file for a `LoadImage` widget; Cloud lists it in the enum it validates against |

Statuses are `queued → running → succeeded | failed | canceled | expired`;
`failed` and `expired` carry the reason in `job.error`. A UI-format graph is
refused (`workflow_format_ui`) — v2 wants the API graph that ComfyUI produces
when you convert a workflow.

Client: `electron/comfyCloud.cjs` (`createComfyCloud`), tested in
`tests/comfyCloud.test.cjs` against a fake fetch, so the contract is checked
without touching the network.

## Credentials

| | |
|---|---|
| Setting | **Settings › ComfyUI Connection › Comfy Cloud** (`src/components/settings/ComfyCloudSettings.jsx`) |
| Stored key | `comfyCloud.keyEnc` — `safeStorage` ciphertext in `settings.json` |
| Read back? | No. `comfyCloud` is a main-only settings key (`isMainOnlySettingKey`), so `settings:get` returns `null` for it |
| Test | `GET /api/v2/jobs/0000…` — `401` means a bad key, `404` means the key works |

Running a job needs an active Comfy Cloud plan; a key alone does not grant GPU
time.

## What the app does with it

**Generate › My Workflows › In your ComfyUI folder.** Importing a workflow file
converts it through the local ComfyUI (that is ComfyUI's own frontend doing the
conversion), saves the API graph as `workflow.json` in the imported-workflow
registry, and then offers **Run in Comfy Cloud** when a key is stored. Without a
key the same spot explains where to add one.

**Generate › Local (bundled workflows).** The same lane now also serves the
workflows Drama Studio ships: open one, and **Run in Comfy Cloud** sits under
Queue once a Cloud key is stored. The app reads the bundled API graph
(`public/workflows/…`), uploads the reference image to Cloud first (Cloud
validates `LoadImage` values against the files it stored), applies the
creator's prompt (with tags), negative prompt, output size and seed the way a
local Queue does, and submits. Model names stay exactly as the workflow defines
them; when a graph has no prompt or size input, the finished message says the
creator's value was not sent. **Long Shot** (Generate › Video) passes a
`prepareGraph` step to `runBundledWorkflowInCloud` so each chained segment gets
its own prompt and length through the same `modify*Workflow` patcher a local
run uses. The planner and runner are `src/utils/longShotPlan.mjs` and
`src/utils/longShotRunner.mjs` (`npm run test:long-shot`). A **Cancel cloud
job** button stops a running job (`comfy-cloud:cancel`), and a cancelled job
reads "Comfy Cloud job cancelled." `src/utils/comfyCloudRun.mjs` holds that
graph patching, and
`src/services/comfyCloud.js` (`runBundledWorkflowInCloud`) drives it. The
button works without a local ComfyUI: it needs a key and a Cloud plan, not a
GPU on this machine.

**The run.** `src/services/comfyCloud.js` reads the stored API graph and hands it
to the main process, which submits, polls, downloads every image/video/audio
output into `<userData>/comfy-cloud-output/` and returns the saved paths. The
browser then imports those paths into the open project as assets, so the result
lands where every other generation lands. Progress is pushed over
`comfyCloud:progress`.

## Limits worth knowing

- **The API graph has to exist.** A workflow whose custom nodes are missing in
  your ComfyUI cannot be converted locally, so there is nothing to submit.
  Install the node packs first (Generate › Local › the workflow › dependencies).
- **Cloud needs the same nodes and models.** Comfy Cloud runs its own node set;
  a graph that depends on arbitrary custom nodes will fail there too, with
  Cloud's own message surfaced in the UI. The bundled multi-angle helpers use
  Qwen-Edit nodes plus a LoRA, so those have to exist on your Cloud workspace.
- **Video-conditioned graphs are shaky on Cloud** (Cloud lists uploaded videos
  for `LoadVideo` inconsistently). Image inputs work; a video input may need to
  run locally.
- **Outputs are copies.** They are downloaded once into userData and imported
  into the project; Cloud's own URLs expire, so the downloaded files are what
  the project keeps.
- Cloud's `metadata` labels are refused on Cloud today, so the app sends only
  the graph.
- The separate Comfy.org partner key (paid API nodes in a *local* ComfyUI) is
  stored the same way, as `comfyOrg.keyEnc` (`electron/comfyOrgKey.cjs`). The
  window only learns `{ hasKey }`; main adds the key as
  `extra_data.api_key_comfy_org` when it posts `/prompt` to the ComfyUI on this
  computer (loopback only). An old plain `comfyApiKeyComfyOrg` value is
  encrypted and removed on first start.
- **Downloads use Node's fetch for the redirect step.** Electron's `net.fetch`
  rejects `redirect: 'manual'` with "Redirect was cancelled", so `main.js`
  passes `downloadFetchImpl` (Node's built-in fetch, which returns the 3xx);
  if that is missing the download follows the redirect instead.
- **Keys.** Save checks the key with the Test key GET and refuses one Cloud
  rejects (401/403). A 401/403 on submit, poll, upload, cancel or download reads
  as the friendly bad-key message.

## Verification

- `node --test tests/comfyCloud.test.cjs` — key storage, auth errors, submit
  mapping (`402` credits, `422` invalid workflow), polling, output download
  including the redirect-without-the-key rule, failure reporting, timeout+cancel.
- `node --test tests/settingsKeyShield.test.cjs` — the key never comes back to
  the window and cannot be overwritten through generic settings IPC.
- `src/utils/comfyCloudRun.test.mjs` — image pointer + seed patching for a
  bundled graph, and that prompts stay untouched.
- A CDP run against the real app with a bogus key: `POST /api/upload/image`
  answered **"invalid auth token"** from `cloud.comfy.org`, so the upload route
  and its auth header are real. A finished cloud job still needs a real key.
- A CDP run against the real app: the block renders, a bogus key is stored
  encrypted and `Test key` answered **"Comfy Cloud rejected that API key."**
  from `cloud.comfy.org` — the route and auth path work. A successful job has
  not been run here: that needs a real Comfy Cloud key and plan.
