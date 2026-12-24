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

    it('hear a song from the output it has for them, which stays wired', () => {
        const wired = model([...SET, ...PHONES, 'wire song.ears -> cue.audio']);
        expect(cueLines(model([...SET, ...PHONES]), 'song')).toEqual(['wire song.ears -> cue.audio']);
        expect(cueLines(wired, 'song')).toBeNull();
        expect(cueLines(wired, 'low')).toEqual(['unwire cue.audio', 'wire low.audio -> cue.audio']);
    });

    it('listen to one song at a time, and to a song no more with a second press', async () => {
        const session = { patch: docFromLines([...SET, 'node next audio.player', ...PHONES]), listens: '' };
        const fired: string[] = [];
        const binding = {
            session: {
                get patch() { return session.patch; },
                watch: async (ref: string) => ({ lines: [{ rest: `${ref} ${ref === `${session.listens}.listening` ? 1 : 0}` }] }),
                fire: async (ref: string) => { fired.push(ref); },
            },
            applyEdit: async (build: (of: unknown) => string[] | null) => {
                const lines = build({ kinds: KINDS, patch: session.patch, layout: docFromLines([]) });
                for (const line of lines ?? []) {
                    if (line.startsWith('unwire ')) session.patch.wires.delete(line.slice(7));
                    else session.patch.wires.set(line.split(' -> ')[1]!, line.slice(5).split(' -> ')[0]!);
                }
            },
            addWanted: async () => null,
        } as unknown as Parameters<typeof cue>[0];
        const card = (id: string) => ({ id }) as Parameters<typeof cue>[1];
        await cue(binding, card('song'));
        expect(fired).toEqual(['song.listen']);
        session.listens = 'song';
        await cue(binding, card('next'));
        expect(fired).toEqual(['song.listen', 'song.listen', 'next.listen']);
        session.listens = 'next';
        await cue(binding, card('next'));
        expect(fired).toEqual(['song.listen', 'song.listen', 'next.listen', 'next.listen']);
        // Another card in its place: the song does not play on unheard.
        await cue(binding, card('low'));
        expect(fired).toHaveLength(5);
        expect(session.patch.wires.get('cue.audio')).toBe('low.audio');
    });

    it('are the one output that is called so, never one the room may hear', () => {
        const outputs = (...names: string[]) => names.map((name) => ({ name, current: name.startsWith('*') }));
        expect(headphonesIn(outputs('*Speakers', 'Headphones (USB)', 'M4 3+4'))).toBe('Headphones (USB)');
        expect(headphonesIn(outputs('*M4', 'M4 3+4', 'HDMI'))).toBeUndefined();
        expect(headphonesIn(outputs('*Headphones', 'Speakers'))).toBeUndefined();
        expect(headphonesIn(outputs('*M4', 'Kopfhörer', 'USB Headset'))).toBeUndefined();
    });
});
