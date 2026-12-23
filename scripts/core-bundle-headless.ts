/**
 * The headless download of the core (`bun run build:core-bundle --headless`):
 * `oj` alone, with no sound cards, MIDI or plugin host, for a server or an
 * agent's container that makes pictures with `oj make`.
 *
 *   oj-<version>/bin/oj                  the program
 *   oj-<version>/share/kinds/...         the shipped kinds (oj finds them beside itself)
 *   oj-<version>/share/addons/...        the add-ons
 *   oj-<version>/share/sounds/<hash>     the sounds the shipped instruments name
 *   oj-<version>/share/prebuilt/...      the shipped kinds built ahead of time
 *   oj-<version>/share/licenses/...      this repository's licence texts
 *
 * packed as `oj-<version>-<target>.tar.xz`, with `oj-<version>-<target>.tar.xz.sha256`
 * beside it in the format `sha256sum -c` reads. A program that pins the
 * download checks that hash; `scripts/oj/release-artifacts.ts` publishes both.
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';

/** The target the headless download is built for first: static, so it runs on Alpine and on glibc alike. */
export const HEADLESS_TARGET = 'x86_64-unknown-linux-musl';

/** Every target the releases carry a headless download for. */
export const HEADLESS_TARGETS = [HEADLESS_TARGET] as const;

/** A version as a release names it (`0.0.4`, `0.0.4-canari.68`): it goes into file names. */
const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;

/** The folder the download unpacks to, `oj-<version>`. */
export function headlessFolder(version: string): string {
  if (!VERSION.test(version)) throw new Error(`'${version}' is not a version such as 0.0.4 or 0.0.4-canari.68`);
  return `oj-${version}`;
}

/** The file name of the download, `oj-<version>-<target>.tar.xz`. */
export function headlessArchive(version: string, target: string): string {
  if (!/^[0-9A-Za-z_.-]+$/.test(target)) throw new Error(`'${target}' is not a target triple`);
  return `${headlessFolder(version)}-${target}.tar.xz`;
}

/** The line of a `.sha256` file for `file`: what `sha256sum file` prints. */
export function sha256Line(file: string): string {
  const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
  return `${hash}  ${basename(file)}\n`;
}

/** Whether a program built for `target` runs on this computer, whose own target is `host`. */
export function runsHere(target: string, host: string): boolean {
  if (target === host) return true;
  // A static musl program runs on any Linux of its processor.
  const [arch, , os] = host.split('-');
  return os === 'linux' && target === `${arch}-unknown-linux-musl`;
}

/**
 * Pack the folder `parent/<folder>` into `outDir/<archive>` and write the
 * `.sha256` beside it. The archive holds `<folder>/...` only, with names
 * sorted, owner and group 0 and every time at `mtime` (seconds since 1970),
 * so the same files pack to the same bytes. Needs GNU tar and xz.
 * Returns the paths of the archive and of its `.sha256`.
 */
export function packHeadless(options: {
  parent: string;
  folder: string;
  outDir: string;
  archive: string;
  mtime: number;
}): { archive: string; sha256: string } {
  const { parent, folder, outDir, archive, mtime } = options;
  const file = join(outDir, archive);
  const tar = spawnSync(
    'tar',
    [
      '--sort=name',
      '--owner=0',
      '--group=0',
      '--numeric-owner',
      `--mtime=@${Math.floor(mtime)}`,
      '--format=gnu',
      '-cJf',
      file,
      '-C',
      parent,
      folder,
    ],
    { encoding: 'utf8', env: { ...process.env, XZ_OPT: '-6 -T1' } },
  );
  if (tar.status !== 0) {
    throw new Error(`tar could not pack ${join(parent, folder)} (GNU tar and xz are needed): ${tar.stderr || tar.error}`);
  }
  const sha256 = `${file}.sha256`;
  writeFileSync(sha256, sha256Line(file));
  return { archive: file, sha256 };
}
