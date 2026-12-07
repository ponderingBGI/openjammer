/**
 * The song on the core, without an engine: the arrangement written as the
 * song's nodes and read back, the ops between two songs, the ids as the
 * core's names, and what the patch needs for a track to be heard.
 */

import { describe, expect, it } from 'vitest';
import { normalizeArrangement } from '../../song/normalize';
import type { Arrangement } from '../../song/types';
import { arrangementFromSong, arrangementId, sameSong, songFromArrangement, songId, songOps, trackInstrument, trackPatchLines } from '../coreSong';
import { applyOp, cloneDoc, docFromLines, parseOp } from '../protocol';

const SONG: Arrangement = normalizeArrangement({
    name: 'First "light"',
    tempoBpm: 120,
    ppq: 960,
    timeSignature: [4, 4],
    graph: { nodes: [], connections: [] },
    sources: {
        'src:midi:m0': {
            id: 'src:midi:m0',
            kind: 'midi',
            name: 'Riff',
            lengthTick: 3840,
            notes: [
                { id: 'src:midi:m0.n0', tick: 0, durTick: 480, pitch: 40, vel: 90 },
                { id: 'src:midi:m0.n1', tick: 960, durTick: 480, pitch: 43, vel: 100 },
            ],
        },
    },
    tracks: [
        { id: 'bass_1', name: 'Bass', ref: 'bass_1', color: '#3366cc', mute: true, clips: [{ id: 'clip-7', sourceId: 'src:midi:m0', startTick: 1920, lengthTick: 3840, sourceStart: 960, name: 'Riff' }] },
        { id: 't1', name: 'Lead', ref: 't1', solo: true, clips: [] },
    ],
    locations: [{ id: 'loop#2', name: 'Loop', kind: 'loop', startTick: 0, endTick: 15360 }],
});

const PATCH = docFromLines([
    'node transport ctl.transport autoplay=0',
    'node bass_5f1 timeline.track',
    'node bass_5f1-voice audio.poly',
    'wire bass_5f1.notes -> bass_5f1-voice.notes',
]);

describe('the song on the core', () => {
    it('writes an arrangement id as a core name and reads it back exactly', () => {
        for (const id of ['src:midi:m0.n0', 'clip-7', 'bass_1', 't0.c0', 'x#2', 'Lied für dich', '名前']) {
            const name = songId(id);
            expect(name).toMatch(/^[A-Za-z0-9_.-]+$/);
            expect(arrangementId(name)).toBe(id);
        }
        expect(songId('src:midi:m0')).toBe('src_3amidi_3am0');
        expect(songId('bass_1')).toBe('bass_5f1');
    });

    it('writes the song an arrangement shows and reads the same arrangement back', () => {
        const song = songFromArrangement(SONG);
        expect(song.nodes.get('song')?.sets.get('name')).toBe('"First \\"light\\""');
        expect(song.nodes.get('bass_5f1')).toEqual({ kind: 'track', sets: new Map([['name', '"Bass"'], ['colour', '0.2,0.4,0.8,1'], ['order', '0'], ['mute', '1']]) });
        expect(song.nodes.get('clip-7')?.sets.get('start')).toBe('960');
        expect(song.nodes.get('src_3amidi_3am0.n1')?.sets.get('of')).toBe('"src_3amidi_3am0"');
        // Every line is one the engine takes.
        for (const [id, node] of song.nodes) expect(parseOp([`node ${id} ${node.kind}`, ...[...node.sets].map(([p, v]) => `${p}=${v}`)].join(' '))).not.toBeNull();

        const back = arrangementFromSong(song, { patch: PATCH, tempoBpm: 96, timeSignature: [3, 4] });
        expect(back.tempoBpm).toBe(96);
        expect(back.timeSignature).toEqual([3, 4]);
        // The track with a node wired to a voice has it as its instrument; the other has none.
        expect(back.tracks.map((t) => t.ref)).toEqual(['bass_5f1-voice', 't1']);
        expect(back.graph.nodes).toEqual([{ ref: 'bass_5f1-voice', type: 'audio.poly' }]);
        const strip = (arr: Arrangement) => ({ ...normalizeArrangement(arr), graph: undefined, tempoBpm: undefined, timeSignature: undefined, idCounter: undefined, tracks: arr.tracks.map((t) => ({ ...t, ref: undefined })) });
        expect(strip(back)).toEqual(strip(SONG));
        expect(sameSong(songFromArrangement(back), song)).toBe(true);
    });

    it('finds the ops between two songs, and they make the one into the other', () => {
        const before = songFromArrangement(SONG);
        const moved: Arrangement = {
            ...SONG,
            tracks: [{ ...SONG.tracks[0]!, mute: false, clips: [{ ...SONG.tracks[0]!.clips[0]!, startTick: 3840 }] }, SONG.tracks[1]!],
            sources: { 'src:midi:m0': { ...(SONG.sources!['src:midi:m0'] as Extract<NonNullable<Arrangement['sources']>[string], { kind: 'midi' }>), notes: [{ id: 'src:midi:m0.n0', tick: 0, durTick: 480, pitch: 41, vel: 90 }] } },
        };
        const after = songFromArrangement(moved);
        const ops = songOps(before, after);
        expect(ops).toEqual(['del src_3amidi_3am0.n1', 'set src_3amidi_3am0.n0.key 41', 'unset bass_5f1.mute', 'set clip-7.at 3840']);
        const made = cloneDoc(before);
        for (const line of ops) applyOp(made, parseOp(line)!);
        expect(sameSong(made, after)).toBe(true);
        // The same numbers written another way are the same song.
        const other = cloneDoc(after);
        other.nodes.get('clip-7')!.sets.set('at', '3840.0');
        expect(sameSong(other, after)).toBe(true);
    });

    it('gives a new track a node, a voice, an output and a transport, once', () => {
        const none = docFromLines([]);
        const { lines, tracks } = trackPatchLines(SONG, none, new Set());
        expect(tracks).toEqual(['bass_5f1', 't1']);
        expect(lines.slice(0, 7)).toEqual([
            'node transport ctl.transport autoplay=0',
            'node bass_5f1 timeline.track',
            'node bass_5f1-voice audio.poly',
            'node bass_5f1-out audio.out',
            'wire transport.beat -> bass_5f1.clock',
            'wire bass_5f1.notes -> bass_5f1-voice.notes',
            'wire bass_5f1-voice.audio -> bass_5f1-out.audio',
        ]);
        // One transport for all, and a track already there or asked for is not made again.
        expect(lines.filter((line) => line.includes('ctl.transport'))).toHaveLength(1);
        expect(trackPatchLines(SONG, PATCH, new Set(['t1'])).lines).toEqual([]);
        const made = cloneDoc(none);
        for (const line of lines) applyOp(made, parseOp(line)!);
        expect(trackInstrument(made, 'bass_1')).toBe('bass_5f1-voice');
    });
});
