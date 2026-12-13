---
name: verify
description: Verify a Drama Studio change by running only the tests that cover the files touched (there is no npm test). Use after editing code, before committing.
---

Drama Studio has no full test suite. Verify the current change like this:

1. List changed files: `git status --porcelain` and `git diff --name-only HEAD` (plus any files named in $ARGUMENTS).
2. For each changed source file, find the tests that cover it:
   - a sibling test next to it (`foo.test.mjs`, `foo.test.js`, `foo.test.cjs`);
   - tests in `tests/` that import or name it: grep `tests/` and `src/` for the file's basename;
   - `test:*` / `check:*` scripts in `package.json` whose file list includes those tests or the area (grep `package.json` for the basename).
3. Run them:
   - `node --test <file>` for `.mjs` / `.cjs` tests;
   - `node --experimental-default-type=module --test <file>` for ESM `.test.js` files;
   - `npm run test:<area>` when a script covers the area.
   `check:*` scripts that need Electron or `--serve` only when the change touches that area.
4. Lint the changed JS/JSX files: `npx eslint <changed files>`. New errors in lines you touched must be fixed; pre-existing ones elsewhere in the file are not yours to fix unasked.
5. If `electron/main.js` or `electron/preload.js` changed, also run `node --check` on them.
6. If the change touches bundling (imports, `vite.config.js`, new dependencies), run `DS_SKIP_VERSION_BUMP=1 npm run build`. Never run a plain `npm run build` here: it bumps the version.
7. Report what ran and the result. `test:rife-interpolation` and `test:rife-hardening` failing on Windows is expected. If no test covers a changed behavior, say so and offer to add one.
