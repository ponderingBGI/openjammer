/**
 * The licence texts the core bundle carries (`scripts/build-core-bundle.ts`).
 *
 * The bundle's `share/` folder ships as the installed app's `core/` resources
 * (`src-tauri/tauri.core.conf.json`), so what this stages in
 * `share/licenses/` reaches every installer that carries the core:
 *
 *   licenses/LICENSE, LICENSE-EXCEPTION.md, THIRD-PARTY-LICENSES.md   this repository's, verbatim
 *   licenses/live-video/...              the notices of what `oj-video` is built with on macOS and Windows
 *   licenses/ableton-link/...            Ableton Link's, which `oj-link` is built with
 *   licenses/JUCE/...                    with JUCE: the texts of the JUCE tree that was compiled
 *
 * The JUCE texts are the ones `THIRD-PARTY-LICENSES.md` (part B) lists: JUCE's
 * own, the VST3 SDK's MIT notice and those of the libraries JUCE compiles into
 * the host. Each is copied verbatim from the tree CMake built (named by the
 * record `core/oj-hosting/build.rs` leaves in its OUT_DIR); a missing one
 * fails the bundle rather than ship without it.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** This repository's licence files, copied verbatim to the top of `licenses/`. */
export const REPO_LICENSE_FILES = ['LICENSE', 'LICENSE-EXCEPTION.md', 'THIRD-PARTY-LICENSES.md'] as const;

/** The notices of Syphon and Spout, as `from` in this repository and `to` in `licenses/live-video/`. */
export const LIVE_VIDEO_LICENSE_FILES = [
  { from: 'core/oj-video/vendor/Syphon/License.txt', to: 'Syphon-License.txt' },
  { from: 'core/oj-video/vendor/Spout-LICENSE.txt', to: 'Spout-LICENSE.txt' },
] as const;

/** The licences of Ableton Link and of the library it carries, in this repository; their names in `licenses/ableton-link/` are the same. */
export const LINK_LICENSE_FILES = ['Ableton-Link-LICENSE.md', 'GNU-GPL-v2.0.md', 'GNU-GPL-v3.0.txt', 'Asio-LICENSE_1_0.txt'].map((name) => ({ from: `core/oj-link/licenses/${name}`, to: name }));

/** One licence text from the JUCE tree: where it is in the tree, and its name in `licenses/JUCE/`. */
interface JuceLicenseFile {
  /** Path inside the JUCE tree, `/`-separated. A `*` matches exactly one folder whose name begins with what precedes it. */
  from: string;
  /** File name in `licenses/JUCE/`. */
  to: string;
  /** What it covers, for the index. */
  what: string;
}

/** The licence texts of JUCE and of what it compiles into the host, as JUCE 8.0.17 lays them out. */
export const JUCE_LICENSE_FILES: readonly JuceLicenseFile[] = [
  { from: 'LICENSE.md', to: 'JUCE-LICENSE.md', what: 'JUCE (AGPLv3, as OpenJammer takes it)' },
  {
    from: 'modules/juce_audio_processors_headless/format_types/VST3_SDK/LICENSE.txt',
    to: 'VST3_SDK-LICENSE.txt',
    what: 'Steinberg VST3 SDK (MIT)',
  },
  { from: 'modules/juce_audio_formats/codecs/flac/Flac Licence.txt', to: 'FLAC-LICENSE.txt', what: 'FLAC (BSD)' },
  {
    from: 'modules/juce_audio_formats/codecs/oggvorbis/Ogg Vorbis Licence.txt',
    to: 'OggVorbis-LICENSE.txt',
    what: 'Ogg Vorbis (BSD)',
  },
  {
    from: 'modules/juce_audio_formats/codecs/oggvorbis/libvorbis-*/COPYING',
    to: 'libvorbis-COPYING.txt',
    what: 'libvorbis (BSD)',
  },
  {
    from: 'modules/juce_graphics/image_formats/pnglib/LICENSE',
    to: 'libpng-LICENSE.txt',
    what: 'libpng (PNG Reference Library License v2)',
  },
  {
    from: 'modules/juce_graphics/image_formats/jpglib/README',
    to: 'IJG-jpeglib-README.txt',
    what: 'the Independent JPEG Group\'s JPEG library (IJG licence, under "LEGAL ISSUES")',
  },
  { from: 'modules/juce_graphics/fonts/harfbuzz/COPYING', to: 'HarfBuzz-COPYING.txt', what: 'HarfBuzz ("Old MIT")' },
  { from: 'modules/juce_graphics/unicode/sheenbidi/LICENSE', to: 'SheenBidi-LICENSE.txt', what: 'SheenBidi (Apache-2.0)' },
  { from: 'modules/juce_core/zip/zlib/LICENSE', to: 'zlib-LICENSE.txt', what: 'zlib (zlib licence)' },
];

/** The JUCE tree a build compiled, as `core/oj-hosting/cpp/CMakeLists.txt` records it. */
export interface JuceRecord {
  source: string;
  version: string;
}

/** Read the `key=value` record CMake writes (`ojhost-juce-source.txt`, kept as `juce-source.txt` in OUT_DIR). */
export function readJuceRecord(file: string): JuceRecord {
  if (!existsSync(file)) throw new Error(`no JUCE record at ${file}`);
  const fields = new Map<string, string>();
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const at = line.indexOf('=');
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  const source = fields.get('source');
  const version = fields.get('version');
  if (!source || !version) throw new Error(`${file} does not name a JUCE source and version`);
  return { source, version };
}

/**
 * The OUT_DIR of `oj-hosting`'s build script, from the JSON messages of
 * `cargo build --message-format=json-render-diagnostics` (cargo replays the
 * message when the build script is fresh, so it is there on every build).
 */
export function hostingOutDir(cargoJsonLines: string): string | undefined {
  let found: string | undefined;
  for (const line of cargoJsonLines.split(/\r?\n/)) {
    if (!line.startsWith('{')) continue;
    let message: { reason?: string; package_id?: string; out_dir?: string };
    try {
      message = JSON.parse(line);
    } catch {
      continue;
    }
    if (message.reason !== 'build-script-executed' || !message.package_id || !message.out_dir) continue;
    // `path+file:///…/oj-hosting#0.1.0`, `…#oj-hosting@0.1.0`, or the older `oj-hosting 0.1.0 (path+file://…)`.
    if (/^oj-hosting |\/oj-hosting#|#oj-hosting@/.test(message.package_id)) found = message.out_dir;
  }
  return found;
}

/** Resolve a `from` path of [`JUCE_LICENSE_FILES`] in a JUCE tree; undefined when it is not there. */
function findInJuceTree(tree: string, from: string): string | undefined {
  let at = tree;
  for (const part of from.split('/')) {
    if (part.endsWith('*')) {
      const prefix = part.slice(0, -1);
      const matches = existsSync(at)
        ? readdirSync(at, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith(prefix))
        : [];
      if (matches.length !== 1) return undefined;
      at = join(at, matches[0]!.name);
    } else {
      at = join(at, part);
    }
  }
  return existsSync(at) ? at : undefined;
}

/**
 * Stage `licenses/` in `share`: this repository's licence files always, and
 * with `juce` the licence texts of that JUCE tree. Throws, naming every text
 * it could not find, rather than stage an incomplete folder.
 */
export function stageLicenses(options: { repoRoot: string; share: string; juce?: JuceRecord }): string[] {
  const { repoRoot, share, juce } = options;
  const dir = join(share, 'licenses');
  const missing: string[] = [];
  const copies: [string, string][] = [];
  for (const name of REPO_LICENSE_FILES) {
    const from = join(repoRoot, name);
    if (existsSync(from)) copies.push([from, join(dir, name)]);
    else missing.push(from);
  }
  for (const [folder, files] of [['live-video', LIVE_VIDEO_LICENSE_FILES], ['ableton-link', LINK_LICENSE_FILES]] as const) {
    for (const { from, to } of files) {
      if (existsSync(join(repoRoot, from))) copies.push([join(repoRoot, from), join(dir, folder, to)]);
      else missing.push(join(repoRoot, from));
    }
  }
  if (juce) {
    for (const file of JUCE_LICENSE_FILES) {
      const from = findInJuceTree(juce.source, file.from);
      if (from) copies.push([from, join(dir, 'JUCE', file.to)]);
      else missing.push(`${juce.source}/${file.from}`);
    }
  }
  if (missing.length > 0) {
    throw new Error(`licence text(s) not found, the bundle would ship without them:\n  ${missing.join('\n  ')}`);
  }
  for (const folder of ['live-video', 'ableton-link']) mkdirSync(join(dir, folder), { recursive: true });
  if (juce) mkdirSync(join(dir, 'JUCE'), { recursive: true });
  for (const [from, to] of copies) copyFileSync(from, to);
  if (juce) {
    const index = [
      `The licence texts of JUCE ${juce.version} and of the libraries it compiles into`,
      'OpenJammer\'s plugin host (oj-plughost), copied verbatim from the JUCE tree the',
      'host was built from. See THIRD-PARTY-LICENSES.md beside this folder.',
      '',
      ...JUCE_LICENSE_FILES.map((f) => `${f.to}: ${f.what}; JUCE's ${f.from}`),
      '',
    ];
    writeFileSync(join(dir, 'JUCE', 'README.txt'), index.join('\n'));
  }
  return copies.map(([, to]) => to);
}
