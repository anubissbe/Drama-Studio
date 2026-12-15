# Studio X — release build rapport

Datum: 2026-12-14
App-versie: 0.6.40
App-root: `C:\Users\bertc\OneDrive\Documenten\Drama-Studio`

## Productiebuild (officiële RIFE-runtime, volledige validatie)

Gebouwd met `npx electron-builder --win --x64`, **zonder** enige skip-variabele.
De RIFE-poort in `beforePack` (`scripts/runtime-package-gate.cjs`) en
`electron/rifeRuntime.js` heeft volledig gedraaid en is geslaagd.

| Artefact | Pad | Grootte | SHA-256 |
|---|---|---|---|
| Installer (NSIS) | `release\Studio-X-0.6.40-windows-installer-x64.exe` | 217.461.351 B | `2da5c9885a08db73d5a3d0c758a69e45197a5ac5cb0761cd22fa37ae801e01b9` |
| Portable | `release\Studio-X-0.6.40-windows-portable-x64.exe` | 217.118.147 B | `dfd2ca37900884046590aeaa46940907d73b1779e2ab5b96d77f2e54113f1777` |
| Blockmap | `release\Studio-X-0.6.40-windows-installer-x64.exe.blockmap` | 228.151 B | — |
| Unpacked app | `release\win-unpacked\Studio X.exe` | — | ProductName `Studio X`, FileVersion `0.6.40` |

Bundled RIFE-runtime in het pakket: `release\win-unpacked\resources\bin\rife\`
- `rife-ncnn-vulkan.exe` (6.3 MB), `rife-v4.6/flownet.bin` (10.1 MB), `flownet.param`
- `PROVENANCE.json` + 5 licentiebestanden
- Zelf-test van de binary: `rife-ncnn-vulkan.exe -h` → exit 0
- App-validator op het gepackagede pad: `validateRifeRuntime(...)` → **OK**

## Testbuild (RIFE-validatie overgeslagen)

Gebouwd met `DS_SKIP_RIFE=1`, alleen voor UI/flow-tests. **Niet** gebruiken als release.

| Artefact | Pad | SHA-256 |
|---|---|---|
| Installer | `release\testbuild-skip-rife\TESTBUILD-skiprife-Studio-X-0.6.40-windows-installer-x64.exe` | `0dfe70ac0f50d827df2a197a104e12e1d59fadae347e1cb40bd62a9f268d19a5` |
| Portable | `release\testbuild-skip-rife\TESTBUILD-skiprife-Studio-X-0.6.40-windows-portable-x64.exe` | `d38ff30d983a446b81722bba2c22383c590e04476c6df457cd9c72a6cbedd02b` |

De skip-guards zijn daarna uit de broncode verwijderd; de repo staat weer op
"altijd valideren".

## RIFE-runtime bouwketen (nieuw opgezet op deze machine)

| Onderdeel | Locatie / versie |
|---|---|
| CMake | `C:\Program Files\CMake\bin\cmake.exe` (was niet in PATH) |
| MSVC | VS Build Tools 2022 17.14.46, MSVC 19.44.35230 (via winget) |
| Ninja | 1.13.2, `%LOCALAPPDATA%\Microsoft\WinGet\Packages\Ninja-build.Ninja_...` |
| Vulkan headers | Khronos `Vulkan-Headers` tag `vulkan-sdk-1.4.335.0` |
| Vulkan import-lib | zelf gegenereerd: `build\vulkan-sdk\vulkan-1.lib` (722 exports uit de headers) |
| Runtime stage | `build\rife-runtime\win-x64\rife` |
| Verify | `python scripts/rife-runtime/build.py verify build\rife-runtime\win-x64\rife` → "Verified win-x64 RIFE runtime: 8 hashed payload files" |

Helper-scripts in de repo-root: `build-rife.bat` (build/rebuild) en `verify-rife.bat` (verify).

## Inhoudelijke Studio X-wijzigingen in deze build

- `productName` = `Studio X`, appId `com.studiox.app`, artefactnamen `Studio-X-*`
- `APP_NAME` = `Studio X` in `src/config/projectInfo.js`
- Mature content standaard aan (`src/services/matureContent.js`), 18+-gate verwijderd
- NSFW-templates in het pakket: `app.asar/dist/workflows/nsfw/` (README + 2 workflows)
- Keys in `.studio-x-config/` (CivitAI, Comfy Cloud)

## Openstaande punten

1. Code signing is niet geconfigureerd — Windows SmartScreen zal waarschuwen.
2. Cosmetisch: de RIFE-CLI helptekst zegt nog "Drama Studio secure build"
   (string zit in de build-patch van `scripts/rife-runtime/build.py`; aanpassen
   vereist een RIFE-herbouw van ±5 min zodat de provenance weer klopt).
3. End-to-end UI-test (splash, Settings › Mature content, Generate › NSFW-template,
   CivitAI-browser, Comfy Cloud job) is nog niet interactief uitgevoerd.
4. Branding-assets zijn placeholders.
