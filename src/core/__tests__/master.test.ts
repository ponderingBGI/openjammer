/** The master is the last thing a song goes through: what is brought in, and where it goes. */

import { describe, expect, it } from 'vitest';
import { meterOutputs, stripLines } from '../coreMixer';
import { soundLines } from '../coreSong';
import { faderLines } from '../faderLast';
import { patchAfter } from '../joins';
import { besideLines, heardThrough, masterOf } from '../master';
import { closedLines } from '../passes';
import { joinLines, playsAtOnce } from '../playsAtOnce';
import { deleteLines } from '../projection';
import { docFromLines, emptyDoc, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const START = docFromLines(['node keys keys.in', 'node voice audio.voice', 'node out audio.out', 'wire keys.notes -> voice.notes', 'wire voice.audio -> out.audio']);
const modelOf = (patch: CoreDoc) => ({ patch, kinds, layout: emptyDoc() });
const add = (patch: CoreDoc, kind: string, beside?: string) => {
    const id = `${kind.split('.')[1]}${patch.nodes.has(kind.split('.')[1]!) ? '2' : ''}`;
    const there = patchAfter(patch, [`node ${id} ${kind}`]);
    const lines = beside === undefined ? joinLines(modelOf(there), new Set(), id) : playsAtOnce(modelOf(patch), new Set(), kind, new Map(), beside)!;
    return patchAfter(there, lines);
};
/** The way of the sound of `from`, by the nodes it goes through. */
const way = (patch: CoreDoc, from: string): string => {
    const next = [...patch.wires].filter(([, by]) => by === `${from}.audio`).map(([to]) => way(patch, to.split('.')[0]!));
    return next.length ? `${from} ${next.sort().join(' | ')}` : from;
};

describe('the master', () => {
    const song = add(START, 'audio.master');

    it('goes right before the speaker, once', () => {
        expect(way(song, 'voice')).toBe('voice master out');
        expect(masterOf(song, 'out')).toBe('master');
        expect(playsAtOnce(modelOf(song), new Set(), 'audio.master')).toBeNull();
        expect(playsAtOnce(modelOf(docFromLines(['node out audio.out'])), new Set(), 'audio.master')).toBeNull();
    });

    it('takes in what is added later, and all of its effects stand before it', () => {
        expect(way(add(song, 'audio.poly'), 'poly')).toBe('poly mix master out');
        for (const beside of [undefined, 'out', 'master']) expect(way(add(song, 'audio.reverb', beside), 'voice'), String(beside)).toBe('voice reverb master out');
        const track = patchAfter(song, ['node t timeline.track']);
        const heard = patchAfter(track, soundLines(track, 't', kinds));
        expect(way(heard, 't')).toBe('t t-pan t-gain mix master out');
    });

    it('is still found when a cable is drawn past it by hand', () => {
        const past = patchAfter(song, ['node b audio.sine', 'node m audio.mix', 'unwire out.audio', 'wire master.audio -> m.a', 'wire b.audio -> m.b', 'wire m.audio -> out.audio']);
        expect(heardThrough(past, 'out')).toBe('master.audio');
        expect(heardThrough(START, 'out')).toBe('out.audio');
    });

    it('is recorded as it leaves', () => {
        // With no cable it hears what goes into the speaker: what leaves the master.
        expect(way(add(song, 'audio.recorder'), 'voice')).toBe('voice master out');
        expect(way(add(song, 'audio.recorder', 'voice'), 'voice')).toBe('voice master out | recorder');
    });

    it('is no part of a track, also while there is only one', () => {
        const track = patchAfter(song, ['node t timeline.track', 'unwire voice.notes', 'wire keys.notes -> t.input', 'wire t.notes -> voice.notes']);
        const { lines } = stripLines(track, 't', new Set(), kinds);
        const mixed = patchAfter(track, [...lines, ...faderLines(track, kinds, lines)]);
        expect(way(mixed, 'voice')).toBe('voice t-pan t-gain master out');
        // An effect of the track's: its level stands behind that, and before the master.
        const wet = ['node rev audio.reverb', 'unwire master.audio', 'wire t-gain.audio -> rev.audio', 'wire rev.audio -> master.audio'];
        expect(way(patchAfter(mixed, [...wet, ...faderLines(mixed, kinds, wet)]), 'voice')).toBe('voice rev t-pan t-gain master out');
    });

    it('leaves the level of a track that had the speaker to itself before it', () => {
        const alone = patchAfter(START, ['node t timeline.track', 'wire t.gain -> out.volume', 'wire t.muted -> out.mute', 'wire t.notes -> voice.notes']);
        const mastered = add(alone, 'audio.master');
        expect(way(mastered, 'voice')).toBe('voice t-gain master out');
        expect(mastered.wires.has('out.volume')).toBe(false);
        expect(mastered.wires.get('t-gain.gain')).toBe('t.level');
    });

    it('closes the cable behind it when it goes', () => {
        const lines = deleteLines(modelOf(song) as never, ['master']);
        expect(way(patchAfter(song, [...closedLines(modelOf(song), new Set(['master'])), ...lines]), 'voice')).toBe('voice out');
    });

    it('takes a finished song beside the own one, which is no part of its sound', () => {
        const track = patchAfter(song, ['node done timeline.track']);
        expect(besideLines(patchAfter(START, ['node done timeline.track']), 'done')).toEqual([]);
        const beside = patchAfter(track, besideLines(track, 'done'));
        expect(beside.wires.get('master.against')).toBe('done.audio');
        expect(besideLines(beside, 'done')).toEqual([]);
        const arrangement = { name: '', tempoBpm: 120, graph: { nodes: [], connections: [] }, tracks: [{ id: 'done', ref: 'done', clips: [], aside: true }] };
        expect(meterOutputs(beside, arrangement, undefined, kinds).get('done')).toEqual(['done.audio']);
        expect(way(beside, 'voice')).toBe('voice master out');
    });
});
