/** The keys of the computer on drums and pads: a column of letters is one of them. */

import { describe, expect, it } from 'vitest';
import { drumsUnder } from '../keysOnDrums';
import { docFromLines } from '../protocol';

const under = (...lines: string[]) => drumsUnder({ patch: docFromLines(['node keys keys.in', ...lines]) }, 'keys');
const zone = (at: number, root: number) => `zone${at}=blob:${'a'.repeat(64)}:audio/wav root${at}=${root}`;

describe('what the keys of the computer hit', () => {
    it('is the drum kit they play, the kick first, also through its track', () => {
        expect(under('node kit audio.drums', 'wire keys.notes -> kit.notes')).toEqual({ card: 'kit', keys: [36, 38, 42, 46, 39, 41, 45, 48, 49, 51] });
        expect(under('node beat timeline.track', 'node kit audio.drums', 'wire keys.notes -> beat.input', 'wire beat.notes -> kit.notes')?.card).toBe('kit');
    });

    it('is the pads of a card of sounds, where each lies on the keyboard', () => {
        const pads = (more: string) => under(`node pads audio.sampler ${zone(1, 60)} ${zone(2, 62)} ${more}`, 'wire keys.notes -> pads.notes');
        expect(pads('pedal=1')).toEqual({ card: 'pads', keys: [60, 62] });
        expect(pads('pedal=1 transpose=12')?.keys).toEqual([48, 50]);
        // One spread over the keyboard is played as an instrument.
        expect(pads('pedal=0')).toBeUndefined();
    });

    it('is nothing beside another instrument, with something between, or loose: a piano is asked for there', () => {
        const kit = ['node kit audio.drums', 'wire keys.notes -> kit.notes'];
        expect(under(...kit, 'node synth audio.poly', 'wire keys.notes -> synth.notes')).toBeUndefined();
        expect(under('node up note.transpose', 'node kit audio.drums', 'wire keys.notes -> up.notes', 'wire up.notes -> kit.notes')).toBeUndefined();
        expect(under('node kit audio.drums')).toBeUndefined();
    });
});
