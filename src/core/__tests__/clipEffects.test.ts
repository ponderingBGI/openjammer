/** An effect on clips: a card on their track that is off, which the clips name. */

import { describe, expect, it } from 'vitest';
import type { Arrangement } from '../../song/types';
import { applyVerb } from '../../song/verbs';
import { alongLines, effectOnClips, effectsAlong, namesTaken, sameClipsAs } from '../clipEffects';
import { patchAfter } from '../joins';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const track = (id: string, into: string) => [
    `node ${id} timeline.track`, `node ${id}-voice audio.voice`, `node ${id}-pan audio.pan`, `node ${id}-gain audio.gain`,
    `wire ${id}.notes -> ${id}-voice.notes`, `wire ${id}-voice.audio -> ${id}-pan.audio`, `wire ${id}.pan -> ${id}-pan.pan`,
    `wire ${id}-pan.audio -> ${id}-gain.audio`, `wire ${id}.level -> ${id}-gain.gain`, `wire ${id}-gain.audio -> ${into}`,
];
const PATCH = ['node mix audio.mix', 'node out audio.out', 'wire mix.audio -> out.audio', ...track('bass', 'mix.a'), ...track('keys', 'mix.b')];
const model = (...more: string[]) => ({ kinds, patch: docFromLines([...PATCH, ...more]), layout: docFromLines([]) });
const clip = (id: string, through?: string[]) => ({ id, sourceId: 's', startTick: 0, lengthTick: 960, ...(through ? { through } : {}) });
const SONG = {
    name: '', tempoBpm: 120, graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', name: 'S', kind: 'midi', lengthTick: 960, notes: [] } },
    tracks: [{ id: 'bass', ref: 'bass', clips: [clip('one'), clip('two', ['gone'])] }, { id: 'keys', ref: 'keys', clips: [clip('three')] }],
} as unknown as Arrangement;
const add = (ids: string[], kind = 'audio.delay') => effectOnClips(model(), new Set(), kind, undefined, SONG, ids);

describe('an effect on clips', () => {
    it('goes on their track, off, and each clip says that it goes through it', () => {
        const { lines, song } = add(['one'])!;
        expect(lines[0]).toBe('node delay audio.delay on=0');
        expect(lines).toContain('wire bass-gain.audio -> delay.audio');
        expect(song).toEqual(['song set one.through "delay"']);
        // Behind what a clip goes through already.
        expect(add(['one', 'two'])!.song).toEqual(['song set one.through "delay"', 'song set two.through "gone delay"']);
    });

    it('is one of its own for each track, under a name no clip has for another', () => {
        const { lines, song } = add(['two', 'three'], 'audio.reverb')!;
        expect(lines.filter((line) => line.startsWith('node '))).toHaveLength(2);
        expect(new Set(song.map((line) => /(\S+)"$/.exec(line)![1])).size).toBe(2);
        expect(namesTaken(SONG, new Set(['mine']))).toEqual(new Set(['mine', 'gone']));
        expect(add(['nowhere'])).toBeNull();
    });

    it('is for the same clips when it goes behind one of theirs, unless all of the track goes through that', () => {
        const song = { ...SONG, tracks: [{ ...SONG.tracks[0]!, clips: [clip('one', ['echo']), clip('two')] }] } as unknown as Arrangement;
        expect(sameClipsAs(model('node echo audio.delay on=0'), song, 'echo')).toEqual(['one']);
        expect(sameClipsAs(model('node echo audio.delay'), song, 'echo')).toEqual([]);
        expect(sameClipsAs(model(), song, undefined)).toEqual([]);
    });
});

describe('a clip that goes to another track', () => {
    const song = { ...SONG, tracks: [{ ...SONG.tracks[0]!, clips: [clip('one', ['verb']), clip('two', ['verb'])] }, SONG.tracks[1]!] } as unknown as Arrangement;
    const before = model('node verb audio.reverb on=0 mix=0.7', 'node lfo ctl.lfo', 'unwire mix.a', 'wire bass-gain.audio -> verb.audio', 'wire verb.audio -> mix.a', 'wire lfo.value -> verb.mix');
    const along = (was: Arrangement, now: Arrangement, at = before) => {
        const lines = alongLines(at, effectsAlong(was, now), () => undefined, { placeOf: () => undefined });
        return { lines, after: { ...at, patch: patchAfter(at.patch, lines) } };
    };

    it('goes through an effect set and turned like its own there, and the one it leaves goes with the last clip', () => {
        const first = applyVerb(song, { kind: 'moveClip', clipId: 'one', startTick: 0, trackId: 'keys' }).next;
        expect(first.tracks[1]!.clips.find(({ id }) => id === 'one')!.through).toEqual(['verb_on_keys']);
        const one = along(song, first);
        const { nodes, wires } = one.after.patch;
        expect(nodes.has('verb')).toBe(true);
        expect([...nodes.get('verb_on_keys')!.sets]).toEqual([...nodes.get('verb')!.sets]);
        expect(wires.get('verb_on_keys.audio')).toBe('keys-gain.audio');
        expect(wires.get('verb_on_keys.mix')).toBe('lfo.value');
        const input = [...wires].find(([, from]) => from === 'verb_on_keys.audio')![0];
        expect(one.lines.indexOf(`unwire ${input}`)).toBe(one.lines.indexOf(`wire verb_on_keys.audio -> ${input}`) - 1);
        expect(one.lines).toContain(`unwire ${input}`);

        const second = applyVerb(first, { kind: 'moveClip', clipId: 'two', startTick: 960, trackId: 'keys' }).next;
        const two = along(first, second, one.after);
        expect(two.after.patch.nodes.has('verb')).toBe(false);
        expect(two.after.patch.wires.get('mix.a')).toBe('bass-gain.audio');
        expect(two.lines.filter((line) => line.startsWith('node '))).toEqual([]);
    });

    it('has its own effect back on the way back, and leaves nothing behind', () => {
        const move = applyVerb(song, { kind: 'moveClip', clipId: 'one', startTick: 0, trackId: 'keys' });
        const there = along(song, move.next);
        const back = applyVerb(move.next, move.inverse).next;
        expect(back.tracks[0]!.clips[0]!.through).toEqual(['verb']);
        const { patch } = along(move.next, back, there.after).after;
        expect(new Set(patch.nodes.keys())).toEqual(new Set(before.patch.nodes.keys()));
        expect(new Map(patch.wires)).toEqual(new Map(before.patch.wires));
    });

    it('leaves an effect alone that all of its track goes through, and one of a clip that is deleted', () => {
        const all = { ...before, patch: patchAfter(before.patch, ['set verb.on 1']) };
        const moved = ['one', 'two'].reduce((now, clipId) => applyVerb(now, { kind: 'moveClip', clipId, startTick: 0, trackId: 'keys' }).next, song);
        expect(along(song, moved, all).after.patch.nodes.has('verb')).toBe(true);
        const gone = ['one', 'two'].reduce((now, clipId) => applyVerb(now, { kind: 'removeClip', clipId }).next, song);
        expect(effectsAlong(song, gone)).toEqual({ come: [], go: [] });
    });
});
