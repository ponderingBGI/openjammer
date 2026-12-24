/** The song out of the loudspeakers is told from somebody who sings to it. */

import { describe, expect, it } from 'vitest';
import { Slowly, SongAgain } from '../songAgain';

const RATE = 48000;
const SECONDS = 7;
const QUIET = 1e-7;

/** Numbers that look like chance and are the same each time. */
function chance(seed: number): () => number {
    let at = seed;
    return () => {
        at = (at * 1664525 + 1013904223) >>> 0;
        return at / 2 ** 31 - 1;
    };
}
/** A tune: a note each 0.4 s, by a synth, or by a voice that is never quite there and wavers. */
function tune(who: 'synth' | 'voice', loud = 0.1): Float32Array {
    const sound = new Float32Array(SECONDS * RATE);
    const some = chance(who === 'voice' ? 7 : 3);
    [60, 64, 67, 64, 60, 65, 69, 65, 59, 62, 67, 62, 60, 64, 67, 72, 71].forEach((pitch, note) => {
        const hz = 440 * 2 ** ((pitch - 69) / 12);
        const parts = Array.from({ length: 6 }, () => (who === 'voice' ? some() * Math.PI : 0));
        let turned = 0;
        for (let i = 0; i < 0.38 * RATE; i++) {
            const wavers = who === 'voice' ? 0.015 * Math.sin((2 * Math.PI * 5.5 * i) / RATE) : 0;
            turned += (2 * Math.PI * hz * (1 + wavers)) / RATE;
            const swells = Math.min(1, i / 1000, (0.38 * RATE - i) / 2000);
            const at = Math.round(note * 0.4 * RATE) + i;
            if (at < sound.length) sound[at]! += parts.reduce((sum, part, k) => sum + Math.sin((k + 1) * turned + part) / (k + 1), 0) * loud * swells;
        }
    });
    return sound;
}
/** What comes back from a room with loudspeakers: later, and with its walls. */
function room(sound: Float32Array, late: number): Float32Array {
    const some = chance(11);
    const walls = Array.from({ length: 60 }, (_, i) => [Math.round((late + (i ? 0.004 + (some() + 1) * 0.12 : 0)) * RATE), i ? some() * 0.3 * 0.96 ** i : 1] as const);
    const hiss = chance(5);
    return sound.map((_, i) => walls.reduce((sum, [after, loud]) => sum + (i >= after ? sound[i - after]! * loud : 0), 0) * 0.5 + hiss() * 2e-4);
}
const together = (a: Float32Array, b: Float32Array): Float32Array => a.map((x, i) => x + b[i]!);

/** Whether `heard`, beside what the speaker plays, is only the song again. */
function isOnly(heard: Float32Array, plays: Float32Array, { mine = false, since = 0, frames = heard.length } = {}): boolean {
    const [ear, sound] = [new Slowly(RATE), new Slowly(RATE)];
    ear.hear(0, new Float32Array(RATE), 1);
    if (since < RATE) sound.hear(since, new Float32Array(RATE - since), 1);
    const again = new SongAgain(ear, RATE);
    for (let at = 0; at < frames; at += 4800) {
        ear.hear(RATE + at, heard.subarray(at, at + 4800), 1);
        if (RATE + at >= since) sound.hear(RATE + at, plays.subarray(at, at + 4800), 1);
        again.look([{ sound, mine }], QUIET);
    }
    again.look([{ sound, mine }], QUIET, RATE + frames);
    return again.only;
}

describe('the song again', () => {
    const song = tune('synth');
    const voice = tune('voice');

    it.each([0.01, 0.1, 0.4])('is what comes back from the loudspeakers, %s s later', (late) => {
        expect(isOnly(room(song, late), song)).toBe(true);
    });
    it('is not a voice over it, though it sings the same tune, and softer', () => {
        expect(isOnly(together(room(song, 0.03), voice), song)).toBe(false);
        expect(isOnly(together(room(song, 0.03), tune('voice', 0.05)), song)).toBe(false);
    });
    it('is not a voice alone, with the song in headphones', () => {
        expect(isOnly(voice, song)).toBe(false);
        expect(isOnly(voice, new Float32Array(voice.length))).toBe(false);
    });
    it('is not one line that is sung in all of it', () => {
        const line = voice.map((x, i) => (i > 4.4 * RATE && i < 5.6 * RATE ? x : 0));
        expect(isOnly(together(room(song, 0.03), line), song)).toBe(false);
    });
    it('is still told where the voice goes to the speaker with the song', () => {
        expect(isOnly(voice, together(song, voice), { mine: true })).toBe(false);
        const back = room(song, 0.03);
        expect(isOnly(back, together(song, back), { mine: true })).toBe(true);
    });
    it('is told from the moment that the song is listened to', () => {
        const since = 1.5 * RATE;
        const word = voice.map((x, i) => (i > 0.9 * RATE && i < 1.8 * RATE ? x : 0));
        expect(isOnly(room(song, 0.03), song, { since })).toBe(true);
        expect(isOnly(together(room(song, 0.03), word), song, { since })).toBe(false);
    });
    it('is told of the short rest of a phrase, by what was heard before it', () => {
        const [ear, sound] = [new Slowly(RATE), new Slowly(RATE)];
        ear.hear(0, together(room(song, 0.03), voice.map((x, i) => (i > 6.2 * RATE ? x : 0))), 1);
        sound.hear(0, song, 1);
        const only = (from: number, to: number) => {
            const again = new SongAgain(ear, from * RATE);
            again.look([{ sound, mine: false }], QUIET, to * RATE);
            return again.only;
        };
        expect(only(5.8, 6.1)).toBe(true);
        expect(only(6.4, 6.8)).toBe(false);
    });
    it('is never said where it can not be told', () => {
        expect(isOnly(room(song, 0.03), song, { frames: RATE / 2 })).toBe(false);
        const again = new SongAgain(new Slowly(RATE), 0);
        again.look(null, QUIET, RATE);
        expect(again.only).toBe(false);
    });
});
