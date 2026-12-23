/** MIDI files for tests, written out by hand: each event is the wait before it and its bytes. */

const long = (value: number) => [value >>> 24, (value >> 16) & 255, (value >> 8) & 255, value & 255];

export const track = (...events: number[][]): number[] => [...events.flat(), 0, 0xff, 0x2f, 0];

/** A file of 96 ticks a beat, unless `division` says otherwise. */
export const midiBytes = (tracks: number[][], division = [0, 96]): Uint8Array => new Uint8Array([
    ...Buffer.from('MThd'), ...long(6), 0, 1, 0, tracks.length, ...division,
    ...tracks.flatMap((bytes) => [...Buffer.from('MTrk'), ...long(bytes.length), ...bytes]),
]);
