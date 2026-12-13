# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

@AGENTS.md

## Commands

- Dev: `npm run electron:dev` (Vite on `127.0.0.1:5173` + Electron). `npm run dev` is renderer-only.
- Build: `DS_SKIP_VERSION_BUMP=1 npm run build`. Plain `npm run build` (and every `electron:build*` / `electron:pack`) runs `prebuild`, which bumps the patch version and rewrites `package.json`, the lockfile, README badge, CHANGELOG and the Companion version files. Only bump on purpose (releases).
- There is no `npm test` and no full suite. Tests are plain `node --test`:
  - single file: `node --test ./tests/foo.test.cjs` or `node --test ./src/utils/foo.test.mjs`
  - ESM `.test.js` files: `node --experimental-default-type=module --test path/to/file.test.js`
  - area suites: the `test:*` scripts in `package.json` (`npm run` lists them)
- Verify a change by running only the tests that cover the touched area (`/verify`), plus `node --check electron/main.js` / `node --check electron/preload.js` when those change.
- `test:rife-interpolation` and `test:rife-hardening` fail on Windows (POSIX permission assertions). That is expected, not a regression.
- Large-chunk and mixed dynamic/static import warnings from `vite build` are expected.
- `npm run check:versions` checks the app and `extensions/companion` versions match.

## Code

- Plain JavaScript/JSX, no TypeScript (except `extensions/companion`, a separate WXT project with its own eslint/prettier/vitest; run `npm run check` inside it).
- No `"type"` in `package.json`: module format follows the extension. `electron/main.js` and `preload.js` are CommonJS; `electron/` mixes `.js`/`.cjs`/`.mjs`; the renderer is ESM via Vite. `@` aliases `./src`.
- Lint: `npx eslint <files>` on what you touched (`eslint.config.mjs`; correctness rules only). `npm run lint:errors` has a known baseline of ~57 pre-existing errors (mostly `react-hooks/rules-of-hooks` in `VideoLayerRenderer.jsx`); don't add new ones. No formatter: match the surrounding file (2-space indent, most renderer files without semicolons).
- Renderer has no Node access. New privileged work = a narrow `ipcMain.handle` in `electron/main.js` exposed through `window.electronAPI` in `electron/preload.js`. Secrets stay in main (`safeStorage`); the renderer only sees flags.
- Renderer tests live next to their source as `*.test.mjs`; main-process and cross-cutting tests live in `tests/`. Bug fixes come with a test that fails without the fix.
- Windows: keep `.bat`/`.cmd` CRLF; use `127.0.0.1`, not `localhost` (can resolve to `::1` only).

## Git and releases

- The owner works directly on `main`. Commit there; push only when asked. Never discard a dirty checkout; use a separate worktree instead.
- Commit style: imperative summary ≤ ~72 chars, optional area prefix (`Captions: ...`), `Fixes #123` when relevant.
- Releases follow `docs/AI_RELEASE_HANDOFF.md` (`/release`). Never run `Release Drama Studio.bat` or publish a draft release unasked: auto-update ships it to every installed copy. Don't suggest manual Mac builds.
- `.mcp.json`'s `drama-studio` server only connects while the app runs with `DRAMA_STUDIO_MCP_ENABLED=1` and `DRAMA_STUDIO_MCP_TOKEN` set; ECONNREFUSED otherwise is normal.
