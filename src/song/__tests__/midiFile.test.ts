import { describe, expect, it } from 'vitest';
import { readMidiFile } from '../midiFile';
import { midiBytes, track } from './midiBytes';

describe('a MIDI file', () => {
    it('gives each instrument its notes, in the beats of the song, with its name, tempo and meter', () => {
        const song = readMidiFile(midiBytes([
            track([0, 0xff, 0x51, 3, 0x06, 0x8a, 0x1b], [0, 0xff, 0x58, 4, 3, 2, 24, 8]),
            track([0, 0xff, 0x03, 4, ...Buffer.from('Bass')], [0, 0xc0, 33], [0, 0x90, 36, 100], [96, 0x80, 36, 0], [0, 0x90, 38, 80], [48, 0x80, 38, 0]),
            track([0, 0x99, 36, 127], [24, 0x89, 36, 0]),
        ]));
        expect(song.tempoBpm).toBe(140);
        expect(song.timeSignature).toEqual([3, 4]);
        expect(song.parts).toEqual([
            { name: 'Bass', program: 33, drums: false, notes: [{ tick: 0, durTick: 960, pitch: 36, vel: 100 }, { tick: 960, durTick: 480, pitch: 38, vel: 80 }] },
            { program: 0, drums: true, notes: [{ tick: 0, durTick: 240, pitch: 36, vel: 127 }] },
        ]);
    });

    it('has every tempo of the song', () => {
        const played = [[0, 0x90, 36, 100], [96, 0x80, 36, 0]];
        const at = (ticks: number, micros: number) => [ticks, 0xff, 0x51, 3, micros >> 16, (micros >> 8) & 255, micros & 255];
        const { tempoBpm, tempos } = readMidiFile(midiBytes([track(at(0, 500_000), at(96, 500_000), at(96, 1_000_000)), track(...played)]));
        expect([tempoBpm, tempos]).toEqual([120, [{ tick: 0, bpm: 120 }, { tick: 1920, bpm: 60 }]]);
    });

    it('has every meter of the song', () => {
        const at = (ticks: number, beats: number, power: number) => [0x80 | (ticks >> 7), ticks & 127, 0xff, 0x58, 4, beats, power, 24, 8];
        const { timeSignature, meters } = readMidiFile(midiBytes([track(at(0, 4, 2), at(768, 7, 3), at(336, 3, 2)), track([0, 0x90, 36, 100], [96, 0x80, 36, 0])]));
        expect([timeSignature, meters]).toEqual([[4, 4], [{ tick: 0, beats: 4, unit: 4 }, { tick: 7680, beats: 7, unit: 8 }, { tick: 11_040, beats: 3, unit: 4 }]]);
    });

    it('parts the instruments of one track by their channels, and does not name them after the song', () => {
        const { parts } = readMidiFile(midiBytes([track(
            [0, 0xff, 0x03, 4, ...Buffer.from('Song')], [0, 0xc1, 48], [0, 0x90, 60, 64], [0, 0x91, 72, 64], [96, 0x80, 60, 0], [0, 0x81, 72, 0],
        )]));
        expect(parts.map(({ name, program, notes }) => [name, program, notes.length])).toEqual([[undefined, 0, 1], [undefined, 48, 1]]);
    });

    it('reads a status said once, a silent key as one let go, and waits longer than a byte', () => {
        const { parts } = readMidiFile(midiBytes([track([0, 0x90, 60, 64], [0x81, 0x40, 60, 0], [0, 62, 64], [96, 62, 0])]));
        expect(parts[0]!.notes).toEqual([{ tick: 0, durTick: 1920, pitch: 60, vel: 64 }, { tick: 1920, durTick: 960, pitch: 62, vel: 64 }]);
    });

    it('holds a note as long as the pedal did, or until its key is struck again', () => {
        const { parts } = readMidiFile(midiBytes([track(
            [0, 0xb0, 64, 127], [0, 0x90, 60, 64], [0, 0x90, 64, 64], [24, 0x80, 60, 0], [0, 0x80, 64, 0], [24, 0x90, 60, 64], [24, 0x80, 60, 0], [24, 0xb0, 64, 0],
        )]));
        expect(parts[0]!.notes.map(({ tick, durTick, pitch }) => [pitch, tick, durTick])).toEqual([[60, 0, 480], [64, 0, 960], [60, 480, 480]]);
    });

    it('knows how loud each instrument is and where it stands when it begins', () => {
        const mixed = (...events: number[][]) => {
            const [part] = readMidiFile(midiBytes([track(...events, [0, 0x90, 60, 64], [0, 0xb0, 7, 1], [96, 0x80, 60, 0])])).parts;
            return [part!.gain, part!.pan];
        };
        expect(mixed()).toEqual([undefined, undefined]);
        expect(mixed([0, 0xb0, 7, 100], [0, 0xb0, 10, 64])).toEqual([undefined, undefined]);
        expect(mixed([0, 0xb0, 7, 50], [0, 0xb0, 10, 127])).toEqual([0.25, 1]);
        expect(mixed([0, 0xb0, 7, 50], [0, 0xb0, 7, 100], [0, 0xb0, 10, 0])).toEqual([undefined, -1]);
        expect(mixed([0, 0xb0, 11, 0], [0, 0xb0, 7, 0])).toEqual([undefined, undefined]);
    });

    it('takes what is there of a file cut short, and says what is no MIDI file or has no notes', () => {
        const whole = midiBytes([track([0, 0x90, 60, 64], [96, 0x80, 60, 0], [0, 0x90, 62, 64], [96, 0x80, 62, 0])]);
        expect(readMidiFile(whole.subarray(0, whole.length - 8)).parts[0]!.notes.length).toBeGreaterThan(0);
        expect(() => readMidiFile(new TextEncoder().encode('RIFF....WAVE'))).toThrow('not a MIDI file');
        expect(() => readMidiFile(midiBytes([track([0, 0xff, 0x03, 1, 65])]))).toThrow('no notes');
    });

    it('reads a song wrapped as .rmi, and one in film time', () => {
        const plain = midiBytes([track([0, 0x90, 60, 64], [40, 0x80, 60, 0])], [0xe7, 40]);
        const wrapped = new Uint8Array([...Buffer.from('RIFF\0\0\0\0RMIDdata\0\0\0\0'), ...plain]);
        // 25 frames of 40 make a second, which is two beats: 40 of them are a frame.
        expect(readMidiFile(wrapped).parts[0]!.notes[0]!.durTick).toBe(Math.round(960 * 2 / 25));
    });

    it('keeps bends and the modulation wheel with the notes, as far as the file bends them', () => {
        const range = [[0, 0xb0, 101, 0], [0, 0xb0, 100, 0], [0, 0xb0, 6, 1]];
        const played = [[0, 0x90, 60, 100], [96, 0xe0, 127, 127], [0, 0xb0, 1, 127], [96, 0xe0, 0, 64], [0, 0x80, 60, 0]];
        const { parts } = readMidiFile(midiBytes([track(...played), track(...range, ...played)]));
        expect(parts[0]!.strips).toEqual({
            bend: [{ tick: 0, value: 0 }, { tick: 959, value: 0 }, { tick: 960, value: 1 }, { tick: 1919, value: 1 }, { tick: 1920, value: 0 }],
            wheel: [{ tick: 0, value: 0 }, { tick: 959, value: 0 }, { tick: 960, value: 1 }],
        });
        // A file that bends by one semitone goes half as far as the instruments do.
        expect(parts[1]!.strips!.bend![2]).toEqual({ tick: 960, value: 0.5 });
    });
});
