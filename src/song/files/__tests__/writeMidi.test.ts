import { describe, expect, it } from 'vitest';
import { readMidiFile } from '../../midiFile';
import { tickToSeconds } from '../../time';
import type { Arrangement, ArrangementClip } from '../../types';
import { writeMidiFile } from '../writeMidi';

const song = (clips: ArrangementClip[]): Arrangement => ({
    name: 'Song', tempoBpm: 128, ppq: 960, timeSignature: [6, 8], graph: { nodes: [], connections: [] },
    sources: { a: { id: 'a', kind: 'midi', name: 'A', lengthTick: 1920, notes: [{ tick: 0, durTick: 960, pitch: 60, vel: 100 }, { tick: 960, durTick: 960, pitch: 60, vel: 50 }] } },
    tracks: [{ id: 'keys', ref: 'keys', name: 'Clavier é', clips }, { id: 'none', ref: 'none', clips: [] }, { id: 'kit', ref: 'kit', name: 'Kit', clips }],
});
const notesOf = (clips: ArrangementClip[]) => readMidiFile(writeMidiFile(song(clips))!).parts[0]!.notes.map(({ tick, durTick, pitch, vel }) => [tick, durTick, pitch, vel]);

describe('the notes of a song as a MIDI file', () => {
    it('is read back with its tempo, its meter and the tracks that have notes', () => {
        const read = readMidiFile(writeMidiFile(song([{ sourceId: 'a', startTick: 200_000, lengthTick: 1920 }]), ({ id }) => id === 'kit')!);
        expect([read.tempoBpm, read.timeSignature]).toEqual([128, [6, 8]]);
        expect(read.parts.map(({ name, drums, notes }) => [name, drums, notes.length])).toEqual([['Clavier é', false, 2], ['Kit', true, 2]]);
        expect(read.parts[0]!.notes[0]).toEqual({ tick: 200_000, durTick: 960, pitch: 60, vel: 100 });
    });

    it('has its tempos, a glide in steps that are on time', () => {
        const tempos = [{ tick: 0, bpm: 60 }, { tick: 3840, bpm: 60, glide: true }, { tick: 7680, bpm: 120 }];
        const glides: Arrangement = { ...song([{ sourceId: 'a', startTick: 0, lengthTick: 1920 }]), tempoBpm: 60, tempos };
        const read = readMidiFile(writeMidiFile(glides)!);
        expect(read.tempos!.filter(({ tick }) => tick === 0 || tick >= 7680)).toEqual([{ tick: 0, bpm: 60 }, { tick: 7680, bpm: 120 }]);
        expect(read.tempos).toHaveLength(18);
        const stepped = { ...glides, tempos: read.tempos };
        for (const tick of [3840, 4800, 5000, 6720, 7680, 9000]) expect(Math.abs(tickToSeconds(stepped, tick) - tickToSeconds(glides, tick))).toBeLessThan(0.001);
    });

    it('has the meters it changes to', () => {
        const meters = [{ tick: 0, beats: 6, unit: 8 }, { tick: 5760, beats: 4, unit: 4 }];
        const read = readMidiFile(writeMidiFile({ ...song([{ sourceId: 'a', startTick: 0, lengthTick: 1920 }]), meters })!);
        expect([read.timeSignature, read.meters]).toEqual([[6, 8], meters]);
    });

    it('is none when nothing plays a note', () => {
        expect(writeMidiFile(song([]))).toBeUndefined();
    });

    it('plays loops out, and clips as loud as they are', () => {
        expect(notesOf([{ sourceId: 'a', startTick: 0, lengthTick: 2400, round: 960, gain: 0.5 }])).toEqual([[0, 960, 60, 50], [960, 960, 60, 50], [1920, 480, 60, 50]]);
    });

    it('has nothing that lies under a higher layer or is muted', () => {
        expect(notesOf([{ sourceId: 'a', startTick: 0, lengthTick: 1920 }, { sourceId: 'a', startTick: 480, lengthTick: 960, layerIndex: 1 }, { sourceId: 'a', startTick: 0, lengthTick: 1920, layerIndex: 2, mute: true }]))
            .toEqual([[0, 480, 60, 100], [480, 960, 60, 100]]);
    });
});
