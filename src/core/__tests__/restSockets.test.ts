/** Which sockets a card shows until it is opened. */

import { describe, expect, it } from 'vitest';
import { restSockets } from '../restSockets';

const KEYS = [{ id: 'bend', value: true }, { id: 'notes', value: false }, { id: 'sustain', value: true }];
const ends = (to: Record<string, string[]>) => new Map(Object.entries(to).map(([port, nodes]) => [port, new Set(nodes)]));

describe('the sockets of a card at rest', () => {
    it('are one for each place a cable goes, notes speaking for the pedal beside them', () => {
        const { shown, goesIn } = restSockets('out', KEYS, ends({ bend: ['synth'], notes: ['synth'], sustain: ['piano'] }));
        expect([...shown].sort()).toEqual(['notes', 'sustain']);
        expect(Object.fromEntries(goesIn)).toEqual({ bend: 'notes' });
        // The notes of two keyboards, the wheel of one.
        expect([...restSockets('in', KEYS, ends({ notes: ['keys', 'pads'], bend: ['keys'] })).shown]).toEqual(['notes']);
    });

    it('are the one a cable would start from when there is none, and never a dial', () => {
        expect([...restSockets('in', KEYS, new Map()).shown]).toEqual(['notes']);
        expect([...restSockets('in', KEYS.slice(0, 1), new Map()).shown]).toEqual([]);
        expect([...restSockets('out', KEYS.slice(0, 1), new Map()).shown]).toEqual(['bend']);
    });

    it('are always the notes of an instrument, also where a sound input comes first or only a dial is wired', () => {
        const plugin = [{ id: 'audio', value: false }, { id: 'notes', value: false, notes: true }, { id: 'tone', value: true }];
        expect([...restSockets('in', plugin, new Map()).shown]).toEqual(['notes']);
        expect([...restSockets('in', plugin, ends({ tone: ['lfo'] })).shown]).toEqual(['notes', 'tone']);
        expect([...restSockets('in', plugin, ends({ audio: ['mic'] })).shown]).toEqual(['notes', 'audio']);
    });

    it('are the picture of a card that takes one, which no dial sets', () => {
        const ports = [{ id: 'name', value: true }, { id: 'picture', value: true, picture: true }];
        expect([...restSockets('in', ports, new Map()).shown]).toEqual(['picture']);
    });
});
