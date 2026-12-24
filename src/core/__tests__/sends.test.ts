/** An effect that tracks share, in the patch alone: what goes there is taken behind each level, once, and leaves nothing behind. */

import { describe, expect, it } from 'vitest';
import { backstage, throughCables } from '../backstage';
import { instrumentLines, takenOutLines, untrackLines } from '../coreSong';
import { faderLines } from '../faderLast';
import { patchAfter } from '../joins';
import { docFromLines, emptyDoc, type CoreDoc, type Kind } from '../protocol';
import { canSend, sendLines, sendsOf } from '../sends';
import { goesTo, groupLines } from '../trackGroups';
import shipped from './fixtures/kinds.json';

const kinds = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const free = (base: string, patch: CoreDoc) => {
    let id = base;
    for (let n = 2; patch.nodes.has(id); n++) id = `${base}-${n}`;
    return id;
};
const strip = (track: string, from: string) => [
    `node ${track} timeline.track`, `node ${from} audio.poly`, `node ${track}-pan audio.pan`, `node ${track}-gain audio.gain glide=0.01`,
    `wire ${track}.notes -> ${from}.notes`, `wire ${from}.audio -> ${track}-pan.audio`, `wire ${track}-pan.audio -> ${track}-gain.audio`,
    `wire ${track}.pan -> ${track}-pan.pan`, `wire ${track}.level -> ${track}-gain.gain`,
];
const BAND = docFromLines(['node out audio.out', ...strip('bass', 'b'), ...strip('keys', 'k'), 'node mix audio.mix', 'wire bass-gain.audio -> mix.a', 'wire keys-gain.audio -> mix.b', 'wire mix.audio -> out.audio']);
/** A reverb, `room`, that `hears` these tracks from the start. */
const shared = (patch: CoreDoc, ...hears: string[]) => {
    const made = patchAfter(patch, ['node room timeline.track']);
    return patchAfter(made, instrumentLines(made, emptyDoc(), [{ node: 'room', name: 'Reverb', voice: 'audio.reverb mix=1', hears }], kinds));
};
const send = (patch: CoreDoc, track: string, amount: number, stays?: boolean) => patchAfter(patch, sendLines({ patch, kinds }, track, 'room', amount, free, stays));
const amounts = (patch: CoreDoc, to = 'room') => Object.fromEntries([...sendsOf(patch).get(to) ?? []].map(([track, sends]) => [track, sends.map(({ amount }) => amount)]));
const text = ({ nodes, wires }: CoreDoc) => [...[...nodes].map(([id, { kind, sets }]) => `${id} ${kind} ${[...sets].join(' ')}`), ...[...wires].map(([to, from]) => `${from} > ${to}`)].sort();
const BOTH = shared(BAND, 'bass', 'keys');

describe('an effect that tracks share', () => {
    it('is heard beside the tracks, with a part of each from behind its level', () => {
        expect(amounts(BOTH)).toEqual({ bass: [0.25], keys: [0.25] });
        expect(BOTH.wires.get('reverb.audio')).toBe('room.audio');
        for (const { node } of [...sendsOf(BOTH).get('room')!.values()].flat()) expect(BOTH.wires.get(`${node}.audio`)).toMatch(/-gain\.audio$/);
        // Where all of a sound goes is what it was, and the effect goes there too.
        for (const track of ['bass', 'keys', 'room']) expect(goesTo({ patch: BOTH, kinds }, track)).toEqual(['out.audio']);
    });

    it('is seen as the cables they are, from each instrument to the effect', () => {
        const cables = throughCables(BOTH, backstage(BOTH));
        expect(cables.filter(({ to }) => to === 'reverb.audio').map(({ from }) => from).sort()).toEqual(['b.audio', 'k.audio']);
        expect(cables.filter(({ to }) => to === 'out.audio').map(({ from }) => from).sort()).toEqual(['b.audio', 'k.audio', 'reverb.audio']);
        // With none that sends there, only the song knows that the track is no card.
        const alone = shared(BAND);
        expect(backstage(alone).has('room')).toBe(false);
        expect(backstage(alone, emptyDoc(), docFromLines(['node room track shared=1'])).has('room')).toBe(true);
    });

    it('is given more or less, and none takes the cable away unless a hand is still on it', () => {
        expect(amounts(send(BOTH, 'bass', 0.5))).toEqual({ bass: [0.5], keys: [0.25] });
        expect(amounts(send(BOTH, 'bass', 0, true))).toEqual({ bass: [0], keys: [0.25] });
        const none = send(send(BOTH, 'bass', 0), 'keys', 0);
        expect(text(none)).toEqual(text(shared(BAND)));
        expect(amounts(send(none, 'keys', 0.1))).toEqual({ keys: [0.1] });
    });

    it('takes a track that has a speaker of its own', () => {
        const own = docFromLines(['node out audio.out', 'node solo timeline.track', 'node s audio.poly', 'node pan audio.pan', 'wire solo.notes -> s.notes', 'wire s.audio -> pan.audio', 'wire solo.pan -> pan.pan', 'wire pan.audio -> out.audio', 'wire solo.gain -> out.volume', 'wire solo.muted -> out.mute']);
        const made = shared(own, 'solo');
        expect(amounts(made)).toEqual({ solo: [0.25] });
        // The speaker is everyone's now, and turned by no one track.
        expect(made.wires.has('out.volume')).toBe(false);
    });

    it('never comes round to itself', () => {
        const two = patchAfter(BOTH, ['node echo timeline.track']);
        const both = patchAfter(two, instrumentLines(two, emptyDoc(), [{ node: 'echo', name: 'Delay', voice: 'audio.delay mix=1', hears: ['bass', 'room'] }], kinds));
        expect(amounts(both, 'echo')).toEqual({ bass: [0.25], room: [0.25] });
        expect([canSend(both, 'echo', 'room'), canSend(both, 'keys', 'echo'), canSend(both, 'room', 'room')]).toEqual([false, true, false]);
        expect(sendLines({ patch: both, kinds }, 'echo', 'room', 1, free)).toEqual([]);
    });

    it('stays where it is when an effect comes onto the track, and when the track goes into a group', () => {
        const put = ['node fx audio.distortion', 'wire bass-gain.audio -> fx.audio', ...[...BOTH.wires].filter(([to, from]) => from === 'bass-gain.audio' && !to.includes('send')).flatMap(([to]) => [`unwire ${to}`, `wire fx.audio -> ${to}`])];
        const after = patchAfter(patchAfter(BOTH, put), faderLines(BOTH, kinds, put));
        expect(after.wires.get('bass-pan.audio')).toBe('fx.audio');
        expect(amounts(after)).toEqual({ bass: [0.25], keys: [0.25] });
        const grouped = patchAfter(BOTH, ['node low timeline.track']);
        const inside = patchAfter(grouped, groupLines({ patch: grouped, layout: emptyDoc(), kinds }, [{ node: 'bass', into: 'low' }], free));
        expect(goesTo({ patch: inside, kinds }, 'bass')).toEqual(['low.sound']);
        expect(amounts(inside)).toEqual({ bass: [0.25], keys: [0.25] });
        // The group sends too, beside what is in it.
        expect(amounts(send(inside, 'low', 0.1))).toEqual({ bass: [0.25], keys: [0.25], low: [0.1] });
    });

    it('goes with its effect, and leaves the tracks as they were', () => {
        const gone = patchAfter(BOTH, takenOutLines(BOTH, emptyDoc(), ['room'], [], new Set(), { of: ['room'], kinds }));
        expect(text(gone)).toEqual(text(BAND));
        const without = patchAfter(BOTH, takenOutLines(BOTH, emptyDoc(), ['keys']));
        expect(amounts(without)).toEqual({ bass: [0.25] });
        expect(untrackLines(BAND, 'room')).toEqual([]);
        // Undo wires it as it was, and nothing makes it a second time.
        expect(instrumentLines(BOTH, emptyDoc(), [{ node: 'room', name: 'Reverb', voice: 'audio.reverb mix=1', hears: ['bass', 'keys'] }], kinds)).toEqual([]);
    });
});
