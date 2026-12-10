/**
 * What the Sampler card and the voice pickers work out on their own: the root
 * a WAV's `smpl` chunk names, the zone a key plays (as `audio.sampler`
 * chooses it), and the bank and preset of a catalogue instrument.
 */

import { describe, expect, it } from 'vitest';
import { DRUM_BANK, GM_PROGRAMS, isCurrent, presetOf, soundfontName, soundfontRows, voiceRows } from '../coreInstruments';
import { freeZone, listedZones, wavRoot, zoneForKey, zonesOf } from '../coreSampler';
import { writeWav } from '../coreSamples';
import { notesSourceOf } from '../useHeldKeys';

/** A short WAV with a `smpl` chunk naming `unity` and `fraction` of a semitone. */
function withSmpl(unity: number, fraction = 0): Uint8Array {
    const wav = writeWav([new Float32Array(16)], 48_000);
    const chunk = new Uint8Array(8 + 36);
    const view = new DataView(chunk.buffer);
    chunk.set([0x73, 0x6d, 0x70, 0x6c]); // "smpl"
    view.setUint32(4, 36, true);
    view.setUint32(8 + 12, unity, true);
    view.setUint32(8 + 16, Math.round(fraction * 4_294_967_296), true);
    const out = new Uint8Array(wav.length + chunk.length);
    out.set(wav);
    out.set(chunk, wav.length);
    new DataView(out.buffer).setUint32(4, out.length - 8, true);
    return out;
}

const A = `blob:${'a'.repeat(64)}:a.wav`;
const B = `blob:${'b'.repeat(64)}:b.wav`;

describe('the sampler on the page', () => {
    it('reads the root and cents of a smpl chunk, and nothing without one', () => {
        expect(wavRoot(withSmpl(57))).toBe(57);
        expect(wavRoot(withSmpl(60, 0.5))).toBeCloseTo(60.5, 6);
        expect(wavRoot(withSmpl(200))).toBeNull();
        expect(wavRoot(writeWav([new Float32Array(16)], 48_000))).toBeNull();
        expect(wavRoot(new Uint8Array([1, 2, 3]))).toBeNull();
    });

    it('takes a root from the input, else the file, else middle C', () => {
        const zones = zonesOf({ zone1: A, zone2: B, root2: 72 }, new Map([['a'.repeat(64), 48]]));
        expect(zones.slice(0, 3).map((zone) => zone.root)).toEqual([48, 72, 60]);
        expect(zones[0]!.set).toBe(-1);
    });

    it('plays the zone nearest a key, the lower root on a tie, after transpose', () => {
        const zones = zonesOf({ zone1: A, root1: 48, zone2: B, root2: 72 });
        expect(zoneForKey(zones, 50)).toBe(1);
        expect(zoneForKey(zones, 70)).toBe(2);
        expect(zoneForKey(zones, 60)).toBe(1);
        expect(zoneForKey(zones, 60, 1)).toBe(2);
        expect(zoneForKey(zonesOf({}), 60)).toBeNull();
    });

    it('lists zone 1 and every zone in use, and finds the first free one', () => {
        const zones = zonesOf({ zone1: A, root3: 50, zone4: B });
        expect(listedZones(zones).map((zone) => zone.n)).toEqual([1, 3, 4]);
        expect(freeZone(zones)).toBe(2);
        // A zone a wire drives plays what the wire brings: a sample set there would not sound.
        expect(freeZone(zones, { zone2: 'src.out' })).toBe(3);
    });

    it('finds the node playing into a sampler in its own scope, inside a group too', () => {
        expect(notesSourceOf('smp', { notes: 'keys.notes' })).toBe('keys');
        expect(notesSourceOf('g/smp', { notes: 'keys.notes' })).toBe('g/keys');
        expect(notesSourceOf('g/h/smp', { notes: 'keys.notes' })).toBe('g/h/keys');
        expect(notesSourceOf('smp', {})).toBeNull();
        expect(notesSourceOf('smp', undefined)).toBeNull();
    });
});

describe('the voice pickers', () => {
    it('knows the 128 General MIDI programs in order, and the old app\'s own presets', () => {
        expect(GM_PROGRAMS).toHaveLength(128);
        expect(presetOf(GM_PROGRAMS[40]!.id)).toEqual({ bank: 0, preset: 40 });
        expect(presetOf('salamander-piano')).toEqual({ bank: 0, preset: 0 });
        expect(presetOf('no-such-instrument')).toBeNull();
        expect(soundfontName(0, 40)).toBe(GM_PROGRAMS[40]!.name);
        expect(soundfontName(DRUM_BANK, 0)).toBe('Drum kit');
        expect(soundfontName(3, 7)).toBe('Bank 3, preset 7');
    });

    it('lists sixteen families, and finds catalogue instruments by name with the family each plays', () => {
        expect(voiceRows('').flatMap((group) => group.rows)).toHaveLength(16);
        const found = voiceRows('violin').find((group) => group.label === 'Instruments');
        expect(found?.rows.length).toBeGreaterThan(0);
        expect(found!.rows.every((row) => typeof row.sets.family === 'number' && row.hint)).toBe(true);
    });

    it('offers the drum kit in bank 128 and marks the row a node plays', () => {
        const drums = soundfontRows('drum').find((group) => group.label === 'Drums')!.rows[0]!;
        expect(drums.sets).toEqual({ bank: DRUM_BANK, preset: 0 });
        expect(isCurrent(drums, { bank: DRUM_BANK, preset: 0 })).toBe(true);
        expect(isCurrent(drums, { bank: 0, preset: 0 })).toBe(false);
        expect(soundfontRows('').flatMap((group) => group.rows)).toHaveLength(129);
    });
});
