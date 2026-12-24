import { describe, expect, it } from 'vitest';
import { framesPerTick, loopBpm, playedTo } from '../loopTempo';
import { emptySong } from '../emptySong';
import { sourceDelta } from '../time';
import type { Arrangement, AudioSource } from '../types';

const sound = (seconds: number, name = 'Loop'): AudioSource => ({ id: 'a', kind: 'audio', name, assetId: 'a', frames: Math.round(seconds * 48_000), sampleRate: 48_000, channels: 1 });

describe('the tempo of a loop', () => {
    it('is what its length says, where it is whole beats of four at about the tempo found', () => {
        // Two bars at 96.
        expect(loopBpm(sound(5), 96.03)).toBe(96);
        expect(loopBpm(sound(5), 0)).toBe(0);
    });

    it('is what its name says before what was found', () => {
        expect(loopBpm(sound(5, 'dusty_96bpm_Am'), 143)).toBe(96);
        expect(loopBpm(sound(5, 'dusty 96 BPM'), 0)).toBe(96);
        expect(loopBpm(sound(5, 'take 96'), 0)).toBe(0);
        // A name that does not fit its length is not believed.
        expect(loopBpm(sound(5, 'dusty 110bpm'), 96)).toBe(96);
    });

    it('allows a tail, and nothing else', () => {
        expect(loopBpm(sound(5.05), 96)).toBe(96);
        expect(loopBpm(sound(5.5), 96)).toBe(0);
        expect(loopBpm(sound(4.9), 96)).toBe(0);
    });

    it('is none for a hit and none for a song', () => {
        expect(loopBpm(sound(0.4), 120)).toBe(0);
        expect(loopBpm(sound(180), 120)).toBe(0);
    });
});

describe('the tempo a take was played to', () => {
    const clip = (id: string, startTick: number, more = {}) => ({ id, sourceId: 's', startTick, lengthTick: 3840, ...more });
    const track = (id: string, clips: ReturnType<typeof clip>[], more = {}) => ({ id, ref: id, name: id, clips, ...more });
    const sources = { s: { id: 's', kind: 'midi', name: 'S', notes: [], lengthTick: 3840 }, free: sound(2), loop: { ...sound(2), naturalBpm: 98 } } as Arrangement['sources'];
    const song = (clips: ReturnType<typeof clip>[], more: Partial<Arrangement> = {}, how = {}): Arrangement => ({ ...emptySong(), tempoBpm: 98, sources, tracks: [track('t', clips, how)], ...more });

    it('is the song\'s where something kept time, and none where it was played freely', () => {
        expect(playedTo(song([]), 0, 3840, true)).toBe(98);
        expect(playedTo(song([clip('drums', 0)]), 1920, 5760, false)).toBe(98);
        expect(playedTo(song([]), 0, 3840, false)).toBe(0);
        // What the take itself lies on, what is silent and what lies elsewhere keep no time.
        expect(playedTo(song([clip('take', 0)]), 0, 3840, false, 't')).toBe(0);
        expect(playedTo(song([clip('drums', 0, { mute: true })]), 0, 3840, false)).toBe(0);
        expect(playedTo(song([clip('drums', 0)], {}, { mute: true }), 0, 3840, false)).toBe(0);
        expect(playedTo(song([clip('drums', 0)]), 3840, 7680, false)).toBe(0);
    });

    it('is none where all that was heard goes at its own speed: they stay together', () => {
        expect(playedTo(song([clip('guitar', 0, { sourceId: 'free' })]), 0, 3840, false)).toBe(0);
        expect(playedTo(song([clip('guitar', 0, { sourceId: 'loop' })]), 0, 3840, false)).toBe(98);
    });

    it('is of what is heard: another alone keeps the time, also as one of a group', () => {
        const alone = (how: object, more: object) => song([], { tracks: [track('t', [clip('drums', 0)], how), track('u', [], more)] });
        expect(playedTo(alone({}, { solo: true }), 0, 3840, false)).toBe(0);
        expect(playedTo(alone({ solo: true }, {}), 0, 3840, false)).toBe(98);
        expect(playedTo(alone({ into: 'u' }, { solo: true }), 0, 3840, false)).toBe(98);
    });

    it('is the one there, and none where the song changes its tempo meanwhile', () => {
        const turns = song([], { tempos: [{ tick: 0, bpm: 98 }, { tick: 3840, bpm: 120 }, { tick: 7680, bpm: 90, glide: true }, { tick: 11_520, bpm: 100 }] });
        expect(playedTo(turns, 0, 3840, true)).toBe(98);
        expect(playedTo(turns, 3840, 7680, true)).toBe(120);
        expect(playedTo(turns, 1920, 5760, true)).toBe(0);
        expect(playedTo(turns, 8000, 9000, true)).toBe(0);
        expect(playedTo(turns, 11_520, 20_000, true)).toBe(100);
    });
});

describe('a sound that follows the tempo', () => {
    it('goes by in the same ticks at any tempo of the song', () => {
        const own = sound(5);
        const follows = { ...own, naturalBpm: 96 };
        // At 120 a beat of 960 ticks is 24,000 frames; the loop's own is 30,000.
        expect([120, 90].map((tempoBpm) => Math.round(framesPerTick(own, { tempoBpm }) * 960))).toEqual([24_000, 32_000]);
        expect([120, 90].map((tempoBpm) => Math.round(framesPerTick(follows, { tempoBpm }) * 960))).toEqual([30_000, 30_000]);
        const song = (source: AudioSource): Arrangement => ({ ...emptySong(), tempoBpm: 120, sources: { a: source } });
        expect(sourceDelta(song(own), 'a', 0, 960)).toBe(24_000);
        expect(sourceDelta(song(follows), 'a', 0, 960)).toBe(30_000);
    });
});
