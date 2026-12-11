// scripts/oj/__tests__/dev.test.ts — pure arg parsing for the native dev front-door.

import { expect, test } from 'bun:test';
import { coreBuildCommand, parseNativeDevOptions, wantsCore, withPluginHostFeature } from '../dev';

test('native --all selects the full JUCE plugin host and consumes the flag', () => {
  const opts = parseNativeDevOptions(['--all']);

  expect(opts).not.toHaveProperty('error');
  if ('error' in opts) throw new Error(opts.error);
  expect(opts.pluginHost).toBe('juce');
  expect(opts.hostSource).toBe('flag');
  expect(opts.passthrough).toEqual([]);
  expect(withPluginHostFeature(opts.passthrough, opts.pluginHost)).toEqual([
    '--features',
    'plugin-host-juce',
  ]);
});

test('plugin-host value all is an alias for the full JUCE host', () => {
  const opts = parseNativeDevOptions(['--plugin-host', 'all', '--release']);

  expect(opts).not.toHaveProperty('error');
  if ('error' in opts) throw new Error(opts.error);
  expect(opts.pluginHost).toBe('juce');
  expect(opts.passthrough).toEqual(['--release']);
});

test('native --all conflicts with the pure-Rust CLAP host selector', () => {
  const opts = parseNativeDevOptions(['--all', '--clap']);

  expect(opts).toHaveProperty('error');
});

test('the app starts on the core unless the old engine is asked for, as the app decides it', () => {
  expect(wantsCore([], undefined)).toBe(true);
  expect(wantsCore([], '1')).toBe(true);
  expect(wantsCore([], 'nonsense')).toBe(true);
  for (const off of ['0', 'false', 'no', 'off', ' off ']) expect(wantsCore([], off)).toBe(false);
  expect(wantsCore(['--', '--', '--no-core'], undefined)).toBe(false);
  expect(wantsCore(['--no-core'], '1')).toBe(false);
  expect(wantsCore(['--core'], '0')).toBe(true);
  expect(wantsCore(['--core=/music/set'], '0')).toBe(true);
  expect(wantsCore(['--core', '--no-core'], undefined)).toBe(false);
  expect(wantsCore(['--no-core', '--core'], '0')).toBe(true);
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
