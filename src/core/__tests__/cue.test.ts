/** Hearing a card in the headphones, and which output they are on. */

import { describe, expect, it } from 'vitest';
import { headphonesIn } from '../coreAudioSettings';
import { cue, cueLines } from '../cue';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: string[]) => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) });

const SET = ['node song audio.player', 'node low audio.gain', 'node out audio.out', 'wire song.audio -> low.audio', 'wire low.audio -> out.audio'];
const PHONES = ['node cue audio.cue'];

describe('the headphones', () => {
    it('hear another card in place of the last, and the same one no more', () => {
        const hearing = model([...SET, 'node bass audio.sine', ...PHONES, 'wire low.audio -> cue.audio']);
        expect(cueLines(hearing, 'bass')).toEqual(['unwire cue.audio', 'wire bass.audio -> cue.audio']);
        expect(cueLines(hearing, 'low')).toEqual(['unwire cue.audio']);
        expect(cueLines(model([...SET, ...PHONES]), 'low')).toEqual(['wire low.audio -> cue.audio']);
        expect(cueLines(hearing, 'out')).toBeNull();
        expect(cueLines(model(SET), 'song')).toBeNull();
    });

    it('keep the voice of the assistant over whatever they hear', () => {
        const talk = [...SET, ...PHONES, 'node talk audio.talkback', 'wire talk.ears -> cue.audio'];
        expect(cueLines(model(talk), 'song')).toEqual(['wire song.ears -> talk.mix']);
        expect(cueLines(model([...talk, 'wire song.ears -> talk.mix']), 'low')).toEqual(['unwire talk.mix', 'wire low.audio -> talk.mix']);
        expect(cueLines(model(talk), 'talk')).toBeNull();
    });

    it('hear a song from the output it has for them, which stays wired', () => {
        const wired = model([...SET, ...PHONES, 'wire song.ears -> cue.audio']);
        expect(cueLines(model([...SET, ...PHONES]), 'song')).toEqual(['wire song.ears -> cue.audio']);
        expect(cueLines(wired, 'song')).toBeNull();
        expect(cueLines(wired, 'low')).toEqual(['unwire cue.audio', 'wire low.audio -> cue.audio']);
    });

    it('are told to listen once the song is on them, and no more by a second press', async () => {
        const patch = docFromLines([...SET, 'node next audio.player', ...PHONES]);
        const fired: string[] = [];
        const binding = {
            session: { patch, fire: async (ref: string) => { fired.push(ref); } },
            applyEdit: async (build: (of: unknown) => string[] | null) => {
                for (const line of build({ kinds: KINDS, patch, layout: docFromLines([]) }) ?? []) {
                    if (line.startsWith('unwire ')) patch.wires.delete(line.slice(7));
                    else patch.wires.set(line.split(' -> ')[1]!, line.slice(5).split(' -> ')[0]!);
                }
            },
            addWanted: async () => null,
        } as unknown as Parameters<typeof cue>[0];
        const press = (id: string) => cue(binding, { id } as Parameters<typeof cue>[1]);
        await press('song');
        await press('song');
        await press('next');
        expect(fired).toEqual(['song.listen', 'song.listen', 'next.listen']);
        // No song: its sound goes there as it is.
        await press('low');
        expect(fired).toHaveLength(3);
        expect(patch.wires.get('cue.audio')).toBe('low.audio');
    });

    it('are the one output that is called so, never one the room may hear', () => {
        const outputs = (...names: string[]) => names.map((name) => ({ name, current: name.startsWith('*') }));
        expect(headphonesIn(outputs('*Speakers', 'Headphones (USB)', 'M4 3+4'))).toBe('Headphones (USB)');
        expect(headphonesIn(outputs('*M4', 'M4 3+4', 'HDMI'))).toBeUndefined();
        expect(headphonesIn(outputs('*Headphones', 'Speakers'))).toBeUndefined();
        expect(headphonesIn(outputs('*M4', 'Kopfhörer', 'USB Headset'))).toBeUndefined();
    });
});
