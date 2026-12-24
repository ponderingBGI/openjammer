// The rule the builds hold `core/sounds` to: every file is the bytes its name
// says, some shipped kind names it, and each one a kind names is there.
import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { shippedSounds } from '../../shipped-sounds';

const cleanups: string[] = [];
afterAll(() => {
  for (const dir of cleanups) rmSync(dir, { recursive: true, force: true });
});

const PIANO = 'a grand piano';
const hash = (text: string) => createHash('sha256').update(text).digest('hex');

/** A `core/` with a kind made of a patch that names `named`, and these files in `sounds/`. */
function home(named: string[], sounds: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'oj-shipped-sounds-'));
  cleanups.push(dir);
  for (const folder of ['kinds/instrument.piano', 'kinds/audio.saw', 'sounds']) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, 'kinds/instrument.piano/patch.oj'), named.map((h, i) => `node n${i} audio.multisample sound=blob:${h}:grand-piano.ojs\n`).join(''));
  for (const [name, text] of Object.entries(sounds)) writeFileSync(join(dir, 'sounds', name), text);
  return dir;
}

describe('the sounds that ship', () => {
  test('are the ones the shipped kinds name, and what is written about them is none', () => {
    expect(shippedSounds(home([hash(PIANO)], { [hash(PIANO)]: PIANO, 'README.md': 'x', 'SOURCES.md': 'x' }))).toEqual([hash(PIANO)]);
    expect(shippedSounds(home([], {}))).toEqual([]);
  });

  test('fail the build when one is missing, not named, or other bytes, each said', () => {
    expect(() => shippedSounds(home([hash(PIANO)], {}))).toThrow(`instrument.piano names ${hash(PIANO)}, which is not in`);
    expect(() => shippedSounds(home([], { [hash(PIANO)]: PIANO }))).toThrow('no shipped kind names it');
    expect(() => shippedSounds(home([], { 'piano.ojs': PIANO }))).toThrow('no shipped kind names it');
    expect(() => shippedSounds(home([hash(PIANO)], { [hash(PIANO)]: 'other' }))).toThrow('its bytes are not the ones its name says');
  });

  test('of this repository are in order', () => {
    expect(() => shippedSounds(resolve(import.meta.dir, '..', '..', '..', 'core'))).not.toThrow();
  });
});
