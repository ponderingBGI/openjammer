/** What is drawn of a project that is not open. */

import { describe, expect, it } from 'vitest';
import kinds from './fixtures/kinds';
import { keptIn, lookOf } from '../sheetLook';

const KINDS = new Map(kinds.map((kind) => [kind.id, kind]));
const patch = ['node keys keys.in', 'node synth instrument.synth', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio'].join('\n');
const layout = ['node keys place x=10 y=20', 'node synth place x=300 y=20 text="Bass"', 'node out place x=600 y=40'].join('\n');

describe('lookOf', () => {
    it('has the cards where they stand, under their own names, and what goes from one to the other', () => {
        const { cards, cables, song } = lookOf(keptIn({ patch, layout }), KINDS);
        expect(cards.map(({ id, x, y, kind }) => [id, x, y, kind?.id])).toEqual([['keys', 10, 20, 'keys.in'], ['synth', 300, 20, 'instrument.synth'], ['out', 600, 40, 'audio.out']]);
        expect(cards[1]!.name).toBe('Bass');
        for (const { width, height } of cards) expect(Math.min(width, height)).toBeGreaterThan(60);
        expect(cables.map(({ from, to, sound }) => [from, to, sound])).toEqual([['keys', 'synth', false], ['synth', 'out', true]]);
        expect(song).toBeNull();
    });

    it('is drawn of nothing at all as well', () => {
        expect(lookOf(keptIn({ patch: '', layout: '' }), KINDS)).toEqual({ cards: [], cables: [], song: null });
    });

    it('has the tracks of its song', () => {
        const lines = ['node t track name="Bass line" order=0', 'node m midi name="M" len=3840', 'node c clip track="t" source="m" at=0 len=3840'].join('\n');
        const { song } = lookOf(keptIn({ patch, layout, song: lines }), KINDS);
        expect(song!.tracks.map(({ name, clips }) => [name, clips.length])).toEqual([['Bass line', 1]]);
    });
});
