/**
 * What the timeline uses is no card on the canvas, and the cables through it
 * are drawn as the one the hand made; a track taken out leaves the patch as it
 * was before it.
 */

import { describe, expect, it } from 'vitest';
import type { Arrangement } from '../../song/types';
import { afterStrip, backstage, throughCables, throughTrack } from '../backstage';
import { clickLines, idleTransportLines, soundLines, trackPatchLines, untrackLines } from '../coreSong';
import { deleteLines, emptyOverlay, projectGraph } from '../projection';
import { applyOp, docFromLines, parseOp, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

const PLAYED = [
    'node keys keys.in',
    'node synth audio.poly',
    'node out audio.out',
    'wire keys.notes -> synth.notes',
    'wire synth.audio -> out.audio',
];

const song = (...tracks: Array<{ id: string; ref: string }>): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    tracks: tracks.map((track) => ({ ...track, clips: [] })),
});

function change(patch: CoreDoc, lines: string[]): CoreDoc {
    for (const line of lines) applyOp(patch, parseOp(line)!);
    return patch;
}
const track = (patch: CoreDoc, id = 't1', ref = 'synth') => change(patch, trackPatchLines(song({ id, ref }), patch, new Set(), undefined, KINDS).lines);
const cards = (patch: CoreDoc) => projectGraph({ kinds: KINDS, patch, layout: docFromLines([]) }, emptyOverlay());

describe('the timeline behind the canvas', () => {
    it('shows the same cards and cables with a track as without one', () => {
        const before = cards(docFromLines(PLAYED));
        const patch = track(docFromLines(PLAYED));
        expect(patch.nodes.size).toBeGreaterThan(3);

        const after = cards(patch);
        expect([...after.nodes.keys()].sort()).toEqual([...before.nodes.keys()].sort());
        const ends = (slice: typeof after) => [...slice.connections.values()].map((wire) => `${wire.sourceNodeId}.${wire.sourcePortId} -> ${wire.targetNodeId}.${wire.targetPortId}`).sort();
        expect(ends(after)).toEqual(ends(before));
    });

    it('knows each cable by the wire that goes when it is pulled out', () => {
        const patch = track(docFromLines(PLAYED));
        expect(throughCables(patch, backstage(patch))).toEqual(expect.arrayContaining([
            { id: 't1.input', from: 'keys.notes', to: 'synth.notes', track: 't1' },
            { id: 'out.audio', from: 'synth.audio', to: 'out.audio' },
        ]));
    });

    it('shows a cable to each instrument a track plays', () => {
        const patch = change(track(docFromLines(PLAYED)), ['node lead audio.poly', 'wire t1.notes -> lead.notes']);
        expect(throughCables(patch, backstage(patch))).toEqual(expect.arrayContaining([
            { id: 't1.input', from: 'keys.notes', to: 'synth.notes', track: 't1' },
            { id: 'lead.notes', from: 'keys.notes', to: 'lead.notes', track: 't1' },
        ]));
    });

    it('goes with the instrument it was the mix of', () => {
        const patch = track(docFromLines(PLAYED));
        change(patch, deleteLines({ kinds: KINDS, patch, layout: docFromLines([]) }, ['synth']));
        expect([...patch.nodes.keys()].sort()).toEqual(['keys', 'out', 't1', ...[...patch.nodes.keys()].filter((id) => patch.nodes.get(id)!.kind === 'ctl.transport')].sort());
    });

    it('takes a cable dropped on an instrument to its track, and a sound from behind its mix', () => {
        const patch = track(docFromLines(PLAYED));
        expect(throughTrack(patch, 'synth.notes')).toBe('t1.input');
        expect(throughTrack(patch, 'out.audio')).toBe('out.audio');
        const heard = patch.wires.get('out.audio')!;
        expect(heard).not.toBe('synth.audio');
        expect(afterStrip(patch, 'synth.audio')).toBe(heard);
        expect(afterStrip(patch, 'keys.notes')).toBe('keys.notes');
    });

    it('keeps the card of a track that plays nothing, and of a transport something else reads', () => {
        const patch = docFromLines(['node beat ctl.transport', 'node t1 timeline.track', 'wire beat.beat -> t1.clock']);
        expect(backstage(patch).size).toBe(0);

        const shared = track(docFromLines([...PLAYED, 'node beat ctl.transport', 'node lfo ctl.lfo', 'wire beat.beat -> lfo.rate']));
        expect(backstage(shared).has('t1')).toBe(true);
        expect(backstage(shared).has('beat')).toBe(false);
    });

    it('keeps the metronome and its count-in off the canvas, but not a click the hand wired', () => {
        const patch = track(docFromLines(PLAYED));
        change(patch, clickLines(patch, 'transport', true));
        expect([...patch.nodes.values()].filter(({ kind }) => kind === 'audio.click')).toHaveLength(2);
        const left = [...patch.nodes.keys()].filter((id) => !backstage(patch).has(id));
        expect(left).toEqual([...docFromLines(PLAYED).nodes.keys()]);

        const own = docFromLines(['node tick audio.click', 'node out audio.out', 'wire tick.audio -> out.audio']);
        expect(backstage(own).size).toBe(0);
    });

    it('leaves the level of the speaker to the hand', () => {
        const patch = track(docFromLines(PLAYED));
        expect(patch.wires.has('out.volume')).toBe(false);
        expect(patch.wires.has('out.mute')).toBe(false);
    });

    it('takes a track out again as if it had never been there', () => {
        const patch = track(docFromLines(PLAYED));
        change(patch, untrackLines(patch, 't1'));
        const { wires, nodes } = docFromLines(PLAYED);
        expect(new Map(patch.wires)).toEqual(new Map(wires));
        // Only the clock stays, for the next track.
        expect([...patch.nodes.keys()].filter((id) => !nodes.has(id))).toEqual(['transport']);
        expect(untrackLines(patch, 'synth')).toEqual([]);
    });

    it('leaves no transport behind with the last track, but keeps one that has a place on the canvas or a listener', () => {
        const patch = docFromLines(['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
        track(patch);
        const nowhere = docFromLines([]);
        const clock = [...patch.nodes].find(([, { kind }]) => kind === 'ctl.transport')![0];
        expect(idleTransportLines(patch, nowhere, new Set(['t1']))).toEqual([`del ${clock}`]);
        expect(idleTransportLines(patch, nowhere, new Set())).toEqual([]);
        expect(idleTransportLines(patch, docFromLines([`node ${clock} place x=0 y=0`]), new Set(['t1']))).toEqual([]);
    });
});

describe('a track that holds only sounds', () => {
    const SOUND = { id: 'a', kind: 'audio' as const, name: 'Kick', assetId: 'a', frames: 1, sampleRate: 1, channels: 1 };
    const kick: Arrangement = { ...song(), sources: { a: SOUND }, tracks: [{ id: 'k', ref: 'k', clips: [{ id: 'c', sourceId: 'a', startTick: 0, lengthTick: 1 }] }] };

    it('is heard, and puts no card on the canvas', () => {
        const patch = track(docFromLines(PLAYED));
        const before = cards(patch);
        change(patch, trackPatchLines(kick, patch, new Set(), undefined, KINDS).lines);
        change(patch, soundLines(patch, 'k'));
        expect(patch.wires.get('k-sound.audio')).toBe('k-sound-pan.audio');
        expect(patch.nodes.has('k-voice')).toBe(false);
        expect(cards(patch)).toEqual(before);
        // Heard already: nothing more to do.
        expect(soundLines(patch, 'k')).toEqual([]);
        change(patch, untrackLines(patch, 'k'));
        expect([...patch.nodes.keys()].filter((id) => id.startsWith('k-') || id === 'k')).toEqual([]);
    });

    it('shows its output once something else is wired into it', () => {
        const patch = docFromLines(PLAYED);
        change(patch, trackPatchLines(kick, patch, new Set(['synth']), undefined, KINDS).lines);
        change(patch, soundLines(patch, 'k'));
        expect(backstage(patch).has('k-sound')).toBe(true);
        change(patch, ['wire synth.audio -> k-sound.audio2']);
        expect(backstage(patch).has('k-sound')).toBe(false);
    });
});

describe('a second instrument the keys play', () => {
    const TWO = [...PLAYED, 'node pads keys.in', 'node drums audio.poly', 'wire pads.notes -> drums.notes', 'wire drums.audio -> out.audio2'];

    it('gets its own track in its own wire', () => {
        const patch = track(track(docFromLines(TWO)), 't2', 'drums');
        expect(patch.wires.get('t2.input')).toBe('pads.notes');
        expect(patch.wires.get('drums.notes')).toBe('t2.notes');
        expect(patch.wires.get('synth.notes')).toBe('t1.notes');
    });
});
