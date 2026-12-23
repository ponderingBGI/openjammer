/** The one table of what plays an instrument, against the kinds that ship. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { INSTRUMENT_DEFINITIONS } from '../../audio/instrumentCatalog';
import { noteLabel } from '../../components/controls/noteNames';
import { choiceOf, instrumentRows, turned } from '../coreInstruments';
import type { Kind } from '../protocol';
import { DRUM_KIT, GM_PROGRAMS, playsOld, playsProgram, reaching, RECORDED, recordedOf, SYNTHS, wordsOf, written } from '../recorded';
import shipped from './fixtures/kinds.json';

const CORE = join(import.meta.dirname, '../../../core');
const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

describe('the recorded instruments', () => {
    it('are the ones that ship', () => {
        const addon = readFileSync(join(CORE, 'addons/instruments/addon.oj'), 'utf8');
        const ship = [...addon.matchAll(/^kind\s+(instrument\.\S+)/gm)].map(([, kind]) => kind);
        expect(RECORDED.map(({ kind }) => kind).sort()).toEqual(ship.sort());
        for (const { kind, sets } of [...RECORDED, ...SYNTHS]) expect(kinds.get(kind)!.in.map(({ name }) => name)).toEqual(expect.arrayContaining(['notes', ...Object.keys(sets)]));
    });

    it('sound on the keys their READMEs say', () => {
        for (const { kind, keys } of RECORDED.filter((one) => one !== DRUM_KIT)) {
            expect(readFileSync(join(CORE, 'kinds', kind, 'README.md'), 'utf8')).toContain(`It plays ${keys.map(noteLabel).join(' to ')}.`);
        }
    });

    it('have a name each, that no other thing on the canvas has', () => {
        const names = [...RECORDED, ...SYNTHS].map(({ name }) => name);
        expect(new Set(names).size).toBe(names.length);
    });
});

describe('what an instrument is played by', () => {
    it('is a recording for every program of General MIDI but the synths', () => {
        expect(GM_PROGRAMS).toHaveLength(128);
        GM_PROGRAMS.forEach((_, program) => {
            const { kind } = playsProgram(program);
            expect(Boolean(recordedOf(kind)), `program ${program}`).toBe(program < 80 || program > 103);
        });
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
    it('lists the recordings by family and then the synths, and finds one by any name for it', () => {
        expect(instrumentRows('').map(({ label, rows }) => [label, rows.length])).toEqual([['Keys', 5], ['Guitar and bass', 5], ['Strings', 4], ['Brass', 3], ['Winds', 5], ['Mallets', 5], ['Drums', 1], ['Synths', 2]]);
        const found = (query: string) => instrumentRows(query).flatMap(({ rows }) => rows.map(({ label }) => label));
        expect(found('rhodes')).toEqual(['Electric piano']);
        expect(found('cello')).toEqual(['Strings']);
        expect(found('zzz')).toEqual([]);
        for (const one of RECORDED) for (const word of wordsOf(one)) expect(found(word), word).toContain(one.name);
    });

    it('is turned through all of them and round, and a drawn voice goes on to what is nearest to it', () => {
        const first = choiceOf('instrument.piano')!;
        let now = turned(first.kind, 0, 1);
        const seen = [first.name];
        while (now.name !== first.name && seen.length < 40) {
            seen.push(now.name);
            now = turned(now.kind, now.sets.family ?? 0, 1);
        }
        expect(seen).toHaveLength(RECORDED.length - 1 + SYNTHS.length);
        expect(turned('instrument.piano', 0, -1).name).toBe('Pad');
        expect(turned('audio.voice', 9, 1).name).toBe('Brass');
        expect(choiceOf('audio.voice', 9)).toBeUndefined();
    });
});
