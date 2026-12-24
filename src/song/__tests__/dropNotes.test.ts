import { beforeEach, describe, expect, it } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { dropNotes, instrumentOf } from '../dropNotes';
import { emptySong } from '../emptySong';
import { midiBytes, track } from './midiBytes';

const BAR = 3840;
const file = (name: string, ...tracks: number[][]) => new File([midiBytes(tracks) as BlobPart], name, { type: 'audio/midi' });
const said = (type: number, text: string) => [0, 0xff, type, text.length, ...Buffer.from(text)];
/** 150 beats a minute, in three. */
const CLOCK = track([0, 0xff, 0x51, 3, 0x06, 0x1a, 0x80], [0, 0xff, 0x58, 4, 3, 2, 24, 8]);
const BASS = track(said(3, 'Low end'), [0, 0xc0, 33], [0, 0x90, 36, 100], [96, 0x80, 36, 0]);
/** It waits four beats and a half: in three it begins in the second bar. */
const DRUMS = track([0x83, 0x30, 0x99, 38, 90], [24, 0x89, 38, 0]);

const song = () => useArrangementStore.getState().arrangement!;
const clipsOf = (at: number) => song().tracks[at]!.clips.map(({ startTick, lengthTick }) => [startTick, lengthTick]);
const notesOf = (at: number) => {
    const source = song().sources![song().tracks[at]!.clips[0]!.sourceId]!;
    return source.kind === 'midi' ? source.notes.map(({ tick, pitch }) => [tick, pitch]) : [];
};

describe('a MIDI file let go on the timeline', () => {
    beforeEach(() => {
        useArrangementStore.getState().setArrangement(null);
        useHistoryStore.getState().clear();
    });

    it('begins the song at its tempo, each part on a track with the instrument it asks for', async () => {
        const { clipIds, problems } = await dropNotes([file('song.mid', CLOCK, BASS, DRUMS)], 0, {});
        expect(problems).toEqual([]);
        expect(clipIds).toHaveLength(2);
        expect([song().tempoBpm, song().timeSignature]).toEqual([150, [3, 4]]);
        expect(song().tracks.map(({ name, voice }) => [name, voice])).toEqual([['Low end', 'instrument.bass'], ['Drums', 'instrument.drums']]);
        expect([clipsOf(0), clipsOf(1)]).toEqual([[[0, 2880]], [[2880, 2880]]]);
        expect(notesOf(1)).toEqual([[1440, 38]]);
    });

    it('changes its tempo where the file does, from where it was let go', async () => {
        const slows = track([0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20], [96, 0xff, 0x51, 3, 0x0f, 0x42, 0x40]);
        await dropNotes([file('riff.mid', slows, BASS)], BAR, {});
        expect([song().tempoBpm, song().tempos]).toEqual([120, [{ tick: 0, bpm: 120 }, { tick: BAR + 960, bpm: 60 }]]);
        useArrangementStore.getState().undo();
        expect(song().tempos).toBeUndefined();
    });

    it('begins an empty song where it was let go with one part, and at its first bar with several: they are the song', async () => {
        await dropNotes([file('song.mid', BASS, DRUMS)], 5 * BAR, {});
        expect(clipsOf(0)).toEqual([[0, BAR]]);
        useArrangementStore.getState().setArrangement(null);
        await dropNotes([file('riff.mid', BASS)], 5 * BAR, {});
        expect(clipsOf(0)).toEqual([[5 * BAR, BAR]]);
        // Another song of several parts goes where the hand has it.
        await dropNotes([file('song.mid', BASS, DRUMS)], 8 * BAR, {});
        expect(clipsOf(1)).toEqual([[8 * BAR, BAR]]);
        // In three, on a bar line of three.
        useArrangementStore.getState().setArrangement(null);
        await dropNotes([file('waltz.mid', CLOCK, BASS)], 2 * BAR, {});
        expect(clipsOf(0)).toEqual([[3 * 2880, 2880]]);
    });

    it('has each part as loud beside the others as the file does, and all of them no louder than one', async () => {
        const quiet = track([0, 0xb1, 7, 50], [0, 0xb1, 10, 0], [0, 0x91, 60, 100], [96, 0x81, 60, 0]);
        await dropNotes([file('song.mid', BASS, quiet, DRUMS, DRUMS)], 0, {});
        expect(song().tracks.map(({ gainDb, pan }) => [Math.round(gainDb!), pan])).toEqual([[-6, undefined], [-18, -1], [-6, undefined], [-6, undefined]]);
    });

    it('names a clip only when it is not named like its track', async () => {
        await dropNotes([file('song.mid', BASS, DRUMS)], 0, {});
        expect(song().tracks.map((item) => item.clips[0]!.name)).toEqual([undefined, undefined]);
        useArrangementStore.getState().setArrangement(emptySong('Synth', 'synth'));
        await dropNotes([file('song.mid', BASS)], 0, { on: 'track-1' });
        expect(song().tracks[0]!.clips[0]!.name).toBe('Low end');
    });

    it('is one step of undo, and comes back whole', async () => {
        await dropNotes([file('song.mid', CLOCK, BASS, DRUMS)], 0, {});
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        expect(song().tracks).toEqual([]);
        expect(song().tempoBpm).toBe(120);
        useHistoryStore.getState().redo();
        expect(song().tracks.map((item) => item.clips.length)).toEqual([1, 1]);
    });

    it('is played by the instrument it is held over when it has one part, in the beat of the song there is', async () => {
        useArrangementStore.getState().setArrangement({ ...emptySong('Synth', 'synth'), tempoBpm: 90 });
        await dropNotes([file('first.mid', BASS)], 0, { on: 'track-1' });
        await dropNotes([file('second.mid', CLOCK, BASS)], BAR, { on: 'track-1' });
        expect(song().tracks).toHaveLength(1);
        expect(song().tempoBpm).toBe(90);
        expect(clipsOf(0)).toEqual([[0, BAR], [BAR, BAR]]);
    });

    it('puts several parts under the instrument they were held over', async () => {
        useArrangementStore.getState().setArrangement({ ...emptySong('Synth', 'synth'), tracks: [{ id: 'a', ref: 'synth', name: 'Synth', clips: [] }, { id: 'b', ref: 'lead', name: 'Lead', clips: [] }] });
        await dropNotes([file('song.mid', BASS, DRUMS)], 0, { on: 'a' });
        expect(song().tracks.map(({ name }) => name)).toEqual(['Synth', 'Low end', 'Drums', 'Lead']);
    });

    it('says which file cannot be read, and still brings the others in', async () => {
        const { clipIds, problems } = await dropNotes([new File(['no'], 'broken.mid'), file('Riff.mid', track([0, 0x90, 60, 64], [96, 0x80, 60, 0]))], 0, {});
        expect(problems).toEqual(['broken.mid could not go into the song: it is not a MIDI file']);
        expect(clipIds).toHaveLength(1);
        expect(song().tracks[0]!.name).toBe('Riff');
    });

    it('is played by recordings, and by a synth where it asks for one', () => {
        const played = (program: number, pitch = 72, drums = false) => instrumentOf({ drums, program, notes: [{ tick: 0, durTick: 1, pitch, vel: 1 }] });
        expect([0, 4, 25, 33, 40, 52, 56, 73, 81, 89, 118, 127].map((program) => played(program).name)).toEqual([
            'Piano', 'Electric piano', 'Acoustic guitar', 'Bass', 'Violin', 'Strings', 'Trumpet', 'Flute', 'Lead', 'Pad', 'Drum machine', 'Drums',
        ]);
        expect([played(0).voice, played(81).voice, played(0, 36, true).voice]).toEqual(['instrument.piano', 'instrument.synth-lead', 'instrument.drums']);
    });

    it('has a sound for every note a part plays, by the octave if need be', () => {
        const heard = (program: number, ...pitches: number[]) => instrumentOf({ drums: false, program, notes: pitches.map((pitch) => ({ tick: 0, durTick: 1, pitch, vel: 1 })) }).voice;
        expect(heard(73, 60, 72)).toBe('instrument.flute');
        expect(heard(73, 50, 60, 72)).toBe('instrument.flute transpose=12');
        // General MIDI writes a glockenspiel where it is heard.
        expect(heard(9, 84, 96)).toBe('instrument.glockenspiel');
        expect(heard(9, 60, 72)).toBe('instrument.glockenspiel transpose=24');
    });
});
