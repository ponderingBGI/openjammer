// The licence texts `scripts/build-core-bundle.ts` puts in the installers'
// core bundle, staged from this repository and from a fake JUCE tree laid out
// like JUCE 8.0.17.
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import {
  JUCE_LICENSE_FILES,
  LINK_LICENSE_FILES,
  LIVE_VIDEO_LICENSE_FILES,
  REPO_LICENSE_FILES,
  hostingOutDir,
  readJuceRecord,
  stageLicenses,
} from '../../core-bundle-licenses';

const repoRoot = resolve(import.meta.dir, '..', '..', '..');
const cleanups: string[] = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), 'oj-core-bundle-licenses-'));
  cleanups.push(dir);
  return dir;
}

/** A JUCE tree holding each licence text JUCE 8.0.17 has, its content naming its path. */
function fakeJuce(skip?: string): string {
  const tree = join(scratch(), 'juce-src');
  for (const { from } of JUCE_LICENSE_FILES) {
    if (from === skip) continue;
    const path = join(tree, from.replace('libvorbis-*', 'libvorbis-1.3.7'));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `licence text of ${from}\n`);
  }
  return tree;
}

describe('the core bundle licences', () => {
  test('without JUCE: the repository licence files and those of live video and Ableton Link, verbatim, and nothing of JUCE', () => {
    const share = scratch();
    stageLicenses({ repoRoot, share });
    for (const name of REPO_LICENSE_FILES) {
      expect(readFileSync(join(share, 'licenses', name), 'utf8')).toBe(readFileSync(join(repoRoot, name), 'utf8'));
    }
    for (const { from, to } of LIVE_VIDEO_LICENSE_FILES) {
      expect(readFileSync(join(share, 'licenses', 'live-video', to), 'utf8')).toBe(readFileSync(join(repoRoot, from), 'utf8'));
    }
    for (const { from, to } of LINK_LICENSE_FILES) {
      expect(readFileSync(join(share, 'licenses', 'ableton-link', to), 'utf8')).toBe(readFileSync(join(repoRoot, from), 'utf8'));
    }
    expect(existsSync(join(share, 'licenses', 'JUCE'))).toBe(false);
  });

  test('with JUCE: every licence text of the compiled tree, verbatim, and an index', () => {
    const share = scratch();
    const source = fakeJuce();
    stageLicenses({ repoRoot, share, juce: { source, version: '8.0.17' } });
    for (const { from, to } of JUCE_LICENSE_FILES) {
      expect(readFileSync(join(share, 'licenses', 'JUCE', to), 'utf8')).toBe(`licence text of ${from}\n`);
    }
    const index = readFileSync(join(share, 'licenses', 'JUCE', 'README.txt'), 'utf8');
    expect(index).toContain('JUCE 8.0.17');
    expect(index).toContain('VST3_SDK-LICENSE.txt: Steinberg VST3 SDK (MIT)');
    for (const name of REPO_LICENSE_FILES) expect(existsSync(join(share, 'licenses', name))).toBe(true);
  });

  test('the VST3 SDK notice is among the JUCE texts, at its path in JUCE 8.0.17', () => {
    expect(JUCE_LICENSE_FILES.map((f) => f.from)).toContain(
      'modules/juce_audio_processors_headless/format_types/VST3_SDK/LICENSE.txt',
    );
  });

  test('a missing JUCE text fails, names it, and stages nothing', () => {
    const share = scratch();
    const vst3 = 'modules/juce_audio_processors_headless/format_types/VST3_SDK/LICENSE.txt';
    const source = fakeJuce(vst3);
    expect(() => stageLicenses({ repoRoot, share, juce: { source, version: '8.0.17' } })).toThrow(vst3);
    expect(existsSync(join(share, 'licenses'))).toBe(false);
  });

  test('two libvorbis folders are ambiguous, so the text counts as missing', () => {
    const source = fakeJuce();
    const other = join(source, 'modules/juce_audio_formats/codecs/oggvorbis/libvorbis-1.3.8');
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, 'COPYING'), 'another\n');
    expect(() => stageLicenses({ repoRoot, share: scratch(), juce: { source, version: '8.0.17' } })).toThrow(
      'libvorbis-*/COPYING',
    );
  });

  test('the record CMake writes names the tree and its version', () => {
    const file = join(scratch(), 'juce-source.txt');
    writeFileSync(file, 'source=/build/_deps/juce-src\nversion=8.0.17\n');
    expect(readJuceRecord(file)).toEqual({ source: '/build/_deps/juce-src', version: '8.0.17' });
    writeFileSync(file, 'version=8.0.17\n');
    expect(() => readJuceRecord(file)).toThrow('does not name a JUCE source');
    expect(() => readJuceRecord(join(scratch(), 'none.txt'))).toThrow('no JUCE record');
  });

  test("oj-hosting's OUT_DIR comes from cargo's build-script message, in both package id forms", () => {
    const line = (id: string, out: string) =>
      JSON.stringify({ reason: 'build-script-executed', package_id: id, out_dir: out });
    const messages = [
      'not json',
      line('path+file:///w/core/oj-plughost#0.1.0', '/t/plughost'),
      line('path+file:///w/core/oj-hosting#0.1.0', '/t/hosting'),
      JSON.stringify({ reason: 'compiler-artifact', package_id: 'path+file:///w/core/oj-hosting#0.1.0' }),
    ].join('\n');
    expect(hostingOutDir(messages)).toBe('/t/hosting');
    expect(hostingOutDir(line('oj-hosting 0.1.0 (path+file:///w/core/oj-hosting)', '/t/old'))).toBe('/t/old');
    expect(hostingOutDir(line('path+file:///w/core/hosting#oj-hosting@0.1.0', '/t/renamed'))).toBe('/t/renamed');
    expect(hostingOutDir(line('path+file:///w/core/not-oj-hosting#0.1.0', '/t/no'))).toBeUndefined();
  });
});
