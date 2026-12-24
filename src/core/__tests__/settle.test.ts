/** Where cards stand that nobody gave a place, as in a song an agent wrote (`settle`). */

import { describe, expect, it } from 'vitest';
import type { Position } from '../../engine/types';
import { settle } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: string[], layout: string[] = []) => ({ kinds, patch: docFromLines(patch), layout: docFromLines(layout) });
const voices = (count: number) => Array.from({ length: count }, (_, i) => [`node s${i} instrument.synth`, `node g${i} audio.gain`, `wire s${i}.audio -> g${i}.audio`]).flat();

describe('cards without a place', () => {
    it('stand in columns along the wires, one under the other while they are few', () => {
        const auto = new Map<string, Position>();
        settle(model(voices(2)), auto);
        const [s0, s1, g0] = ['s0', 's1', 'g0'].map((id) => auto.get(id)!);
        expect(s1!.x).toBe(s0!.x);
        expect(s1!.y).toBeGreaterThan(s0!.y);
        expect(g0!.x).toBeGreaterThan(s0!.x);
        expect(g0!.y).toBe(s0!.y);
    });

    it('go on beside each other when they are many, so that all together are wider than tall', () => {
        const auto = new Map<string, Position>();
        settle(model(voices(20)), auto);
        const all = [...auto.values()];
        expect(new Set(all.map(({ x, y }) => `${x} ${y}`)).size).toBe(40);
        expect(Math.max(...all.map(({ x }) => x))).toBeGreaterThan(Math.max(...all.map(({ y }) => y)));
        // What is fed still stands right of all that feeds.
        const of = (letter: string) => [...auto].filter(([id]) => id.startsWith(letter)).map(([, { x }]) => x);
        expect(Math.min(...of('g'))).toBeGreaterThan(Math.max(...of('s')));
    });

    it('come under what has a place, which stays where it is', () => {
        const auto = new Map<string, Position>([['old', { x: 300, y: 10 }]]);
        settle(model(['node old audio.gain', 'node put audio.gain', ...voices(1)], ['node put place x=100 y=500']), auto);
        expect(auto.get('old')).toEqual({ x: 300, y: 10 });
        expect(auto.has('put')).toBe(false);
        expect(auto.get('s0')!.x).toBe(100);
        expect(auto.get('s0')!.y).toBeGreaterThan(500);
    });
});
