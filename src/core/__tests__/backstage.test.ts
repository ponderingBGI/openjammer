/**
 * What the timeline uses is no card on the canvas, and the cables through it
 * are drawn as the one the hand made; a track taken out leaves the patch as it
 * was before it.
 */

import { describe, expect, it, onTestFinished } from 'vitest';
import type { Arrangement } from '../../song/types';
import { useGraphStore } from '../../store/graphStore';
import { afterStrip, backstage, throughCables, throughTrack } from '../backstage';
import { clickLines, idleTransportLines, instrumentLines, soundCardLines, soundLines, takenOutLines, trackPatchLines, untrackLines } from '../coreSong';
import { patchAfter } from '../joins';
import { handedOn } from '../keyboardInHand';
import { deleteLines, emptyOverlay, projectGraph } from '../projection';
import { applyOp, docFromLines, parseOp, type CoreDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

const PLAYED = [
    'node keys keys.in',
    'node synth audio.poly',
    'node out audio.out',
    'wire keys.notes -> synth.notes',
    'wire synth.audio -> out.audio',
];

const song = (...tracks: Array<{ id: string; ref: string; name?: string; voice?: string }>): Arrangement => ({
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

    it('has a clock that was in the patch before the song wait for Play, unless somebody said how it begins', () => {
        const clocked = (...clock: string[]) => docFromLines([...PLAYED, ...clock]);
        const autoplay = (patch: CoreDoc) => patch.nodes.get('beat')?.sets.get('autoplay');
        const lines = (patch: CoreDoc, ...tracks: { id: string; ref: string }[]) => trackPatchLines(song(...tracks), patch, new Set(), undefined, KINDS).lines.filter((line) => line.startsWith('set beat.'));

        const patch = clocked('node beat ctl.transport');
        expect(lines(patch, { id: 't1', ref: 'synth' }, { id: 't2', ref: 't2' })).toEqual(['set beat.autoplay 0']);
        expect(autoplay(track(patch))).toBe('0');
        // The song has it now. Whoever has it begin by itself after all is not overruled by the next track.
        change(patch, ['unset beat.autoplay']);
        expect(lines(patch, { id: 't1', ref: 'synth' }, { id: 't2', ref: 't2' })).toEqual([]);

        expect(lines(clocked('node beat ctl.transport autoplay=1'), { id: 't1', ref: 'synth' })).toEqual([]);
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

    it('keeps the card and the cable of a microphone whose sound goes through its track', () => {
        const heard = ['node mic audio.in', 'node room audio.reverb', 'node out audio.out', 'wire mic.audio -> room.audio', 'wire room.audio -> out.audio', 'node sung note.sing', 'wire mic.audio -> sung.audio'];
        const before = cards(docFromLines(heard));
        const patch = track(docFromLines(heard), 't1', 'mic');
        expect(patch.wires.get('t1.sound')).toBe('mic.audio');
        // What listens to the voice and is not heard stays on the microphone.
        expect(patch.wires.get('sung.audio')).toBe('mic.audio');
        expect(patch.nodes.get('t1')!.sets.has('monitor')).toBe(false);

        const after = cards(patch);
        expect([...after.nodes.keys()].sort()).toEqual([...before.nodes.keys()].sort());
        const ends = (slice: typeof after) => [...slice.connections.values()].map((wire) => `${wire.sourceNodeId}.${wire.sourcePortId} -> ${wire.targetNodeId}.${wire.targetPortId}`).sort();
        expect(ends(after)).toEqual(ends(before));
        expect(throughCables(patch, backstage(patch))).toEqual([{ id: 'room.audio', from: 'mic.audio', to: 'room.audio', track: 't1' }]);
        // Another cable from it takes what was kept along.
        expect(afterStrip(patch, 'mic.audio')).toBe(patch.wires.get('room.audio'));

        const without = change(patch, untrackLines(patch, 't1'));
        expect(cards(without).connections.size).toBe(before.connections.size);
        expect(without.wires.get('room.audio')).toBe('mic.audio');
    });

    it('lets a microphone nobody hears stay silent, and only what is kept of it sound', () => {
        const patch = track(docFromLines([...PLAYED, 'node mic audio.in']), 't1', 'mic');
        expect(cards(docFromLines(['node mic audio.in'])).nodes.get('mic')!.data.coreMicTrack).toBeUndefined();
        expect(cards(patch).nodes.get('mic')!.data.coreMicTrack).toEqual({ id: 't1', live: false });
        expect(patch.nodes.get('t1')!.sets.get('monitor')).toBe('0');
        expect(throughCables(patch, backstage(patch))).toContainEqual(expect.objectContaining({ from: 'mic.audio', to: 'out.audio', track: 't1' }));
        // Without its track it is as silent as it was.
        change(patch, untrackLines(patch, 't1'));
        expect([...patch.wires.values()]).not.toContain('mic.audio');
    });

    it('leaves what was sung where the microphone stood', () => {
        const patch = track(docFromLines(['node mic audio.in', 'node out audio.out', 'wire mic.audio -> out.audio']), 't1', 'mic');
        const layout = docFromLines(['node mic place x=40 y=-20']);
        const lines = deleteLines({ kinds: KINDS, patch, layout }, ['mic']);
        expect(lines).toContain('layout node t1 place x=40 y=-20');
        change(patch, lines.filter((line) => !line.startsWith('layout ')));
        expect([...cards(patch).nodes.keys()].sort()).toEqual(['out', 't1']);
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

    it('keeps the card of a held transport that was put on the canvas, before anything is wired to it', () => {
        const patch = docFromLines(['node beat ctl.transport autoplay=0']);
        expect(backstage(patch, docFromLines([])).has('beat')).toBe(true);
        expect(backstage(patch, docFromLines(['node beat place x=10 y=20'])).has('beat')).toBe(false);
    });

    it('keeps the track of an instrument that was undone off the canvas, until something hears its mix again', () => {
        const patch = track(docFromLines(PLAYED));
        const left = change(patch, ['del synth', 'unwire out.audio']);
        expect([...left.nodes.keys()].filter((id) => !backstage(left).has(id))).toEqual(['keys', 'out']);
        expect(backstage(change(left, ['wire t1-gain.audio -> out.audio'])).has('t1')).toBe(false);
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

    it('is heard beside the instrument, and has a card of its own', () => {
        const patch = track(docFromLines(PLAYED));
        const before = cards(patch);
        change(patch, trackPatchLines(kick, patch, new Set(), undefined, KINDS).lines);
        change(patch, soundLines(patch, 'k', KINDS));
        expect(patch.nodes.has('k-voice')).toBe(false);
        const song = docFromLines(['node song song', 'node k track name="Kick"']);
        const after = projectGraph({ kinds: KINDS, patch, layout: docFromLines([]), song }, emptyOverlay());
        expect([...after.nodes.keys()].sort()).toEqual([...before.nodes.keys(), 'k'].sort());
        const card = after.nodes.get('k')!;
        expect(card.name).toBe('Kick');
        expect(card.ports.map((port) => port.id)).toEqual(['audio']);
        expect([...after.connections.values()].filter((wire) => wire.sourceNodeId === 'k').map((wire) => wire.targetNodeId)).toEqual(['out']);
        // Heard already: nothing more to do.
        expect(soundLines(patch, 'k', KINDS)).toEqual([]);
        change(patch, untrackLines(patch, 'k'));
        expect([...patch.nodes.keys()].filter((id) => id.startsWith('k-') || id === 'k')).toEqual([]);
        expect(cards(patch)).toEqual(before);
    });

    it('goes backstage once it plays an instrument too: its lane is its face', () => {
        const patch = track(docFromLines(PLAYED));
        change(patch, trackPatchLines(kick, patch, new Set(), undefined, KINDS).lines);
        change(patch, soundLines(patch, 'k', KINDS));
        expect(backstage(patch).has('k')).toBe(false);
        change(patch, ['node drums audio.poly', 'wire k.notes -> drums.notes']);
        expect(backstage(patch).has('k')).toBe(true);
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

    it('gives a track the instrument it is made with, into the one speaker, and takes it out with the track', () => {
        const nowhere = docFromLines([]);
        const patch = docFromLines(PLAYED);
        const before = cards(patch);
        const parts = [{ id: 'low', ref: 'low', name: 'Low end', voice: 'audio.voice family=7' }, { id: 'kit', ref: 'kit', name: 'Drums', voice: 'audio.drums' }];
        const made = trackPatchLines(song(...parts), patch, new Set(), undefined, KINDS);
        change(patch, made.lines);
        // The first track of a patch takes what the keys play, but not when it comes with an instrument.
        expect(patch.wires.get('synth.notes')).toBe('keys.notes');
        const lines = instrumentLines(patch, nowhere, parts.map(({ id, name, voice }) => ({ node: id, name, voice })), KINDS);
        change(patch, lines.filter((line) => !line.startsWith('layout ')));
        expect(lines.filter((line) => line.startsWith('layout ')).map((line) => line.split(' ')[2])).toEqual(['low-end', 'drums']);

        const shown = cards(patch);
        expect([...shown.nodes.keys()].filter((id) => !before.nodes.has(id)).sort()).toEqual(['drums', 'low-end']);
        expect([...shown.connections.values()].filter((wire) => wire.targetNodeId === 'out').map((wire) => wire.sourceNodeId).sort()).toEqual(['drums', 'low-end', 'synth']);

        change(patch, takenOutLines(patch, nowhere, ['low', 'kit'], ['low', 'kit']));
        const after = docFromLines(PLAYED);
        expect([...patch.nodes.keys()].sort()).toEqual([...after.nodes.keys()].sort());
        expect([...patch.wires].sort()).toEqual([...after.wires].sort());
    });

    it('calls the card like its track, where it would not be by itself', () => {
        const patch = docFromLines(PLAYED);
        const parts = [{ id: 'a', name: 'Low end' }, { id: 'b', name: 'Drums' }, { id: 'c', name: 'Lead GTR (L)' }].map((part) => ({ ...part, ref: part.id, voice: part.id === 'b' ? 'audio.drums' : 'audio.voice' }));
        change(patch, trackPatchLines(song(...parts), patch, new Set(), undefined, KINDS).lines);
        const lines = instrumentLines(patch, docFromLines([]), parts.map(({ id, name, voice }) => ({ node: id, name, voice })), KINDS);
        expect(lines.flatMap((line) => /^layout node (\S+) place \S+ \S+(.*)$/.exec(line)?.slice(1).join('') ?? [])).toEqual(['low-end', 'drums', 'lead-gtr-l text="Lead GTR (L)"']);
    });

    it('leaves the cards that are there where they are seen: once one has a place, they need theirs', () => {
        const patch = docFromLines(PLAYED);
        useGraphStore.setState({ nodes: cards(patch).nodes });
        onTestFinished(() => useGraphStore.setState(useGraphStore.getInitialState(), true));
        const part = { id: 'low', ref: 'low', name: 'Low end', voice: 'audio.voice' };
        change(patch, trackPatchLines(song(part), patch, new Set(), undefined, KINDS).lines);
        const make = (layout: string[]) => instrumentLines(patch, docFromLines(layout), [{ node: 'low', name: part.name, voice: part.voice }], KINDS).filter((line) => line.startsWith('layout ')).map((line) => line.replace(/^layout /, ''));
        const lines = make([]);
        expect(lines.map((line) => line.split(' ')[1]).sort()).toEqual(['keys', 'low-end', 'out', 'synth']);
        const { x, y } = useGraphStore.getState().nodes.get('synth')!.position;
        expect(lines).toContain(`node synth place x=${Math.round(x)} y=${Math.round(y)}`);
        expect(lines.find((line) => line.startsWith('node keys '))).toMatch(/ key=\d$/);
        // Those that have one are not placed again.
        expect(make(lines.filter((line) => !line.startsWith('node low-end'))).map((line) => line.split(' ')[1])).toEqual(['low-end']);
        // The transport and a track not wired yet are cards for a moment: with a place they would not go with the song.
        change(patch, ['node next timeline.track', 'wire transport.beat -> next.clock']);
        const nodes = new Map(useGraphStore.getState().nodes);
        for (const id of ['transport', 'next']) nodes.set(id, { ...nodes.get('synth')!, id });
        useGraphStore.setState({ nodes });
        expect(make([]).map((line) => line.split(' ')[1]).sort()).toEqual(['keys', 'low-end', 'out', 'synth']);
    });

    it('sounds that come in the same edit stand on none of the instruments', () => {
        const patch = docFromLines(PLAYED);
        useGraphStore.setState({ nodes: cards(patch).nodes });
        onTestFinished(() => useGraphStore.setState(useGraphStore.getInitialState(), true));
        change(patch, trackPatchLines(song({ id: 'low', ref: 'low', name: 'Low end', voice: 'audio.voice' }), patch, new Set(), undefined, KINDS).lines);
        change(patch, ['node take timeline.track', 'wire transport.beat -> take.clock']);
        const place = (lines: readonly string[], id: string) => /x=(-?\d+) y=(-?\d+)/.exec(lines.find((line) => line.startsWith(`layout node ${id} place`))!)!.slice(1).map(Number) as [number, number];
        const sooner = instrumentLines(patch, docFromLines([]), [{ node: 'low', name: 'Low end', voice: 'audio.voice' }], KINDS);
        const [x, y] = place(sooner, 'low-end');
        const after = patchAfter(patch, sooner);
        expect(place(soundCardLines(after, docFromLines([]), [{ node: 'take' }], KINDS), 'take'), 'knowing nothing of it').toEqual([x, y]);
        const lines = soundCardLines(after, docFromLines([]), [{ node: 'take' }], KINDS, sooner);
        expect(place(lines, 'take')[1]).toBeGreaterThan(y + 200);
        // What has been given its place already is not placed again.
        expect(lines.filter((line) => line.startsWith('layout '))).toHaveLength(1);
    });

    it('stands before the master it goes into, not under it', () => {
        const patch = docFromLines([...PLAYED.slice(0, 4), 'node master audio.master', 'wire synth.audio -> master.audio', 'wire master.audio -> out.audio']);
        useGraphStore.setState({ nodes: cards(patch).nodes });
        onTestFinished(() => useGraphStore.setState(useGraphStore.getInitialState(), true));
        change(patch, trackPatchLines(song({ id: 'low', ref: 'low', name: 'Low end', voice: 'audio.voice' }), patch, new Set(), undefined, KINDS).lines);
        const lines = instrumentLines(patch, docFromLines([]), [{ node: 'low', name: 'Low end', voice: 'audio.voice' }], KINDS);
        const x = (id: string) => Number(/ x=(-?\d+)/.exec(lines.find((line) => line.startsWith(`layout node ${id} place`))!)![1]);
        expect(x('low-end')).toBeLessThan(x('master'));
        expect(x('low-end')).toBe(x('synth'));
    });

    it('is heard where the one it was taken from is, through an effect of its own, and turned by what turns that', () => {
        const patch = track(docFromLines([...PLAYED.slice(0, 4), 'node filter audio.lowpass', 'node wave ctl.lfo', 'wire synth.audio -> filter.audio', 'wire filter.audio -> out.audio', 'wire wave.value -> synth.release']));
        const own = { id: 'own', ref: 'own', name: 'Synth', voice: 'audio.poly attack=0.2' };
        change(patch, trackPatchLines(song(own), patch, new Set(), undefined, KINDS).lines);
        change(patch, instrumentLines(patch, docFromLines([]), [{ node: 'own', name: own.name, voice: own.voice, beside: { track: 'k', instrument: 'synth' } }], KINDS).filter((line) => !line.startsWith('layout ')));
        expect(patch.nodes.get('synth-2')?.sets.get('attack')).toBe('0.2');
        expect(patch.wires.get('synth-2.release')).toBe('wave.value');
        const cables = [...cards(patch).connections.values()].map((wire) => `${wire.sourceNodeId} -> ${wire.targetNodeId}`);
        expect(cables.filter((cable) => cable.includes('filter')).sort()).toEqual(['filter -> out', 'filter-2 -> out', 'synth -> filter', 'synth-2 -> filter-2']);
    });

    it('goes with the instrument whose card is taken off, and the keyboard goes on to the one that stays', () => {
        const patch = docFromLines(PLAYED);
        const was = cards(patch);
        const part = { id: 'low', ref: 'low', name: 'Low end', voice: 'audio.voice family=7' };
        change(patch, trackPatchLines(song(part), patch, new Set(), undefined, KINDS).lines);
        change(patch, instrumentLines(patch, docFromLines([]), [{ node: 'low', name: part.name, voice: part.voice }], KINDS).filter((line) => !line.startsWith('layout ')));
        change(patch, ['unwire synth.notes', 'wire keys.notes -> low.input', 'wire keys.bend -> low-end.bend']);
        const layout = docFromLines(['node low-end place x=1 y=2']);
        const lines = handedOn({ kinds: KINDS, patch, layout }, takenOutLines(patch, layout, ['low'], [], new Set(['low'])));
        expect(lines).toContain('layout del low-end');
        change(patch, lines.filter((line) => !line.startsWith('layout ')));
        expect([...cards(patch).nodes.keys()].sort()).toEqual([...was.nodes.keys()].sort());
        expect(patch.nodes.size).toBe(3);
        expect(patch.wires.get('synth.notes')).toBe('keys.notes');
        expect(patch.wires.get('out.audio')).toBe('synth.audio');
    });

    it('takes the instrument of a track with it, also when it has the keyboard by now', () => {
        const nowhere = docFromLines([]);
        const patch = docFromLines(PLAYED);
        const part = { id: 'low', ref: 'low', name: 'Low end', voice: 'audio.voice family=7' };
        change(patch, trackPatchLines(song(part), patch, new Set(), undefined, KINDS).lines);
        change(patch, instrumentLines(patch, nowhere, [{ node: 'low', name: part.name, voice: part.voice }], KINDS).filter((line) => !line.startsWith('layout ')));
        change(patch, ['node pads midi.in', 'wire pads.notes -> low.input']);
        change(patch, takenOutLines(patch, nowhere, ['low'], ['low']));
        expect([...patch.nodes.keys()]).toEqual([...docFromLines(PLAYED).nodes.keys(), 'pads']);
    });
});
