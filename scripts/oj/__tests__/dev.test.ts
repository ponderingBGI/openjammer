// scripts/oj/__tests__/dev.test.ts — pure arg parsing for the native dev front-door.

import { expect, test } from 'bun:test';
import { join } from 'node:path';
import { coreBuildCommand, coreJuceBuildCommand, coreLinkBuildCommand, coreVideoBuildCommand, parseNativeDevOptions, releaseCoreEnv } from '../dev';

test('--all and --plugins build the JUCE plugin host, and are not handed to Tauri', () => {
  expect(parseNativeDevOptions([])).toEqual({ passthrough: [], juce: false });
  for (const flag of ['--all', '--plugins']) {
    expect(parseNativeDevOptions([flag, '--release'])).toEqual({ passthrough: ['--release'], juce: true });
  }
  expect(parseNativeDevOptions(['--release', '-f', 'x'])).toEqual({ passthrough: ['--release', '-f', 'x'], juce: false });
});

test('bun native builds the core where a development app looks for it', () => {
  const cmd = coreBuildCommand();
  expect(cmd.slice(0, 2)).toEqual(['cargo', 'build']);
  expect(cmd[cmd.indexOf('--target-dir') + 1]).toMatch(/core[\\/]target$/);
  expect(cmd[cmd.indexOf('--manifest-path') + 1]).toMatch(/core[\\/]Cargo\.toml$/);
  expect(cmd).toContain('oj');
  expect(cmd).toContain('oj-plughost');
  expect(cmd[cmd.indexOf('--features') + 1]).toBe('oj/cpal,oj/midir');
});

test('bun native --all builds the core plugin host with JUCE, apart from the core', () => {
  const cmd = coreJuceBuildCommand();
  expect(cmd.slice(0, 2)).toEqual(['cargo', 'build']);
  expect(cmd[cmd.indexOf('--target-dir') + 1]).toMatch(/core[\\/]target$/);
  expect(cmd[cmd.indexOf('-p') + 1]).toBe('oj-plughost');
  expect(cmd).not.toContain('oj');
  expect(cmd[cmd.indexOf('--features') + 1]).toBe('oj-plughost/juce');
  // The lightweight default stays without it.
  expect(coreBuildCommand().join(' ')).not.toContain('juce');
});

test('bun native builds live video apart from the core, which plays without it', () => {
  const cmd = coreVideoBuildCommand();
  expect(cmd[cmd.indexOf('--target-dir') + 1]).toMatch(/core[\\/]target$/);
  expect(cmd[cmd.indexOf('-p') + 1]).toBe('oj-video');
  expect(cmd[cmd.indexOf('--features') + 1]).toBe('oj-video/pipewire');
  expect(coreBuildCommand()).not.toContain('oj-video');
});

test('bun native builds Ableton Link apart from the core, whose licence it does not share', () => {
  const cmd = coreLinkBuildCommand();
  expect(cmd[cmd.indexOf('-p') + 1]).toBe('oj-link');
  expect(cmd[cmd.indexOf('--features') + 1]).toBe('oj-link/link');
  expect(coreBuildCommand()).not.toContain('oj-link');
});

test('a release app is pointed at the core bun native built', () => {
  const there = () => true;
  const named = releaseCoreEnv(['--release'], {}, there);
  expect(named.OPENJAMMER_OJ).toMatch(/core[\\/]target[\\/]debug[\\/]oj(\.exe)?$/);
  expect(named.OJ_HOME).toMatch(/core$/);
  expect(releaseCoreEnv(['-r'], {}, there).OPENJAMMER_OJ).toBe(named.OPENJAMMER_OJ);
  // Cargo's own `--release` (after one `--`) is one too.
  expect(releaseCoreEnv(['--', '--release'], {}, there)).toEqual(named);
  // A development app finds it itself; after a second `--` it is the app's own.
  expect(releaseCoreEnv([], {}, there)).toEqual({});
  expect(releaseCoreEnv(['--', '--', '--release'], {}, there)).toEqual({});
  // What the person set wins, and a core that was not built is not named.
  expect(releaseCoreEnv(['--release'], { OPENJAMMER_OJ: join('x', 'oj') }, there)).toEqual({});
  expect(releaseCoreEnv(['--release'], { OJ_HOME: 'h' }, there)).toEqual({ OPENJAMMER_OJ: named.OPENJAMMER_OJ });
  expect(releaseCoreEnv(['--release'], {}, () => false)).toEqual({});
});
