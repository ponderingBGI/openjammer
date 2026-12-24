/** Hearing a card in the headphones, and which output they are on. */

import { describe, expect, it } from 'vitest';
import { headphonesIn } from '../coreAudioSettings';
import { cueLines } from '../cue';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: string[]) => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) });

const SET = ['node song audio.player', 'node low audio.gain', 'node out audio.out', 'wire song.audio -> low.audio', 'wire low.audio -> out.audio'];
const PHONES = ['node cue audio.cue'];

describe('the headphones', () => {
    it('hear another card in place of the last, and the same one no more', () => {
        const hearing = model([...SET, ...PHONES, 'wire song.audio -> cue.audio']);
        expect(cueLines(hearing, 'low')).toEqual(['unwire cue.audio', 'wire low.audio -> cue.audio']);
        expect(cueLines(hearing, 'song')).toEqual(['unwire cue.audio']);
        expect(cueLines(model([...SET, ...PHONES]), 'song')).toEqual(['wire song.audio -> cue.audio']);
        expect(cueLines(hearing, 'out')).toBeNull();
        expect(cueLines(model(SET), 'song')).toBeNull();
    });

    it('are the one output that is called so, never one the room may hear', () => {
        const outputs = (...names: string[]) => names.map((name) => ({ name, current: name.startsWith('*') }));
        expect(headphonesIn(outputs('*Speakers', 'Headphones (USB)', 'M4 3+4'))).toBe('Headphones (USB)');
        expect(headphonesIn(outputs('*M4', 'M4 3+4', 'HDMI'))).toBeUndefined();
        expect(headphonesIn(outputs('*Headphones', 'Speakers'))).toBeUndefined();
        expect(headphonesIn(outputs('*M4', 'Kopfhörer', 'USB Headset'))).toBeUndefined();
    });
});
