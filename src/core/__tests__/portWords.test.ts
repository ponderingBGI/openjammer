/** What a person reads of a port. */

import { describe, expect, it } from 'vitest';
import { VOICE_FAMILIES } from '../liveFaces';
import { choiceAt, isSwitch, portWords, refWords } from '../portWords';
import type { Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const kinds = shipped as unknown as Kind[];

describe('the words of a port', () => {
    it('are plain ones', () => {
        expect(['loop_start', 'per_bar', 'w', 'image2', 'cc', 'rms_left', 's1', 'first_frame'].map(portWords)).toEqual(['Loop start', 'Beats', 'Width', 'Image 2', 'CC', 'RMS left', 'S1', 'First frame']);
        expect(refWords('track-1.keys.row1')).toBe('track-1.keys, row 1');
    });

    it('have no underscore and no name twice on one side of a card', () => {
        for (const kind of kinds) for (const side of [kind.in, kind.out]) {
            const words = side.map(({ name }) => portWords(name));
            expect(words.filter((word) => word.includes('_')), kind.id).toEqual([]);
            expect(new Set(words).size, kind.id).toBe(words.length);
        }
    });
});

describe('what a value chooses among', () => {
    it('is off and on for every switch there is', () => {
        const port = (kind: string, name: string) => kinds.find(({ id }) => id === kind)!.in.find((one) => one.name === name)!;
        for (const [kind, name] of [['audio.voice', 'pedal'], ['audio.string', 'pedal'], ['audio.sampler', 'pedal'], ['audio.soundfont', 'pedal'], ['audio.poly', 'sustain'], ['audio.sampler', 'loop'], ['ctl.transport', 'loop'], ['ctl.transport', 'autoplay'], ['note.arp', 'hold']] as const) expect(isSwitch(port(kind, name).choices), `${kind}.${name}`).toBe(true);
    });

    it('is, for a voice, the families the app has names for', () => {
        expect(kinds.find(({ id }) => id === 'audio.voice')!.in.find(({ name }) => name === 'family')!.choices!.map(portWords)).toEqual([...VOICE_FAMILIES]);
    });

    it('holds a number that is none of them to the nearest', () => {
        const words = ['up', 'down', 'both'];
        expect([-1, 0.4, 1.6, 9, NaN].map((n) => choiceAt(words, n))).toEqual([0, 0, 2, 2, 0]);
    });
});
