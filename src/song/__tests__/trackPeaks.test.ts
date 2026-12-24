import { describe, expect, it } from 'vitest';
import { trackPeaks } from '../trackPeaks';
import type { ArrangementClip } from '../types';

/** One second of a sound: loud in its first half, silent in its second. */
const sources = { a: { id: 'a', kind: 'audio' as const, name: 'A', assetId: 'a', frames: 100, sampleRate: 100, channels: 1, peaks: 'ff00' } };
const clip = (startTick: number, more: Partial<ArrangementClip> = {}): ArrangementClip => ({ id: `c${startTick}`, sourceId: 'a', startTick, lengthTick: 960, ...more });
/** At 60 a minute a beat of 960 ticks is a second. */
const loud = (...clips: ArrangementClip[]) => {
    const peaks = trackPeaks({ sources, tempoBpm: 60 }, { id: 't', ref: 't', clips }, 8);
    return Array.from({ length: 8 }, (_, x) => Math.round(peaks[x * 2 + 1]! * 100) / 100);
};

describe('a track of sound as one wave', () => {
    it('reaches from its first clip to its last, with silence between them', () => {
        expect(loud(clip(960), clip(2880))).toEqual([1, 1, 0, 0, 0, 1, 1, 0]);
    });

    it('is as loud as the clip is turned, and silent where one is muted', () => {
        expect(loud(clip(0, { gain: 0.5 }))).toEqual([0.5, 0.5, 0.5, 0.5, 0, 0, 0, 0]);
        expect(loud(clip(0), clip(960, { mute: true }))).toEqual([1, 1, 0, 0, 0, 0, 0, 0]);
    });

    it('comes again in every round of a loop', () => {
        expect(loud(clip(0, { lengthTick: 3840, round: 960 }))).toEqual([1, 0, 1, 0, 1, 0, 1, 0]);
        expect(loud(clip(0, { lengthTick: 3840, round: 960, into: 480 }))).toEqual([0, 1, 0, 1, 0, 1, 0, 1]);
    });

    it('is drawn as long as it sounds where the tempo changes, and by its beats where it follows', () => {
        // Two beats of one second each and two of half a second: three seconds of a sound of three.
        const three = { ...sources.a, frames: 300, peaks: 'ff00ff' };
        const seen = (naturalBpm?: number) => {
            const peaks = trackPeaks({ sources: { a: { ...three, ...(naturalBpm && { naturalBpm }) } }, tempoBpm: 60, tempos: [{ tick: 0, bpm: 60 }, { tick: 1920, bpm: 120 }] }, { id: 't', ref: 't', clips: [clip(0, { lengthTick: 3840 })] }, 8);
            return Array.from({ length: 8 }, (_, x) => Math.round(peaks[x * 2 + 1]! * 100) / 100);
        };
        expect(seen()).toEqual([1, 1, 0, 0, 1, 1, 1, 1]);
        // Made at 80, its three seconds are four beats, whatever the tempo.
        expect(seen(80)).toEqual([1, 1, 1, 0, 0, 0, 1, 1]);
    });
});
