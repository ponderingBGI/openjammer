/**
 * The song on the core, without an engine: the arrangement written as the
 * song's nodes and read back, the ops between two songs, the ids as the
 * core's names, and what the patch needs for a track to be heard.
 */

import { describe, expect, it } from 'vitest';
import { applyVerb } from '../../song/verbs';
import { buildPaperSketchForCore } from '../../song/songs/paperSketch';
import { normalizeArrangement } from '../../song/normalize';
import { arrangementLengthTicks } from '../../song/time';
import type { Arrangement } from '../../song/types';
import { emptySong } from '../../song/emptySong';
import { armAudioLines, whyNoTrack, armedTracks, bringSound, parseSoundLine, soundSource, armLines, arrangementFromSong, arrangementId, clickLines, clickNodes, clickOn, hiddenNodes, keepGains, keepHidden, sameSong, songFromArrangement, songHeader, songId, songNames, songOps, trackBindings, trackPatchLines, trackRecorder } from '../coreSong';
import { applyOp, cloneDoc, docFromLines, parseOp } from '../protocol';
import { trackRecordKind, trackRecordInput } from '../../song/recording';
import { idOfName, setSongNames } from '../coreSongNotes';
import { hexPeaksWindow } from '../../utils/audioMetadata';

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

    it('writes the effects a clip alone goes through, and reads them back', () => {
        const [first, ...tracks] = SONG.tracks;
        const [clip, ...clips] = first!.clips;
        const through = { ...SONG, tracks: [{ ...first!, clips: [{ ...clip!, through: ['verb', 'echo'] }, ...clips] }, ...tracks] };
        const song = songFromArrangement(through);
        const line = songOps(songFromArrangement(SONG), song);
        expect(line).toEqual([expect.stringMatching(/^set \S+\.through "verb echo"$/)]);
        const back = arrangementFromSong(song, { patch: PATCH });
        expect(back.tracks[0]!.clips[0]!.through).toEqual(['verb', 'echo']);
        expect(songOps(song, songFromArrangement(back))).toEqual([]);
    });

    it('writes a track\'s gain and pan into the song, linear, and reads the same dB back', () => {
        const mixed: Arrangement = { ...SONG, tracks: [{ ...SONG.tracks[0]!, gainDb: -6, pan: -0.25 }, { ...SONG.tracks[1]!, gainDb: 12, pan: 1 }] };
        const song = songFromArrangement(mixed);
        expect(song.nodes.get('bass_5f1')?.sets.get('gain')).toBe('0.5011872');
        expect(song.nodes.get('bass_5f1')?.sets.get('pan')).toBe('-0.25');
        expect(song.nodes.get('t1')?.sets.get('gain')).toBe('3.981072');
        const back = arrangementFromSong(song, { patch: PATCH });
        expect(back.tracks.map((t) => [t.gainDb, t.pan])).toEqual([[-6, -0.25], [12, 1]]);
        // Written again from what was read, it is the same song: nothing drifts.
        expect(songOps(song, songFromArrangement(back))).toEqual([]);
        // Unity and the middle are not written; the fader's bottom is silence.
        expect(songFromArrangement(SONG).nodes.get('t1')?.sets.has('gain')).toBe(false);
        const bottom = songFromArrangement({ ...SONG, tracks: [{ ...SONG.tracks[0]!, gainDb: -60 }] });
        expect(bottom.nodes.get('bass_5f1')?.sets.get('gain')).toBe('0');
        expect(arrangementFromSong(bottom, { patch: PATCH }).tracks[0]!.gainDb).toBe(-60);
        // A gain set by hand past what the fader shows reads as its end.
        const hand = docFromLines(['node t track gain=4 pan=0.5']);
        expect(arrangementFromSong(hand, { patch: PATCH }).tracks[0]).toMatchObject({ gainDb: 12, pan: 0.5 });
    });

    it('keeps which track stands beside the song, and does not wait for its end', () => {
        const beside: Arrangement = { ...SONG, tracks: [...SONG.tracks, { id: 'done', ref: 'done', aside: true, clips: [{ ...SONG.tracks[0]!.clips[0]!, id: 'long', startTick: 0, lengthTick: 960_000 }] }] };
        const back = arrangementFromSong(songFromArrangement(beside), { patch: PATCH });
        expect(back.tracks.map((track) => track.aside)).toEqual([undefined, undefined, true]);
        expect(arrangementLengthTicks(back)).toBe(arrangementLengthTicks(SONG));
    });

    it('keeps a gain the song holds that reads as the dB the arrangement has, so it does not drift', () => {
        // 0.5 reads as -6.02 dB, which written back would be 0.5000345.
        const had = songFromArrangement(SONG);
        had.nodes.get('bass_5f1')!.sets.set('gain', '0.5');
        const back = arrangementFromSong(had, { patch: PATCH });
        expect(back.tracks[0]!.gainDb).toBe(-6.02);
        const moved: Arrangement = { ...back, tracks: back.tracks.map((t, i) => (i === 1 ? { ...t, pan: 0.5 } : t)) };
        expect(songOps(had, keepGains(songFromArrangement(moved), had))).toEqual(['set t1.pan 0.5']);
        // A gain that moved is written as it is.
        const louder: Arrangement = { ...back, tracks: back.tracks.map((t, i) => (i === 0 ? { ...t, gainDb: -6 } : t)) };
        expect(songOps(had, keepGains(songFromArrangement(louder), had))).toEqual(['set bass_5f1.gain 0.5011872']);
    });

    it('writes back a clip layer between two whole ones as it is', () => {
        const song = docFromLines([
            'node song song name="S" ppq=960',
            'node t track name="T" order=0',
            'node m midi name="M" len=3840',
            'node c clip track="t" source="m" at=0 len=3840 layer=0.25',
        ]);
        const back = songFromArrangement(arrangementFromSong(song, { patch: PATCH }));
        expect(back.nodes.get('c')?.sets.get('layer')).toBe('0.25');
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

    it('keeps the song nodes it does not show when the arrangement is edited', () => {
        const shown = songFromArrangement(SONG);
        const had = cloneDoc(shown);
        const extra = docFromLines([
            // A clip whose track is not there, one whose source is not, a note
            // of no source, a location of a type with no mark, and a kind the
            // arrangement does not know.
            'node lost-clip clip track="gone" source="src_3amidi_3am0" at=0 len=960',
            'node lost-source clip track="bass_5f1" source="nowhere" at=0 len=960',
            'node stray note of="nowhere" at=0 len=480 key=50',
            'node cue location type="cue" at=960',
            'node lane automation target="bass_5f1" at=0',
        ]);
        for (const [id, n] of extra.nodes) had.nodes.set(id, n);
        expect([...hiddenNodes(had).keys()].sort()).toEqual(['cue', 'lane', 'lost-clip', 'lost-source', 'stray']);
        expect(hiddenNodes(shown).size).toBe(0);
        // The arrangement does not show them.
        const arr = arrangementFromSong(had, { patch: PATCH });
        expect(arr.tracks.flatMap((t) => t.clips.map((c) => c.id))).toEqual(['clip-7']);
        expect(arr.locations?.map((l) => l.id)).toEqual(['loop#2']);
        // An edit sends only what it changed: nothing hidden is deleted or changed.
        const edited: Arrangement = { ...arr, tracks: arr.tracks.map((t) => ({ ...t, name: `${t.name ?? ''}!` })) };
        const ops = songOps(had, keepHidden(songFromArrangement(edited), had));
        expect(ops).toEqual(['set bass_5f1.name "Bass!"', 'set t1.name "Lead!"']);
        // Deleting what it showed still deletes it, and only that.
        const emptied: Arrangement = { ...arr, tracks: arr.tracks.map((t) => ({ ...t, clips: [] })) };
        expect(songOps(had, keepHidden(songFromArrangement(emptied), had))).toEqual(['del clip-7']);
        // Without keeping them, the same edit would have deleted all five.
        expect(songOps(had, songFromArrangement(edited)).filter((line) => line.startsWith('del '))).toHaveLength(5);
    });

    it('gives the song node no id a node it does not show has', () => {
        // A song with no header, and a mark the arrangement has no kind for, called `song`.
        const had = docFromLines(['node t1 track name="Lead" order=0', 'node song location type="cue" at=960']);
        const arr = arrangementFromSong(had, { patch: PATCH });
        const want = keepHidden(songFromArrangement(arr, songNames(had.nodes.keys()), songHeader(had), hiddenNodes(had).keys()), had);
        expect(want.nodes.get('song')?.kind).toBe('location');
        expect(want.nodes.get('song-2')?.kind).toBe('song');
        expect(songOps(had, want).some((line) => line.startsWith('del ') || line.startsWith('set song.'))).toBe(false);
    });

    it('puts a filter on a new track\'s strip when a lane of it moves that filter (the core\'s Paper Sketch)', () => {
        const arr = buildPaperSketchForCore();
        const chords = arr.tracks[0]!;
        expect(chords.automation![0]).toMatchObject({ ref: `${chords.id}-filter.cutoff`, param: 0 });
        const { lines } = trackPatchLines(arr, docFromLines([]), new Set());
        const id = chords.id!;
        expect(lines).toContain(`node ${id}-filter audio.filter`);
        expect(lines).toContain(`wire ${id}-voice.audio -> ${id}-filter.audio`);
        expect(lines).toContain(`wire ${id}-filter.audio -> ${id}-pan.audio`);
        expect(lines).not.toContain(`wire ${id}-voice.audio -> ${id}-pan.audio`);
        // Only the track whose lane asks for it.
        expect(lines.filter((line) => line.includes(' audio.filter'))).toHaveLength(1);
        // The lane's target is in the patch it makes, and moves a number input there.
        const made = docFromLines([]);
        for (const line of lines) applyOp(made, parseOp(line)!);
        expect(made.nodes.get(`${id}-filter`)?.kind).toBe('audio.filter');
    });

    it('gives a performance back to all the instruments the keys played, and leaves alone what other keys play', () => {
        const patch = docFromLines([
            'node keys keys.in', 'node pads midi.in', 'node bass audio.voice', 'node bell audio.voice', 'node drums audio.drums', 'node out audio.out',
            'wire keys.notes -> bass.notes', 'wire keys.notes -> bell.notes', 'wire pads.notes -> drums.notes', 'wire bass.audio -> out.audio',
        ]);
        const { lines } = trackPatchLines({ ...emptySong('Bass + Bell', 'bass', ['bell', 'drums']) }, patch, new Set());
        const wires = lines.filter((line) => /^(un)?wire .*notes/.test(line));
        expect(wires).toEqual(['wire keys.notes -> track-1.input', 'unwire bass.notes', 'wire track-1.notes -> bass.notes', 'unwire bell.notes', 'wire track-1.notes -> bell.notes']);
        // A track written for one of them, by the assistant, is that one's alone.
        expect(trackPatchLines(emptySong('Bass', 'bass'), patch, new Set()).lines.join('\n')).not.toContain('bell');
    });

    it('gives a new track a node, a voice, a strip (a pan and an output its mix drives) and a transport, once', () => {
        const none = docFromLines([]);
        const { lines, tracks } = trackPatchLines(SONG, none, new Set());
        expect(tracks).toEqual(['bass_5f1', 't1']);
        expect(lines.slice(0, 12)).toEqual([
            'node transport ctl.transport autoplay=0 bpm=120 per_bar=4 unit=4',
            'node bass_5f1 timeline.track',
            'wire transport.beat -> bass_5f1.clock',
            'node bass_5f1-voice instrument.synth',
            'node bass_5f1-pan audio.pan',
            'node bass_5f1-out audio.out',
            'wire bass_5f1.notes -> bass_5f1-voice.notes',
            'wire bass_5f1-voice.audio -> bass_5f1-pan.audio',
            'wire bass_5f1-pan.audio -> bass_5f1-out.audio',
            'wire bass_5f1.gain -> bass_5f1-out.volume',
            'wire bass_5f1.muted -> bass_5f1-out.mute',
            'wire bass_5f1.pan -> bass_5f1-pan.pan',
        ]);
        // One transport for all, and a track already there or asked for is not made again.
        expect(lines.filter((line) => line.includes('ctl.transport'))).toHaveLength(1);
        expect(trackPatchLines(SONG, PATCH, new Set(['t1'])).lines).toEqual([]);
        const made = cloneDoc(none);
        for (const line of lines) applyOp(made, parseOp(line)!);
        const song = songFromArrangement(SONG);
        expect(trackBindings(song, made, songNames(song.nodes.keys())).refs.get('bass_1')).toBe('bass_5f1-voice');
    });

    it('keeps a take\'s layer through the song', () => {
        const layered: Arrangement = { ...SONG, tracks: SONG.tracks.map((t, i) => (i === 0 ? { ...t, clips: t.clips.map((c) => ({ ...c, layerIndex: 2 })) } : t)) };
        const song = songFromArrangement(layered);
        expect(song.nodes.get('clip-7')?.sets.get('layer')).toBe('2');
        expect(arrangementFromSong(song, { patch: PATCH }).tracks[0]!.clips[0]!.layerIndex).toBe(2);
        // A clip on no layer writes none.
        expect(songFromArrangement(SONG).nodes.get('clip-7')?.sets.has('layer')).toBe(false);
    });

    it('starts a transport it makes at the song\'s tempo and meter', () => {
        const slow: Arrangement = { ...SONG, tempoBpm: 84, timeSignature: [3, 4] };
        const { lines } = trackPatchLines(slow, docFromLines([]), new Set());
        expect(lines[0]).toBe('node transport ctl.transport autoplay=0 bpm=84 per_bar=3 unit=4');
    });

    it('never gives a helper the id of a track', () => {
        const two: Arrangement = { ...SONG, tracks: [{ id: 'bass', ref: 'bass', clips: [] }, { id: 'bass-voice', ref: 'bass-voice', clips: [] }, { id: 'transport', ref: 'transport', clips: [] }] };
        const { lines } = trackPatchLines(two, docFromLines([]), new Set());
        const made = lines.filter((line) => line.startsWith('node ')).map((line) => line.split(' ')[1]);
        expect(new Set(made).size).toBe(made.length);
        expect(made).toContain('bass-voice-2');
        expect(made).toContain('transport-2');
        expect(lines).toContain('node bass-voice timeline.track');
        expect(lines).toContain('node transport timeline.track');
    });

    it('keeps two nodes apart whose names read as one id', () => {
        // `bass_5f1` is what the page writes for `bass_1`; `bass_1` was written by hand beside it.
        const had = docFromLines([
            'node bass_5f1 track name="Page" order=0',
            'node bass_1 track name="Hand" order=1',
            'node m midi name="Riff" len=3840',
            'node c-page clip track="bass_5f1" source="m" at=0 len=3840',
            'node c-hand clip track="bass_1" source="m" at=3840 len=3840',
        ]);
        const patch = docFromLines([]);
        const arr = arrangementFromSong(had, { patch });
        expect(arr.tracks.map((t) => [t.id, t.name, t.clips.map((c) => c.id)])).toEqual([
            ['bass_1', 'Page', ['c-page']],
            ['bass_1~2', 'Hand', ['c-hand']],
        ]);
        const names = songNames(had.nodes.keys());
        const renamed: Arrangement = { ...arr, tracks: arr.tracks.map((t) => ({ ...t, name: `${t.name}!` })) };
        const want = keepHidden(songFromArrangement(renamed, names, songHeader(had), hiddenNodes(had).keys()), had);
        expect(songOps(had, want).filter((line) => !line.startsWith('node song'))).toEqual(['set bass_5f1.name "Page!"', 'set bass_1.name "Hand!"']);
        // With the first track gone, the second keeps its id and so its name in the song.
        const alone: Arrangement = { ...arr, tracks: arr.tracks.slice(1) };
        const after = keepHidden(songFromArrangement(alone, names, songHeader(had), hiddenNodes(had).keys()), had);
        expect(after.nodes.has('bass_5f1')).toBe(false);
        const still = songNames(after.nodes.keys(), names);
        expect(still.get('bass_1~2')).toBe('bass_1');
        const again: Arrangement = { ...alone, tracks: alone.tracks.map((t) => ({ ...t, name: 'Later' })) };
        const next = keepHidden(songFromArrangement(again, still, songHeader(after), hiddenNodes(after).keys()), after);
        expect(songOps(after, next)).toEqual(['set bass_1.name "Later"']);
        // Read anew, the name reads as itself again.
        expect(songNames(after.nodes.keys()).size).toBe(1);
        expect(songNames(after.nodes.keys()).get('bass_1')).toBe('bass_1');
    });

    it('reads recorded sound and armed tracks by the ids two colliding names were given', () => {
        const hex = 'ab'.repeat(32);
        const had = docFromLines([
            'node bass_5f1 track name="Page" order=0',
            'node bass_1 track name="Hand" order=1',
            `node a_5f1 audio name="Page take" sound=blob:${hex}:a.wav frames=48000 rate=48000 channels=1`,
            `node a_1 audio name="Hand take" sound=blob:${hex}:b.wav frames=48000 rate=48000 channels=1`,
            'node c_1.sound clip track="bass_1" source="a_1" at=0 len=1920',
        ]);
        const arr = arrangementFromSong(had, { patch: docFromLines([]) });
        expect(Object.keys(arr.sources ?? {}).sort()).toEqual(['a_1', 'a_1~2']);
        expect(arr.tracks[1]!.clips.map((c) => [c.id, c.sourceId])).toEqual([['c_1.sound', 'a_1~2']]);
        try {
            setSongNames(songNames(had.nodes.keys()));
            // A take the engine tells of, and an armed track, read as the page holds them.
            expect(idOfName('bass_1')).toBe('bass_1~2');
            expect(idOfName('a_1')).toBe('a_1~2');
            expect(idOfName('bass_5f1')).toBe('bass_1');
            const patch = docFromLines(['node bass_5f1 timeline.track', 'node bass_1 timeline.track', 'set bass_1.arm 1']);
            expect(armedTracks(patch)).toEqual(['bass_1~2']);
        } finally {
            setSongNames(new Map());
        }
    });

    it('keeps the names a song written by hand gives its nodes', () => {
        const had = docFromLines([
            'node header song name="Hand" ppq=480',
            'node bass_1 track name="Bass" order=0',
            'node m_12 midi name="Riff" len=3840',
            'node m_12.n_01 note of="m_12" at=0 len=480 key=40 vel=100',
            'node c_1 clip track="bass_1" source="m_12" at=0 len=3840',
        ]);
        const patch = docFromLines(['node bass_1 timeline.track', 'node synth audio.poly', 'wire bass_1.notes -> synth.notes']);
        const arr = arrangementFromSong(had, { patch });
        expect(arr.ppq).toBe(480);
        expect(arr.tracks[0]!.ref).toBe('synth');
        expect(arr.tracks[0]!.clips).toHaveLength(1);
        const source = Object.values(arr.sources ?? {})[0];
        expect(source?.kind === 'midi' ? source.notes : []).toHaveLength(1);
        // An edit changes only what it changed, under the names the file has.
        const edited: Arrangement = { ...arr, tracks: arr.tracks.map((t) => ({ ...t, name: 'B' })) };
        const want = keepHidden(songFromArrangement(edited, songNames(had.nodes.keys()), songHeader(had)), had);
        expect(songOps(had, want)).toEqual(['set bass_1.name "B"']);
    });

    it('keeps the key a song is set to, and says nothing of one that is not', () => {
        const plain = songFromArrangement(SONG);
        expect(plain.nodes.get('song')!.sets.has('key')).toBe(false);
        expect(arrangementFromSong(plain, { patch: PATCH }).key).toBeUndefined();
        const set = songFromArrangement({ ...SONG, key: 'E♭ minor' });
        expect(songOps(plain, set)).toEqual(['set song.key "E♭ minor"']);
        expect(songOps(set, plain)).toEqual(['unset song.key']);
        expect(arrangementFromSong(set, { patch: PATCH }).key).toBe('E♭ minor');
    });

    it('keeps the song node apart from a node of the arrangement called song', () => {
        const named: Arrangement = { ...SONG, tracks: [{ id: 'song', ref: 'song', clips: [] }] };
        const song = songFromArrangement(named);
        expect(song.nodes.get('song')?.kind).toBe('track');
        expect(songHeader(song)).toBe('song-2');
        expect(song.nodes.get('song-2')?.sets.get('ppq')).toBe('960');
        // A header the engine's song has keeps its id.
        expect(songHeader(songFromArrangement(named, undefined, 'header'))).toBe('header');
    });

    it('writes whole ticks exactly, past seven digits', () => {
        const far: Arrangement = { ...SONG, locations: [{ id: 'm', name: 'Far', kind: 'mark', startTick: 12_345_673 }, { id: 'e', name: 'End', kind: 'mark', startTick: 16_777_216 }] };
        const song = songFromArrangement(far);
        expect(song.nodes.get('m')?.sets.get('at')).toBe('12345673');
        expect(song.nodes.get('e')?.sets.get('at')).toBe('16777216');
    });

    it('reads a song whose names look like what they are not', () => {
        expect(arrangementId('track_u110000')).toBe('track_u110000');
        const odd = docFromLines(['node t track', 'node stray note of="toString" at=0 len=480 key=50', 'node c clip track="t" source="constructor"']);
        const arr = arrangementFromSong(odd, { patch: docFromLines([]) });
        expect(arr.sources).toBeUndefined();
        expect(arr.tracks[0]!.clips).toEqual([]);
    });
});

describe('arming and the click on the core', () => {
    const apply = (doc: ReturnType<typeof docFromLines>, lines: string[]) => {
        const next = cloneDoc(doc);
        for (const line of lines) applyOp(next, parseOp(line)!);
        return next;
    };

    it('arms a track from the keys, making them only when nothing plays into it', () => {
        const lines = armLines(PATCH, 'bass_5f1', true);
        expect(lines).toEqual(['node keys keys.in', 'wire keys.notes -> bass_5f1.input', 'set bass_5f1.arm 1']);
        const armed = apply(PATCH, lines);
        expect(armedTracks(armed)).toEqual(['bass_1']);
        expect(armed.wires.get('bass_5f1.input')).toBe('keys.notes');
        // Armed again, the input is kept; off only disarms, the input stays.
        expect(armLines(armed, 'bass_5f1', true)).toEqual(['set bass_5f1.arm 1']);
        const off = apply(armed, armLines(armed, 'bass_5f1', false));
        expect(armedTracks(off)).toEqual([]);
        expect(off.wires.get('bass_5f1.input')).toBe('keys.notes');
    });

    it('arms a track from a MIDI input before the computer keys', () => {
        const withMidi = apply(PATCH, ['node pads midi.in', 'node keys keys.in']);
        expect(armLines(withMidi, 'bass_5f1', true)).toEqual(['wire pads.notes -> bass_5f1.input', 'set bass_5f1.arm 1']);
    });

    it('makes the click and the count-in once, and turns the click on and off by its output', () => {
        const lines = clickLines(PATCH, 'transport', true);
        const on = apply(PATCH, lines);
        const nodes = clickNodes(on, 'transport');
        expect(nodes).toEqual({ click: 'click', clickOut: 'click-out', count: 'count-in', countOut: 'count-in-out' });
        expect(on.wires.get('count-in.level')).toBe('transport.counting');
        expect(clickOn(on, 'transport')).toBe(true);
        // Off: the same nodes, the click muted and the count-in heard.
        const offLines = clickLines(on, 'transport', false);
        expect(offLines).toEqual(['set click-out.mute 1', 'set count-in-out.mute 0']);
        const off = apply(on, offLines);
        expect(clickOn(off, 'transport')).toBe(false);
        expect(clickOn(PATCH, 'transport')).toBe(false);
    });
});

describe('recorded sound on the core', () => {
    const HEX = 'ab'.repeat(32);
    const SOURCE = `src_3aaudio_3a${HEX}`;
    const SOUNDED = docFromLines([
        'node song song name="Sound" ppq=960',
        'node bass_5f1 track name="Bass" order=0',
        `node ${SOURCE} audio name="Take 1" sound=blob:${HEX}:rec.wav frames=96000 rate=48000 channels=1 peaks="00ff"`,
        `node t1.sound clip track="bass_5f1" source="${SOURCE}" at=960 len=1920 start=4800 name="Take 1" layer=1`,
    ]);
    const apply = (doc: ReturnType<typeof docFromLines>, lines: string[]) => {
        const next = cloneDoc(doc);
        for (const line of lines) applyOp(next, parseOp(line)!);
        return next;
    };

    it('reads a recorded sound as an audio source by its content, and writes it back the same', () => {
        const arr = arrangementFromSong(SOUNDED, { patch: PATCH });
        const source = arr.sources![`src:audio:${HEX}`];
        expect(source).toEqual({ id: `src:audio:${HEX}`, kind: 'audio', name: 'Take 1', assetId: HEX, frames: 96000, sampleRate: 48000, channels: 1, blob: `blob:${HEX}:rec.wav`, peaks: '00ff' });
        expect(arr.tracks[0]!.clips).toEqual([{ id: 't1.sound', sourceId: `src:audio:${HEX}`, startTick: 960, lengthTick: 1920, sourceStart: 4800, name: 'Take 1', layerIndex: 1 }]);
        expect(hiddenNodes(SOUNDED).size).toBe(0);
        expect(songOps(SOUNDED, keepHidden(songFromArrangement(arr, undefined, 'song'), SOUNDED))).toEqual([]);
        // Moved, only the clip changes; deleted, the clip goes and the sound stays for undo.
        const moved = { ...arr, tracks: arr.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => ({ ...c, startTick: 3840 })) })) };
        expect(songOps(SOUNDED, keepHidden(songFromArrangement(moved, undefined, 'song'), SOUNDED))).toEqual(['set t1.sound.at 3840']);
    });

    it('keeps the tempo a sound was made at, and takes it away again', () => {
        const follows = apply(SOUNDED, [`set ${SOURCE}.bpm 96.5`]);
        const arr = arrangementFromSong(follows, { patch: PATCH });
        expect(arr.sources![`src:audio:${HEX}`]).toMatchObject({ naturalBpm: 96.5 });
        const lines = (next: typeof arr) => songOps(follows, keepHidden(songFromArrangement(next, undefined, 'song'), follows));
        expect(lines(arr)).toEqual([]);
        const { next } = applyVerb(arr, { kind: 'setSourceBpm', sourceId: `src:audio:${HEX}` });
        expect(arrangementFromSong(apply(follows, lines(next)), { patch: PATCH })).toEqual(arrangementFromSong(SOUNDED, { patch: PATCH }));
    });

    it('keeps where the strips went as the notes were played', () => {
        const bent = apply(SOUNDED, ['node riff midi', 'set riff.name "Riff"', 'set riff.len 3840', 'set riff.bend "0:0 480:-0.5 960:1"']);
        const arr = arrangementFromSong(bent, { patch: PATCH });
        const source = Object.values(arr.sources!).find((one) => one.kind === 'midi')!;
        expect(source).toMatchObject({ bend: [{ tick: 0, value: 0 }, { tick: 480, value: -0.5 }, { tick: 960, value: 1 }] });
        expect(source).not.toHaveProperty('wheel');
        const lines = (next: typeof arr) => songOps(bent, keepHidden(songFromArrangement(next, undefined, 'song'), bent));
        expect(lines(arr)).toEqual([]);
        const { next, inverse } = applyVerb(arr, { kind: 'setSourceStrip', sourceId: source.id, strip: 'bend' });
        expect(lines(next)).toEqual(['unset riff.bend']);
        expect(applyVerb(next, inverse).next).toEqual(arr);
    });

    it('keeps the round of a clip that repeats, and takes it away with the repeats', () => {
        const loop = apply(SOUNDED, ['set t1.sound.round 480', 'set t1.sound.into 120']);
        const arr = arrangementFromSong(loop, { patch: PATCH });
        expect(arr.tracks[0]!.clips[0]).toMatchObject({ lengthTick: 1920, round: 480, into: 120 });
        expect(songOps(loop, keepHidden(songFromArrangement(arr, undefined, 'song'), loop))).toEqual([]);
        const once = { ...arr, tracks: arr.tracks.map((t) => ({ ...t, clips: t.clips.map(({ round: _, into: __, ...c }) => c) })) };
        const back = apply(loop, songOps(loop, keepHidden(songFromArrangement(once, undefined, 'song'), loop)));
        expect(arrangementFromSong(back, { patch: PATCH })).toEqual(arrangementFromSong(SOUNDED, { patch: PATCH }));
    });

    it('keeps an audio node with no sound, and its clip, as they are', () => {
        const bare = docFromLines(['node song song', 'node t track', 'node a audio name="x"', 'node c clip track="t" source="a"']);
        expect([...hiddenNodes(bare).keys()]).toEqual(['a', 'c']);
        expect(arrangementFromSong(bare, { patch: docFromLines([]) }).sources).toBeUndefined();
    });

    it('arms a track for sound with a recorder fed by the input, and a mix of its own', () => {
        const lines = armAudioLines(PATCH, 'bass_5f1', true);
        expect(lines).toEqual([
            'node mic audio.in',
            'node bass_5f1-rec audio.recorder seconds=600',
            'wire mic.audio -> bass_5f1-rec.audio',
            'wire bass_5f1.start -> bass_5f1-rec.start',
            'wire bass_5f1.stop -> bass_5f1-rec.stop',
            'node out audio.out',
            'node bass_5f1-pan audio.pan',
            'node bass_5f1-gain audio.gain glide=0.01',
            'wire bass_5f1.audio -> bass_5f1-pan.audio',
            'wire bass_5f1-pan.audio -> bass_5f1-gain.audio',
            'wire bass_5f1.pan -> bass_5f1-pan.pan',
            'wire bass_5f1.level -> bass_5f1-gain.gain',
            'wire bass_5f1-gain.audio -> out.audio',
            'set bass_5f1.arm 1',
        ]);
        const armed = apply(PATCH, lines);
        expect(trackRecorder(armed, 'bass_5f1')).toBe('bass_5f1-rec');
        expect(armedTracks(armed)).toEqual(['bass_1']);
        // Armed again: only armed. Off: only disarmed.
        expect(armAudioLines(armed, 'bass_5f1', true)).toEqual(['set bass_5f1.arm 1']);
        expect(armAudioLines(armed, 'bass_5f1', false)).toEqual(['set bass_5f1.arm 0']);
        // An input there already is the one heard.
        const withIn = apply(PATCH, ['node room audio.in']);
        expect(armAudioLines(withIn, 'bass_5f1', true)[1]).toBe('wire room.audio -> bass_5f1-rec.audio');
    });

    it('needs no recorder in a page for a track that takes a microphone', () => {
        const sung = apply(PATCH, ['node mic audio.in', 'wire mic.audio -> bass_5f1.sound', 'node out audio.out', 'wire bass_5f1.audio -> out.audio']);
        expect(armAudioLines(sung, 'bass_5f1', true, new Map(), false)).toEqual(['set bass_5f1.arm 1']);
        expect(armAudioLines(sung, 'bass_5f1', true)).toContain('wire mic.audio -> bass_5f1-rec.audio');
    });

    it('gives a microphone one track', () => {
        const mic = apply(PATCH, ['node mic audio.in']);
        expect(whyNoTrack(mic, 'mic', new Map())).toBeNull();
        expect(whyNoTrack(apply(mic, ['wire mic.audio -> bass_5f1.sound']), 'mic', new Map())).toBe('mic is recorded by the track bass_5f1 already, one take over the other');
    });

    it('shows a track that records sound as an audio track, whatever it plays', () => {
        const patch = apply(PATCH, armAudioLines(PATCH, 'bass_5f1', true));
        const arr = arrangementFromSong(SOUNDED, { patch });
        const track = arr.tracks[0]!;
        expect(track.ref).toBe('bass_5f1-rec');
        expect(trackRecordKind(arr, track)).toBe('audio');
        expect(trackRecordInput(arr, track)).toBe('Audio input');
    });

    it('draws the part of a sound a clip shows', () => {
        // Four parts, the second loud: the first half of the sound is parts 0 and 1.
        expect([...hexPeaksWindow('00ff0000', 100, 0, 50)]).toEqual([-0, 0, -1, 1]);
        // Past its end it is silent.
        expect([...hexPeaksWindow('ffffffff', 100, 100, 100)].every((v) => v === 0)).toBe(true);
    });
});

describe('clip gain, fades and sound files on the core', () => {
    const HEX = 'cd'.repeat(32);
    const SOURCE = `src_3aaudio_3a${HEX}`;
    const SHAPED = docFromLines([
        'node song song name="Shape" ppq=960',
        'node t track name="Drums" order=0',
        `node ${SOURCE} audio name="Kick" sound=blob:${HEX}:kick.wav frames=24000 rate=48000 channels=2 peaks="ff00"`,
        `node c1 clip track="t" source="${SOURCE}" at=0 len=1920 gain=0.5 fade_in=240 fade_out=480 fade_out_curve="constantPower"`,
    ]);

    it('reads a clip\'s gain and fades and writes them back the same', () => {
        const arr = arrangementFromSong(SHAPED, { patch: docFromLines([]) });
        expect(arr.tracks[0]!.clips[0]).toEqual({ id: 'c1', sourceId: `src:audio:${HEX}`, startTick: 0, lengthTick: 1920, gain: 0.5, fadeIn: { lengthTick: 240 }, fadeOut: { lengthTick: 480, shape: 'constantPower' } });
        expect(songOps(SHAPED, keepHidden(songFromArrangement(arr, undefined, 'song'), SHAPED))).toEqual([]);
    });

    it('sends each change of gain and fade as one set, and unity and no fade as unset', () => {
        const arr = arrangementFromSong(SHAPED, { patch: docFromLines([]) });
        const edit = (change: (clip: Arrangement['tracks'][number]['clips'][number]) => object) => ({ ...arr, tracks: arr.tracks.map((t) => ({ ...t, clips: t.clips.map((c) => ({ ...c, ...change(c) })) })) });
        const ops = (next: Arrangement) => songOps(SHAPED, keepHidden(songFromArrangement(next, undefined, 'song'), SHAPED));
        expect(ops(edit(() => ({ gain: 2 })))).toEqual(['set c1.gain 2']);
        expect(ops(edit(() => ({ gain: undefined })))).toEqual(['unset c1.gain']);
        expect(ops(edit(() => ({ fadeIn: { lengthTick: 480, shape: 'slow' } })))).toEqual(['set c1.fade_in 480', 'set c1.fade_in_curve "slow"']);
        expect(ops(edit(() => ({ fadeOut: undefined })))).toEqual(['unset c1.fade_out', 'unset c1.fade_out_curve']);
        expect(ops(edit(() => ({ fadeOut: { lengthTick: 480, shape: 'linear' } })))).toEqual(['unset c1.fade_out_curve']);
        const line = [{ tick: 0, gain: 0 }, { tick: 960, gain: 1 }, { tick: 960, gain: 0.25 }];
        expect(ops(edit(() => ({ envelope: line })))).toEqual(['set c1.gain_points "0:0 960:1 960:0.25"']);
        const bent = songFromArrangement(edit(() => ({ envelope: line })), undefined, 'song');
        expect(arrangementFromSong(bent, { patch: docFromLines([]) }).tracks[0]!.clips[0]!.envelope).toEqual(line);
        // What the song cannot hold is held to it: a gain past four times, a fade past its clip.
        expect(ops(edit(() => ({ gain: 9 })))).toEqual(['set c1.gain 4']);
        expect(ops(edit(() => ({ fadeIn: { lengthTick: 99999 } })))).toEqual(['set c1.fade_in 1920']);
    });

    it('reads what the engine says of a sound, and makes it a source named by its bytes', () => {
        const facts = parseSoundLine(`${HEX} frames=24000 rate=44100 channels=2 peaks="ff00"`);
        expect(facts).toEqual({ hash: HEX, frames: 24000, rate: 44100, channels: 2, peaks: 'ff00' });
        expect(parseSoundLine(`${HEX} frames=24000 rate=0 channels=2 peaks=""`)).toBeNull();
        expect(parseSoundLine('nothing')).toBeNull();
        const source = soundSource(facts!, 'kick.wav', 'Kick');
        expect(source).toEqual({ id: `src:audio:${HEX}`, kind: 'audio', name: 'Kick', assetId: HEX, frames: 24000, sampleRate: 44100, channels: 2, blob: `blob:${HEX}:kick.wav`, peaks: 'ff00' });
        // Written, it is the song node a recorded take of the same bytes is.
        expect(songId(source.id)).toBe(SOURCE);
    });

    it('asks the engine of a library row\'s sound by its hash, and says why it cannot be', async () => {
        const asked: string[] = [];
        const session = {
            // Its bytes are not here: it is brought in as it is.
            request: async () => ({ ok: false, lines: [], reasons: [] }),
            askApart: async (line: string) => {
                asked.push(line);
                return line.endsWith(HEX)
                    ? { ok: true, lines: [{ head: 'sound', rest: `${HEX} frames=48000 rate=48000 channels=1 peaks="00"` }], reasons: [] }
                    : { ok: false, lines: [], reasons: ['no blob is kept beside the patch'] };
            },
        } as unknown as Parameters<typeof bringSound>[0];
        const source = await bringSound(session, { blob: `blob:${HEX}:snare-2.wav` });
        // A file is played as it was made, and asked for once.
        await bringSound(session, { blob: `blob:${HEX}:snare-2.wav` });
        expect(asked).toEqual([`song sound ${HEX}`]);
        expect(source).toMatchObject({ id: `src:audio:${HEX}`, name: 'snare-2', frames: 48000, blob: `blob:${HEX}:snare-2.wav` });
        expect(await bringSound(session, { blob: `blob:${'0'.repeat(64)}:x.wav` })).toBe('no blob is kept beside the patch');
        expect(await bringSound(session, { blob: '/etc/passwd' })).toBe('not a sound of the library');
    });
});
