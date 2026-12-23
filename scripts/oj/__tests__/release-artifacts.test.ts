import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  assembleCanariRelease,
  expectedCanariAssetNames,
} from '../release-artifacts';

const cleanups: string[] = [];
afterAll(async () => {
  for (const dir of cleanups) await rm(dir, { recursive: true, force: true });
});

async function fixture(version: string): Promise<{ input: string; output: string }> {
  const root = await mkdtemp(join(tmpdir(), 'oj-release-artifacts-'));
  cleanups.push(root);
  const input = join(root, 'downloaded');
  const output = join(root, 'publish');

  const files: Record<string, string> = {
    [`canari-aarch64-apple-darwin/target/aarch64-apple-darwin/release/bundle/dmg/OpenJammer_${version}_aarch64.dmg`]:
      'arm dmg',
    'canari-aarch64-apple-darwin/target/aarch64-apple-darwin/release/bundle/macos/OpenJammer.app.tar.gz':
      'arm updater',
    'canari-aarch64-apple-darwin/target/aarch64-apple-darwin/release/bundle/macos/OpenJammer.app.tar.gz.sig':
      'arm signature',
    [`canari-x86_64-apple-darwin/target/x86_64-apple-darwin/release/bundle/dmg/OpenJammer_${version}_x64.dmg`]:
      'x64 dmg',
    'canari-x86_64-apple-darwin/target/x86_64-apple-darwin/release/bundle/macos/OpenJammer.app.tar.gz':
      'x64 updater',
    'canari-x86_64-apple-darwin/target/x86_64-apple-darwin/release/bundle/macos/OpenJammer.app.tar.gz.sig':
      'x64 signature',
    [`canari-x86_64-unknown-linux-gnu/target/release/bundle/deb/OpenJammer_${version}_amd64.deb`]:
      'deb',
    [`canari-x86_64-unknown-linux-gnu/target/release/bundle/deb/OpenJammer_${version}_amd64.deb.sig`]:
      'deb signature',
    [`canari-x86_64-unknown-linux-gnu/target/release/bundle/appimage/OpenJammer_${version}_amd64.AppImage`]:
      'appimage',
    [`canari-x86_64-unknown-linux-gnu/target/release/bundle/appimage/OpenJammer_${version}_amd64.AppImage.sig`]:
      'appimage signature\n',
    [`canari-x86_64-pc-windows-msvc/target/release/bundle/nsis/OpenJammer_${version}_x64-setup.exe`]:
      'nsis',
    [`canari-x86_64-pc-windows-msvc/target/release/bundle/nsis/OpenJammer_${version}_x64-setup.exe.sig`]:
      'nsis signature',
    [`canari-headless-x86_64-unknown-linux-musl/oj-${version}-x86_64-unknown-linux-musl.tar.xz`]: 'headless',
    [`canari-headless-x86_64-unknown-linux-musl/oj-${version}-x86_64-unknown-linux-musl.tar.xz.sha256`]:
      `${createHash('sha256').update('headless').digest('hex')}  oj-${version}-x86_64-unknown-linux-musl.tar.xz\n`,
  };
  for (const [relative, contents] of Object.entries(files)) {
    const path = join(input, relative);
    await mkdir(join(path, '..'), { recursive: true });
    await writeFile(path, contents);
  }
  return { input, output };
}

describe('canari release artifact assembly', () => {
  test('assembles the exact public asset set and a complete updater manifest', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    const manifest = await assembleCanariRelease({
      inputDir: dirs.input,
      outputDir: dirs.output,
      version,
      repo: 'ponderingBGI/openjammer',
      tag: `v${version}`,
      notes: 'Canari fixture.',
      publishedAt: new Date('2026-08-17T12:00:00.000Z'),
    });

    expect((await Array.fromAsync(new Bun.Glob('*').scan({ cwd: dirs.output }))).sort()).toEqual(
      expectedCanariAssetNames(version),
    );
    expect(manifest.version).toBe(version);
    expect(manifest.pub_date).toBe('2026-08-17T12:00:00.000Z');
    expect(Object.keys(manifest.platforms).sort()).toEqual([
      'darwin-aarch64',
      'darwin-aarch64-app',
      'darwin-x86_64',
      'darwin-x86_64-app',
      'linux-x86_64',
      'linux-x86_64-appimage',
      'linux-x86_64-deb',
      'windows-x86_64',
      'windows-x86_64-nsis',
    ]);
    expect(manifest.platforms['linux-x86_64']).toEqual({
      signature: 'appimage signature\n',
      url: `https://github.com/ponderingBGI/openjammer/releases/download/v${version}/OpenJammer_${version}_amd64.AppImage`,
    });
    expect(manifest.platforms['darwin-aarch64']?.signature).toBe('arm signature');
    // The headless core is published with its hash, and has no updater entry.
    const headless = `oj-${version}-x86_64-unknown-linux-musl.tar.xz`;
    expect(await readFile(join(dirs.output, headless), 'utf8')).toBe('headless');
    expect(await readFile(join(dirs.output, `${headless}.sha256`), 'utf8')).toBe(
      `${createHash('sha256').update('headless').digest('hex')}  ${headless}\n`,
    );
    expect(manifest.platforms['windows-x86_64']?.signature).toBe('nsis signature');

    const written = JSON.parse(await readFile(join(dirs.output, 'latest.json'), 'utf8'));
    expect(written).toEqual(manifest);
  });

  test('goes out without a Mac whose build left nothing, and says so', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    await rm(join(dirs.input, 'canari-aarch64-apple-darwin'), { recursive: true });
    const manifest = await assembleCanariRelease({
      inputDir: dirs.input,
      outputDir: dirs.output,
      version,
      repo: 'ponderingBGI/openjammer',
      tag: `v${version}`,
      notes: 'Canari fixture.',
    });

    const names = await Array.fromAsync(new Bun.Glob('*').scan({ cwd: dirs.output }));
    expect(names).toHaveLength(expectedCanariAssetNames(version).length - 3);
    expect(names.filter((name) => name.includes('aarch64'))).toEqual([]);
    expect(Object.keys(manifest.platforms)).toContain('darwin-x86_64');
    expect(Object.keys(manifest.platforms)).toContain('windows-x86_64');
    expect(Object.keys(manifest.platforms)).not.toContain('darwin-aarch64');
    expect(manifest.notes).toContain('Not in this build: Apple silicon Macs.');
  });

  test('fails closed when a Mac left only half its files', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    await unlink(
      join(dirs.input, 'canari-x86_64-apple-darwin/target/x86_64-apple-darwin/release/bundle/macos/OpenJammer.app.tar.gz.sig'),
    );

    await expect(
      assembleCanariRelease({
        inputDir: dirs.input,
        outputDir: dirs.output,
        version,
        repo: 'ponderingBGI/openjammer',
        tag: `v${version}`,
        notes: 'Canari fixture.',
      }),
    ).rejects.toThrow(/expected exactly one macOS x64 updater signature; found 0/);
  });

  test('fails closed when a required platform artifact is absent', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    await unlink(
      join(
        dirs.input,
        `canari-x86_64-pc-windows-msvc/target/release/bundle/nsis/OpenJammer_${version}_x64-setup.exe.sig`,
      ),
    );

    await expect(
      assembleCanariRelease({
        inputDir: dirs.input,
        outputDir: dirs.output,
        version,
        repo: 'ponderingBGI/openjammer',
        tag: `v${version}`,
        notes: 'Canari fixture.',
      }),
    ).rejects.toThrow(/expected exactly one Windows NSIS signature; found 0/);
  });

  test('rejects an empty signature without rewriting non-empty signature bytes', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    await writeFile(
      join(
        dirs.input,
        `canari-x86_64-pc-windows-msvc/target/release/bundle/nsis/OpenJammer_${version}_x64-setup.exe.sig`,
      ),
      ' \n',
    );

    await expect(
      assembleCanariRelease({
        inputDir: dirs.input,
        outputDir: dirs.output,
        version,
        repo: 'ponderingBGI/openjammer',
        tag: `v${version}`,
        notes: 'Canari fixture.',
      }),
    ).rejects.toThrow(`OpenJammer_${version}_x64-setup.exe.sig is empty`);
  });

  test('fails closed when the headless core or its hash is absent', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    await unlink(
      join(dirs.input, `canari-headless-x86_64-unknown-linux-musl/oj-${version}-x86_64-unknown-linux-musl.tar.xz.sha256`),
    );

    await expect(
      assembleCanariRelease({
        inputDir: dirs.input,
        outputDir: dirs.output,
        version,
        repo: 'ponderingBGI/openjammer',
        tag: `v${version}`,
        notes: 'Canari fixture.',
      }),
    ).rejects.toThrow(/expected exactly one headless core hash for x86_64-unknown-linux-musl; found 0/);
  });

  test('refuses a headless hash that is not the hash of the archive', async () => {
    const version = '0.0.4-canari.3';
    const dirs = await fixture(version);
    const archive = `oj-${version}-x86_64-unknown-linux-musl.tar.xz`;
    await writeFile(join(dirs.input, `canari-headless-x86_64-unknown-linux-musl/${archive}`), 'other bytes');

    await expect(
      assembleCanariRelease({
        inputDir: dirs.input,
        outputDir: dirs.output,
        version,
        repo: 'ponderingBGI/openjammer',
        tag: `v${version}`,
        notes: 'Canari fixture.',
      }),
    ).rejects.toThrow(`${archive}.sha256 does not hold the hash of ${archive}`);
  });
});
