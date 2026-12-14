<div align="center">

<img src="public/brand/drama-studio-mark-256.png" alt="Drama Studio logo" width="96" />

# Drama Studio™

**An AI video workstation: a real timeline editor for you, a built-in AI assistant, and 100+ MCP tools for your agents.**

![Version](https://img.shields.io/badge/version-0.6.23-D5FA00?labelColor=27231B)
[![License: GPL-3.0-only](https://img.shields.io/badge/License-GPL--3.0--only-687323?labelColor=27231B)](LICENSE)
![Platforms](https://img.shields.io/badge/Platforms-Windows%20%C2%B7%20macOS%20%C2%B7%20Linux-444444)

English · [Español](docs/i18n/README.es.md) · [简体中文](docs/i18n/README.zh-CN.md) · [日本語](docs/i18n/README.ja.md) · [한국어](docs/i18n/README.ko.md) · [Português (Brasil)](docs/i18n/README.pt-BR.md) · [Français](docs/i18n/README.fr.md)

</div>

<p align="center"><img src="docs/readme/agent-editing.gif" alt="An AI agent builds a one-minute edit in Drama Studio through MCP: clips, music, titles, grades and dissolves" width="860"></p>
<p align="center"><i>One request. The agent lays out the shots, adds music, titles and dissolves — live, through Drama Studio's MCP tools, and every step can be undone.</i></p>

Drama Studio is a free, open-source (GPL-3.0) desktop video editor and AI video workstation for Windows, macOS and Linux: story planning, generation, assets, timeline editing, captions, sound, effects and export in one project-based app.

Editing, captions, subtitles, export, the AI Assistant and the MCP tools work without ComfyUI. On-device image, video and voice generation runs through a local [ComfyUI](https://github.com/comfyanonymous/ComfyUI); without it you can still make media on AI sites you already pay for, through **Drama Studio Companion**.

<p align="center">
  <img src="docs/readme/editor-timeline.png" alt="Drama Studio editor with project assets, preview, title, grade, picture and music tracks, and the Inspector's color wheels" />
</p>

## What It Is For

- Music videos, UGC ads, business ads and short films, each as an editable shot plan you can redo shot by shot.
- Curated local and cloud workflows, plus your own ComfyUI graphs, from one Generate workspace.
- Models, LoRAs and ComfyUI workflows from CivitAI, installed where ComfyUI reads them.
- A real editor underneath: tracks, transitions, effects, captions, proxies and export.

For generation, Drama Studio is not a replacement for ComfyUI. It is the production layer around it: plan the work, send jobs to ComfyUI, collect the outputs, finish the edit.

## Download

Packaged builds live on the [releases page](https://github.com/anubissbe/Drama-Studio/releases): `Windows Installer`, `Windows Portable`, `Mac (Apple Silicon)`, `Mac (Intel)`, `Linux AppImage` and `Linux deb`. If your platform has no build yet, [build it from source](#build-from-source).

Installed copies update themselves; choose how in **Settings › Updates** (the portable app, the `.deb` and the Mac app tell you instead). The Mac builds are not notarized yet: drag the app to Applications, open it once, then allow it in **System Settings › Privacy & Security › Open Anyway**.

## Main Features

### Generate

Built-in local workflows, cloud and partner workflows (Nano Banana 2, GPT Image 2, Seedance, Kling) and your own ComfyUI API graphs, with a Featured / My Workflows / Templates browser, Local and Cloud filters, setup checks for missing nodes and models, and the official ComfyUI template catalog in the embedded **Advanced** editor.

<p align="center">
  <img src="docs/readme/generate-featured.png" alt="Drama Studio Generate browser with Featured workflows, Local and Cloud filters, and the dependency checker" />
</p>

### Create

Guided creators on the Director Mode engine: **Music Video Creation** (song, lyric timing, cast and a director script become keyframes, shots and a timeline), **UGC Creator**, **Business Ad Creator**, and **Short Film Creation** (beta).

### Idea Pad, Motion Studio and Music Video

- **Idea Pad** is pre-production: a **Story Board** with acts as columns and plotlines as rows, a relationship map, starter templates, and AI help with twists. Export a Fountain screenplay or send the story to Short Film.
- **Motion Studio** edits a whole video from a recipe (talking head, documentary montage, music video, social short): you approve the AI's scene plan and it builds an editable timeline.
- **Music Video Creation** covers song import, lyric timing from ASR or pasted lyrics, cast and character sheets, per-shot keyframe and video routes (built-in or custom), and timeline assembly.

### Timeline Editor

Multi-track video and audio with trimming, moving, snapping, ripple/roll/slip/slide edits, 15+ transitions, one-click colour filters, text, shape and adjustment layers, keyframes, GLSL effects, proxies and cache, an Inspector, and an export panel with render presets and PNG sequences.

### Sound, Captions and Export

- **Sound:** a searchable effects library with instant preview and drag-to-track, auto-duck under dialogue, volume envelopes and EQ, AI songwriting and music engines, plus Suno through the Companion.
- **Captions:** timeline-aware transcription, style presets, SRT and WebVTT files, and translation into 20+ languages with the same timing and style.
- **Export:** practical presets, hardware acceleration where available, numbered image sequences and a render queue.

### Stock and AI Sites

The **Stock** tab imports from Pexels, Unsplash and Pixabay (free keys) and from Openverse, Wikimedia Commons and NASA (no key), keeping the author and license on every asset. **AI Sites** fills in sites you already use (Google Flow, Grok Imagine, Kling, Runway, ChatGPT, Midjourney, Suno) in your own browser through the Companion — you press Generate there and send results back.

### CivitAI

**Generate › My Workflows › Browse CivitAI** searches models, LoRAs, checkpoints, upscalers, motion modules and ready-made ComfyUI workflows, and installs the file you pick where ComfyUI reads it (`user/default/workflows` for workflows). Downloads are checked against the SHA-256 CivitAI publishes, resume after an interruption and never overwrite a file. Browsing needs no account; gated or early-access files use your own token from `Settings > CivitAI`, encrypted on this computer. Mature content is opt-in, and the filters reach every model type and base model CivitAI reports.

### ComfyUI Integration

Talks to a local ComfyUI (default `http://127.0.0.1:8188`, custom ports in Settings), can launch a configured Windows or macOS install, embeds the node editor as the **Advanced** tab, and shows your Comfy.org credits when available. Only loopback endpoints are supported.

### AI Assistant

Click **Assistant** in the title bar and ask for edits in plain language ("Tighten all pauses between dialogue on Track 1"). Run it on a local Ollama or LM Studio model, on your Claude or ChatGPT plan through Claude Code or Codex, or on a cloud API key that stays on this computer. Every change is a preview you **Apply**, applied edits can be undone, and how-to questions are answered from the Help Center. Ask it for a LoRA, checkpoint or workflow and it searches CivitAI, then shows the file, size, checksum and folder before downloading.

### AI Agents (MCP)

A local MCP server with 100+ tools at `http://127.0.0.1:19790/mcp` for Codex, Claude Code and Cursor-compatible clients — off by default, loopback-only and token-authenticated ([setup guide](docs/MCP.md#quick-start)). Agents inspect the project, review frames, preview edits, queue approved generation, install ComfyUI dependencies, fetch CivitAI models and workflows, and start exports. Write tools preview first, timeline edits join the undo stack, and filesystem work needs explicit approval.

### Drama Studio Companion

The Chrome and Edge extension ([Chrome Web Store](https://chromewebstore.google.com/detail/inkjhigflcgkaganbiepogcpcfgndfog)) that fills in AI sites and sends results back with **Send to Drama Studio**. It always carries the same version number as the app; source in [`extensions/companion`](extensions/companion).

## Custom Workflows

Custom workflows are one of the main reasons Drama Studio exists. Import a starter graph or your own API JSON, keep the Drama Studio endpoint nodes — `DRAMA_STUDIO_INPUT_IMAGE`, `_PROMPT`, `_SEED`, `_WIDTH`, `_HEIGHT`, `_FPS`, `_DURATION`, `_AUDIO`, `_OUTPUT_IMAGE`, `_OUTPUT_VIDEO` — and Drama Studio injects those values; a setting with no endpoint stays under the graph's control. Readable titles work too, and older `COMFYSTUDIO_*` markers are still recognised. Send a graph back with the Drama Studio Bridge or import the JSON by hand.

Packs other creators share (`.zip` or `.dspack`) come in through the Assets panel or **Generate › My Workflows › Import pack…**, after showing you everything inside. Code in a pack is never run.

## Mature Content

Every adult feature sits behind one opt-in switch, **Settings › Content**, off by
default with a one-time 18+ confirmation: CivitAI mature results, Idea Pad's AI
suggestions, the Motion Studio **Adult drama (18+)** recipe, and the 18+ badges on
local workflows in Generate. Drama Studio never generates adult material by
itself; generation stays in ComfyUI with your own models. Details in
[docs/MATURE_CONTENT.md](docs/MATURE_CONTENT.md).

## Requirements

- **Operating system:** Windows 10 or 11 (x64), macOS 13 Ventura or newer (Intel or Apple Silicon), or Linux x64. Drama Studio runs on Electron 44, which no longer supports macOS 12 or older, 32-bit Windows or 32-bit ARM Linux.
- **Editing, captions, export, the Assistant, MCP:** no ComfyUI and no account needed. Allow disk space for assets, cache and exports.
- **Generation:** a separately installed local ComfyUI on the same machine with compatible hardware, models and custom nodes; heavy video workflows may want 24 GB+ VRAM, and partner-node workflows need Comfy.org credentials.
- **Optional:** free keys for the stock sources, an ElevenLabs key for cloud voices, a cloud or local LLM for the Assistant, and Chrome or Edge for the Companion.

## Build From Source

Node.js 22+ and npm for the app (the Companion needs Node 24 and npm 11), on Windows, macOS or Linux — packaging runs on its own platform. FFmpeg and FFprobe come from npm packages, and smooth motion (RIFE) is built in CI ([docs/RIFE_RUNTIME.md](docs/RIFE_RUNTIME.md)).

```bash
git clone https://github.com/anubissbe/Drama-Studio.git
cd Drama-Studio
npm ci                 # or: npm install
npm run electron:dev   # Vite on 127.0.0.1:5173 + Electron
npm run exe:latest     # local Windows test exe in release/
```

`npm run electron:build:win|mac|linux` make the platform packages, and every build bumps the patch version (set `DS_SKIP_VERSION_BUMP=1` to skip). Official releases are built by GitHub Actions ([docs/RELEASE_PROCESS.md](docs/RELEASE_PROCESS.md)). Tests are focused Node scripts: run `npm run` to list them, then e.g. `npm run test:chat-panel` or `npm run test:civitai`. More in [SETUP.md](SETUP.md).

## Versioning

Versions are `major.minor.patch`, bumped by `scripts/bump-version.cjs` on every build; use `npm run version:minor` or `version:major` for bigger releases. Notes under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) move under the new version, and the Companion always carries the same number (`npm run check:versions`).

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) first. Every change goes through a pull request approved by a human maintainer (nothing is pushed straight to `main`), AI-assisted code is declared in the PR and passes security and logic review, and the tests and builds for what you touched must pass. Report security problems privately as described in [SECURITY.md](SECURITY.md).

## License

Drama Studio is free software under the **GNU General Public License v3.0 only** (`GPL-3.0-only`). The full text is in [LICENSE](LICENSE), and copyright and attribution notices are in [NOTICE](NOTICE).

Drama Studio is a fork of Velorn (formerly ComfyStudio), Copyright (C) 2026 Velorn contributors, which is also licensed under GPL-3.0. Its copyright notices are retained as the license requires, and code that first appeared in its earlier MIT-licensed releases keeps its MIT notice in [NOTICE](NOTICE).
