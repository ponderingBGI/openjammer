/** The one table of what plays an instrument, against the kinds that ship. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INSTRUMENT_DEFINITIONS } from '../../audio/instrumentCatalog';
import { noteLabel } from '../../components/controls/noteNames';
import { instrumentRows, otherSound, turned } from '../coreInstruments';
import type { Kind } from '../protocol';
import { DRUM_KIT, DRUM_KITS, GM_PROGRAMS, playsOld, playsProgram, reaching, RECORDED, recordedOf, wordsOf, written } from '../recorded';
import shipped from './fixtures/kinds';

const CORE = join(import.meta.dirname, '../../../core');
const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

describe('the instruments', () => {
    it('are the ones that ship', () => {
        const addon = readFileSync(join(CORE, 'addons/instruments/addon.oj'), 'utf8');
        const ship = [...addon.matchAll(/^kind\s+(instrument\.\S+)/gm)].map(([, kind]) => kind);
        expect(RECORDED.map(({ kind }) => kind).sort()).toEqual(ship.sort());
        for (const { kind, sets } of RECORDED) expect(kinds.get(kind)!.in.map(({ name }) => name)).toEqual(expect.arrayContaining(['notes', ...Object.keys(sets)]));
    });

    it('sound on the keys their READMEs say', () => {
        for (const { kind, keys } of RECORDED.filter((one) => !DRUM_KITS.has(one.kind))) {
            // One that is no recording has every key.
            if (keys[0] === 0) continue;
            expect(readFileSync(join(CORE, 'kinds', kind, 'README.md'), 'utf8')).toContain(`It plays ${keys.map(noteLabel).join(' to ')}.`);
        }
    });

    it('have a name each, that no other thing on the canvas has', () => {
        const names = RECORDED.map(({ name }) => name);
        expect(new Set(names).size).toBe(names.length);
    });
});

describe('what an instrument is played by', () => {
    it('is known for every program of General MIDI, and is a synth where that says one', () => {
        expect(GM_PROGRAMS).toHaveLength(128);
        const synths = GM_PROGRAMS.flatMap((_, program) => (/synth/.test(playsProgram(program).kind) ? [program] : []));
        expect(synths).toEqual([38, 39, 50, 51, 62, 63, ...Array.from({ length: 24 }, (_, i) => 80 + i)]);
    });

    it('is known for every instrument of an old project', () => {
        for (const { id } of INSTRUMENT_DEFINITIONS) expect(kinds.has(playsOld(id).kind), id).toBe(true);
        expect(['gm-contrabass', 'karplus-nylon', 'my-electric-piano-2', 'who-knows'].map((id) => playsOld(id).name)).toEqual(['Strings', 'Nylon guitar', 'Electric piano', 'Piano']);
    });

    it('is moved by the fewest octaves that let the most of its notes be heard', () => {
        const flute = recordedOf('instrument.flute')!;
        expect(reaching(flute, []).sets).toEqual({});
        expect(reaching(flute, [40, 45]).sets).toEqual({ transpose: 24 });
        expect(reaching(flute, [110]).sets).toEqual({ transpose: -12 });
        expect(written(reaching(recordedOf('instrument.drums')!, [10]))).toBe('instrument.drums');
    });
});

describe('the picker of an instrument', () => {
    it('lists them all, and finds one by any name for it', () => {
        const found = (query: string) => instrumentRows(query).map(({ label }) => label);
        expect(found('')).toEqual(RECORDED.map(({ name }) => name));
        expect(found('rhodes')).toEqual(['Electric piano']);
        expect(found('cello')).toEqual(['Cello']);
        expect(found('zzz')).toEqual([]);
        for (const one of RECORDED) for (const word of wordsOf(one)) expect(found(word), word).toContain(one.name);
    });

    it('is turned through all of them and round, and a drawn voice goes on to what is nearest to it', () => {
        const first = recordedOf('instrument.piano')!;
        let now = turned(first.kind, 0, 1);
        const seen = [first.name];
        while (now.name !== first.name && seen.length < 60) {
            seen.push(now.name);
            now = turned(now.kind, 0, 1);
        }
        expect(seen).toHaveLength(RECORDED.length - DRUM_KITS.size);
        expect(turned('instrument.piano', 0, -1).name).toBe('Synth strings');
        expect(turned('audio.voice', 9, 1).name).toBe('Brass');
    });

    it('goes to another of its sort when that is asked for, and a kit always does', () => {
        expect(otherSound('instrument.bass', 0, 1, true).name).toBe('Double bass');
        expect(otherSound('instrument.synth-bass', 0, 1, true).name).toBe('Bass');
        expect(otherSound('instrument.guitar', 0, 1, true).name).toBe('Acoustic guitar');
        expect(otherSound('instrument.drums', 0, 1).name).toBe('Brushes');
        expect(otherSound('instrument.drum-machine', 0, 1, true).name).toBe('Drums');
        expect(otherSound('instrument.oboe', 0, 1, true).name).toBe(turned('instrument.oboe', 0, 1).name);
    });
});
