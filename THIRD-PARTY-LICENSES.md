# Third-Party Licenses & Notices

> AGPL §4/§5 require that conveyed binaries carry the appropriate notices. This file has two parts:
> **(A)** the Rust dependency tree (auto-generated), and **(B)** components the cargo tooling **cannot
> see** and that must be **hand-maintained**. Part B is the load-bearing part — a paper-clean
> `cargo deny` gives false confidence about the vendored/native pieces.

## A. Rust dependency tree (auto-generated)

Generate the Part-A notice with **`just licenses`** (runs `cargo about generate` against the committed
[`about.toml`](about.toml)) and bundle the output into the installer payload at release:

```
just licenses               # writes THIRD-PARTY-RUST.html via cargo-about + about.toml
```

**Audit verdict:** the tree is **clean for AGPL-3.0 distribution** — `cargo deny --all-features check
bans licenses sources` passes on a real toolchain (`bans ok, licenses ok, sources ok`); every dependency
is permissive or AGPL-compatible (MIT, Apache-2.0, Apache-2.0-WITH-LLVM-exception, BSD, ISC, Zlib,
Unicode, MPL-2.0, CC0, BSL-1.0). No SSPL / BUSL / Commons-Clause / CC-BY-NC present. **Status — done:**
the `deny.toml` license gate is **now a required PR check** (`continue-on-error` removed from the
cargo-deny job in `supply-chain.yml`). cargo-deny v2 has **no `deny` list** — the allow-list is
exhaustive, so SSPL / BUSL / Commons-Clause / CC-BY-NC fail **by omission**; no explicit denials are
needed or possible. *Optional hygiene:* trim the three currently-unused allow entries (`AGPL-3.0`,
`BSL-1.0`, `Unicode-DFS-2016`), which cargo-deny reports as unmatched.

## B. Components cargo tooling cannot see (HAND-MAINTAINED)

| Component | What | License taken | Notes / action |
|---|---|---|---|
| **JUCE 8.0.17** | C++ plugin host backend (`oj-hosting`'s `juce` feature, in `oj-plughost`), fetched by CMake at tag `8.0.17-security`, commit `dabd5ad13cd869cba41046947fffc8e5ce5cd662` (`core/oj-hosting/cpp/CMakeLists.txt`); not a crate. Copyright (c) Raw Material Software Limited. | **AGPLv3**, elected. JUCE's `LICENSE.md`: "The JUCE Framework modules are dual-licensed under the AGPLv3 and the commercial JUCE licence." | Compatible with OpenJammer's AGPL-3.0-only, so no commercial JUCE seat is needed. JUCE's code takes no part in the OpenJammer Plugin Exception, which only the OpenJammer copyright holders can grant for their own code. Its source is the pinned tag above (AGPL §6 Corresponding Source for the installers that link it). |
| **Steinberg VST3 SDK** (as bundled in JUCE 8.0.17, `modules/juce_audio_processors_headless/format_types/VST3_SDK`, with two small JUCE modifications its `JUCE_README.md` names) | VST3 hosting, compiled into the JUCE host | **MIT**. `LICENSE.txt`: "MIT License / Copyright (c) 2025, Steinberg Media Technologies GmbH" (JUCE bundles the MIT SDK from 8.0.11 on; before, it was Steinberg's proprietary licence or GPLv3) | MIT requires its copyright and permission notice in all copies: that `LICENSE.txt` ships as `licenses/JUCE/VST3_SDK-LICENSE.txt` (see the note below the table). The "VST" name and logo are Steinberg trademarks; using them is optional and, if used, follows the Steinberg VST Usage Guidelines in the SDK. The build refuses JUCE older than 8.0.12, and the installer workflows never set `VST3_SDK_DIR` (a local SDK would replace the MIT one). |
| **Libraries JUCE compiles into its host** | Found in the Linux build of `libojhost_juce.a` (JUCE 8.0.17): FLAC, Ogg Vorbis (`juce_audio_formats`); libpng, the IJG JPEG library, HarfBuzz, SheenBidi (`juce_graphics`); zlib (`juce_core`) | FLAC: BSD (`codecs/flac/Flac Licence.txt`); Ogg Vorbis: BSD (`codecs/oggvorbis/Ogg Vorbis Licence.txt`); libpng: PNG Reference Library License v2 (`image_formats/pnglib/LICENSE`); jpeglib: Independent JPEG Group licence (`image_formats/jpglib/README`); HarfBuzz: "Old MIT" (`fonts/harfbuzz/COPYING`); SheenBidi: Apache-2.0 (`unicode/sheenbidi/LICENSE`); zlib: zlib (`zip/zlib/README`, its notice also in `zip/zlib/LICENSE`, which is the one shipped); paths under the JUCE tree's `modules/`, as JUCE's `LICENSE.md` lists them, plus libvorbis's own `codecs/oggvorbis/libvorbis-1.3.7/COPYING` | Each asks for its copyright notice and licence text with binary copies (the IJG README: "this copyright and no-warranty notice" must be included; Apache-2.0 also wants its NOTICE, if any). Not compiled in: JUCE's AudioUnitSDK, AAX, ASIO, Oboe, LV2, GLEW, CHOC/QuickJS, Box2D (their modules or switches are off; AU is hosted through Apple's system frameworks). Checked on Linux only. |
| **Steinberg VST2 SDK** | VST2 hosting | Proprietary (not freely redistributable) | **OWNER-GATED.** Do **not** enable VST2 in the public installer without the Steinberg VST2 agreement (already reflected by the owner-provisioned VST2 note in `src-tauri`). |
| **Bundled `.sf2` soundfont(s)** | Sample data played by the kind `audio.soundfont` | Per-asset — **audit the specific file** | Many GM soundfonts are permissive/CC0; some are not. The soundfont **data** has a license of its own. Confirm before bundling. |
| **Recorded instruments** (`core/sounds`, played by the kinds `instrument.*`) | Salamander Grand Piano V3, copyright Alexander Holm; Wurlitzer EP200 and Yamaha CP80, copyright Greg Sullivan; Virtuosity Drums, VSCO 2 Community Edition and the Versilian Community Sample Library, by Versilian Studios; Growlybass, Meatbass, Emilyguitar and Shinyguitar, by Karoryfer Samples; Spanish Classical Guitar and Concert Harp, by the FreePats project | The piano, the Wurlitzer and the CP80: [**CC BY 3.0**](https://creativecommons.org/licenses/by/3.0/). All others: **CC0 1.0** | CC BY asks for the credit, the licence and a word on changes: they are cut, looped, evened out and stored smaller, some with fewer layers. The credit is in each file, in [core/sounds/SOURCES.md](core/sounds/SOURCES.md) and ships with every build as `licenses/instrument-sounds.txt`. |
| **Open Audiovisual controller profiles**, some of them converted from **QLC+** input profiles | What the MIDI devices the app knows look like and send (`src/midi/library.json`, made by `scripts/build-device-library.ts`) | **MIT** (Che-Yu Wu and contributors); the ones from QLC+ **Apache-2.0** (Massimo Callegari, Heikki Junnila and contributors) | Notices, both licence texts and the changes made ship with every build as `licenses/device-library.txt` (`public/licenses/device-library.txt`). |
| **ONNX Runtime Web** and **Transformers.js** | Run the speech recogniser (`src/ai/voice/recogniser.worker.ts`), in the page's bundle | ONNX Runtime: **MIT**, copyright (c) Microsoft Corporation. Transformers.js: **Apache-2.0**, Hugging Face | The WebAssembly and its glue ship as built by Microsoft. |
| **Whisper base** (`onnx-community/whisper-base`, revision `27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c`) | The recogniser's model | **Apache-2.0**, OpenAI | Not shipped: the person's browser fetches it from Hugging Face when they first talk, and keeps it. |
| **bekko-static-embedding-v1** (`hotchpotch/bekko-static-embedding-v1`, revision `c18167b8f244c1bc6de21ce9b710bac8a29c4615`) | The table of the search by meaning | **MIT**, Yuichi Tateno | `scripts/meaning-model.ts` fetches it into `public/meaning/`, its rows cut to 128 numbers. |
| **Syphon Framework** | Live video on macOS: the part of it that shares frames is in `core/oj-video/vendor/Syphon` and built into `oj-video` | **BSD-3-Clause**, copyright 2010 bangnoise (Tom Butterworth) and vade (Anton Marini) | Its notice ships as `licenses/live-video/Syphon-License.txt`. |
| **Spout2** | Live video on Windows: C++ sources the crate `spout2-sys` carries and builds into `oj-video` | **BSD-2-Clause**, copyright (c) 2020-2024 Lynn Jarvis | Its notice ships as `licenses/live-video/Spout-LICENSE.txt`. |
| **Ableton Link** | Playing in time with other programs: C++ sources the crate `rusty_link` 0.4.9 carries and builds into `oj-link`, a program of its own beside the engine, which it is never linked into. Copyright 2016, Ableton AG, Berlin | **GPL-2.0-or-later**, taken as GPL-3.0, which may be joined with AGPL-3.0 (section 13 of both). With the Asio library it carries: **BSL-1.0**, copyright Christopher M. Kohlhoff | Ableton's code takes no part in the OpenJammer Plugin Exception, so nothing but `oj-link` may depend on it (`core/deny.toml` fails the check). Its source is that crate at that version, on crates.io. The texts ship in `licenses/ableton-link/`. |
| **Outfit** | Self-hosted UI font, copyright The Outfit Project Authors | **SIL Open Font License 1.1 (OFL-1.1)** | One latin-subset variable WOFF2 (wght 400–700) is bundled for offline use. |

> **The public installers** (`release.yml`, `build-installers.yml` and `canary.yml`) ship the
> AGPL-JUCE host in `oj-plughost` (`OPENJAMMER_CORE_JUCE=1`), VST3 on every platform and AU on
> macOS. **The notices travel with them:** `bun run build:core-bundle` stages `licenses/` in the core bundle, which
> `src-tauri/tauri.core.conf.json` installs as the app's `core/licenses/` resources. It holds the
> AGPL text ([LICENSE](LICENSE)), [LICENSE-EXCEPTION.md](LICENSE-EXCEPTION.md) and this file,
> copied verbatim, and, in a JUCE build, `JUCE/` with the JUCE, VST3 SDK and library texts above,
> copied verbatim from the JUCE tree that was compiled (`scripts/core-bundle-licenses.ts`); the
> bundle fails if one of them is missing. Part A's `THIRD-PARTY-RUST.html` is not staged by it
> yet, and the installers have no licence screen. See [LICENSING.md](LICENSING.md) §9 for the
> JUCE / CLAP-default decision.
