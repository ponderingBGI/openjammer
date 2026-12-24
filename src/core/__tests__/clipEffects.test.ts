/** An effect on clips: a card on their track that is off, which the clips name. */

import { describe, expect, it } from 'vitest';
import type { Arrangement } from '../../song/types';
import { effectOnClips, namesTaken, sameClipsAs } from '../clipEffects';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const track = (id: string, into: string) => [
    `node ${id} timeline.track`, `node ${id}-voice audio.voice`, `node ${id}-pan audio.pan`, `node ${id}-gain audio.gain`,
    `wire ${id}.notes -> ${id}-voice.notes`, `wire ${id}-voice.audio -> ${id}-pan.audio`, `wire ${id}.pan -> ${id}-pan.pan`,
    `wire ${id}-pan.audio -> ${id}-gain.audio`, `wire ${id}.level -> ${id}-gain.gain`, `wire ${id}-gain.audio -> ${into}`,
];
const PATCH = ['node mix audio.mix', 'node out audio.out', 'wire mix.audio -> out.audio', ...track('bass', 'mix.a'), ...track('keys', 'mix.b')];
const model = (...more: string[]) => ({ kinds, patch: docFromLines([...PATCH, ...more]), layout: docFromLines([]) });
const clip = (id: string, through?: string[]) => ({ id, startTick: 0, durationTicks: 960, notes: [], ...(through ? { through } : {}) });
const SONG = {
    name: '', tempoBpm: 120, graph: { nodes: [], connections: [] },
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
