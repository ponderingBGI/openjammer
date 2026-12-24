/** The loudness of a sound, held to what ITU-R BS.1770 says of a few. */

import { describe, expect, it } from 'vitest';
import { Loudness } from '../loudness';

/** So many seconds of a tone, on as many channels as asked. */
function tone(hz: number, level: number, seconds: number, rate = 48_000, channels = 2): Float32Array {
    return Float32Array.from({ length: seconds * rate * channels }, (_, at) => level * Math.sin((2 * Math.PI * hz * Math.floor(at / channels)) / rate));
}
const lufsOf = (rate: number, channels: number, ...pieces: Float32Array[]) => {
    const loudness = new Loudness(rate, channels);
    for (const piece of pieces) loudness.push(piece);
    return loudness.lufs;
};

describe('how loud a sound is', () => {
    it('is what the standard says: a full tone of 997 Hz on one side is -3.01 LUFS, at any rate', () => {
        for (const rate of [44_100, 48_000, 96_000]) expect(lufsOf(rate, 1, tone(997, 1, 2, rate, 1))).toBeCloseTo(-3.01, 1);
        expect(lufsOf(48_000, 2, tone(997, 0.1, 2))).toBeCloseTo(-20, 1);
    });

    it('goes by the ear: low is softer than its level, high is louder', () => {
        const [low, middle, high] = [40, 997, 8000].map((hz) => lufsOf(48_000, 2, tone(hz, 0.1, 2))!);
        expect(low).toBeLessThan(middle! - 5);
        expect(high).toBeGreaterThan(middle! + 3);
    });

    it('leaves out silence, and what is far softer than the rest', () => {
        const [loud, soft, silence] = [tone(997, 0.1, 4), tone(997, 0.01, 8), new Float32Array(48_000 * 2 * 8)];
        expect(lufsOf(48_000, 2, loud, silence)).toBeCloseTo(-20, 0);
        expect(lufsOf(48_000, 2, loud, soft)).toBeCloseTo(-20, 0);
        expect(lufsOf(48_000, 2, silence)).toBeNull();
        expect(lufsOf(48_000, 2, tone(997, 1, 0.3))).toBeNull();
    });

    it('is the same however the sound is cut, with its peak', () => {
        const whole = tone(440, 0.5, 1);
        const cut = new Loudness(48_000, 2);
        for (let at = 0; at < whole.length; at += 1024) cut.push(whole.subarray(at, at + 1024));
        expect(cut.lufs).toBe(lufsOf(48_000, 2, whole));
        expect(cut.peak).toBeCloseTo(0.5, 3);
        expect(cut.seconds).toBeCloseTo(1, 5);
    });
});
