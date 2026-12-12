// The headless download of the core (`bun run build:core-bundle --headless`):
// its names, the targets whose `oj` runs here, and the archive with its
// `.sha256`, packed from a small staged folder.
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  HEADLESS_TARGET,
  headlessArchive,
  headlessFolder,
  packHeadless,
  runsHere,
  sha256Line,
} from '../../core-bundle-headless';

const cleanups: string[] = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oj-core-bundle-headless-'));
  cleanups.push(dir);
  return dir;
}

/** A staged `oj-<version>/` as the build lays it out, with stand-ins for the files. */
function staged(parent: string, folder: string): void {
  const files: Record<string, string> = {
    'bin/oj': '#!/bin/sh\necho oj\n',
    'share/kinds/picture.codex/kind.oj': 'kind picture.codex\n',
    'share/prebuilt/index': 'oj prebuilt 1\n',
    'share/licenses/LICENSE': 'licence\n',
  };
  for (const [relative, text] of Object.entries(files)) {
    const path = join(parent, folder, relative);
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text, { mode: relative === 'bin/oj' ? 0o755 : 0o644 });
  }
}

describe('the headless download', () => {
  test('is named by version and target', () => {
    expect(HEADLESS_TARGET).toBe('x86_64-unknown-linux-musl');
    expect(headlessFolder('0.0.4-canari.68')).toBe('oj-0.0.4-canari.68');
    expect(headlessArchive('0.0.4', HEADLESS_TARGET)).toBe('oj-0.0.4-x86_64-unknown-linux-musl.tar.xz');
    for (const bad of ['', 'v0.0.4', '0.0', '0.0.4/../x', '0.0.4 canari']) {
      expect(() => headlessFolder(bad)).toThrow(/is not a version/);
    }
    expect(() => headlessArchive('0.0.4', '../x')).toThrow(/is not a target triple/);
  });

  test('builds its prebuilt kinds with its own oj where that runs here', () => {
    expect(runsHere('x86_64-unknown-linux-musl', 'x86_64-unknown-linux-gnu')).toBe(true);
    expect(runsHere('x86_64-unknown-linux-gnu', 'x86_64-unknown-linux-gnu')).toBe(true);
    expect(runsHere('aarch64-unknown-linux-musl', 'x86_64-unknown-linux-gnu')).toBe(false);
    expect(runsHere('x86_64-unknown-linux-musl', 'aarch64-apple-darwin')).toBe(false);
    expect(runsHere('x86_64-apple-darwin', 'aarch64-apple-darwin')).toBe(false);
  });

  test('says its hash as sha256sum does', () => {
    const dir = scratch();
    const file = join(dir, 'a.tar.xz');
    writeFileSync(file, 'bytes');
    const hash = createHash('sha256').update('bytes').digest('hex');
    expect(sha256Line(file)).toBe(`${hash}  a.tar.xz\n`);
  });

  test('packs the staged folder alone, the same bytes each time, with a .sha256 that sha256sum checks', () => {
    const dir = scratch();
    const folder = headlessFolder('0.0.4-canari.68');
    staged(dir, folder);
    writeFileSync(join(dir, 'stray.txt'), 'not packed');
    const archive = headlessArchive('0.0.4-canari.68', HEADLESS_TARGET);
    const out = join(dir, 'out');
    mkdirSync(out);
    const packed = packHeadless({ parent: dir, folder, outDir: out, archive, mtime: 1_700_000_000 });
    expect(packed.archive).toBe(join(out, archive));
    expect(packed.sha256).toBe(join(out, `${archive}.sha256`));

    const checked = spawnSync('sha256sum', ['-c', `${archive}.sha256`], { cwd: out, encoding: 'utf8' });
    expect(checked.status).toBe(0);
    expect(checked.stdout).toContain(`${archive}: OK`);

    const listed = spawnSync('tar', ['-tvJf', packed.archive], { encoding: 'utf8' });
    expect(listed.status).toBe(0);
    const names = listed.stdout
      .trim()
      .split('\n')
      .map((line) => line.split(/\s+/).at(-1));
    expect(names).toEqual([
      `${folder}/`,
      `${folder}/bin/`,
      `${folder}/bin/oj`,
      `${folder}/share/`,
      `${folder}/share/kinds/`,
      `${folder}/share/kinds/picture.codex/`,
      `${folder}/share/kinds/picture.codex/kind.oj`,
      `${folder}/share/licenses/`,
      `${folder}/share/licenses/LICENSE`,
      `${folder}/share/prebuilt/`,
      `${folder}/share/prebuilt/index`,
    ]);
    // Owned by 0, the program runnable.
    expect(listed.stdout).toContain('-rwxr-xr-x 0/0');
    expect(listed.stdout).not.toContain('stray.txt');

    // Packed again, later: the same bytes.
    const first = readFileSync(packed.archive);
    const again = join(dir, 'again');
    mkdirSync(again);
    const second = packHeadless({ parent: dir, folder, outDir: again, archive, mtime: 1_700_000_000 });
    expect(readFileSync(second.archive).equals(first)).toBe(true);
    expect(statSync(second.sha256).size).toBeGreaterThan(64);
  });

  test('says what is missing when it cannot pack', () => {
    const dir = scratch();
    expect(() =>
      packHeadless({ parent: dir, folder: 'oj-0.0.4', outDir: dir, archive: 'x.tar.xz', mtime: 0 }),
    ).toThrow(/tar could not pack/);
  });
});
