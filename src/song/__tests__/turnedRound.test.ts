import { describe, expect, it } from 'vitest';
import { framesHeard, loopTurnedRound, loudestOf, notesTurnedRound, turnedRound } from '../turnedRound';
import { stripAt } from '../strips';
import type { Arrangement, ArrangementClip, MidiSource } from '../types';
import { applyVerbs, type Verb } from '../verbs';

const clip = (more: Partial<ArrangementClip> = {}): ArrangementClip => ({ id: 'a', sourceId: 'sound', startTick: 960, lengthTick: 3840, sourceStart: 1000, ...more });
/** 120 BPM: a beat is 960 ticks and 24000 frames. */
const song = (one: ArrangementClip): Arrangement => ({
    name: 'Song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] },
    sources: {
        sound: { id: 'sound', kind: 'audio', name: 'Sound', assetId: 'sound', file: 'sound.wav', sampleRate: 48000, channels: 1, frames: 480000 },
        turned: { id: 'turned', kind: 'audio', name: 'Sound reversed', assetId: 'turned', file: 'turned.wav', sampleRate: 48000, channels: 1, frames: 480000 },
        tune: { id: 'tune', kind: 'midi', name: 'Tune', lengthTick: 3840, notes: [
            { id: 'one', tick: 0, durTick: 480, pitch: 60, vel: 100 },
            { id: 'two', tick: 960, durTick: 960, pitch: 62, vel: 100 },
            { id: 'long', tick: 2880, durTick: 1920, pitch: 64, vel: 100 },
            { id: 'past', tick: 3840, durTick: 480, pitch: 65, vel: 100 },
        ] },
    },
    tracks: [{ id: 'track', ref: 'track', name: 'Track', clips: [one] }],
} as Arrangement);
const after = (one: ArrangementClip, verbs: Verb[]) => applyVerbs(song(one), verbs).next.tracks[0]!.clips[0]!;

describe('a clip turned round', () => {
    it('hears what it plays: all of it, and of a loop one round', () => {
        expect(framesHeard(song(clip()), clip())).toEqual({ from: 1000, to: 97000 });
        expect(framesHeard(song(clip()), clip({ round: 960 }))).toEqual({ from: 1000, to: 25000 });
    });

    it('has its fades and its line the other way round, and twice is as it was', () => {
        const one = clip({ fadeIn: { lengthTick: 100, curve: 'linear' }, envelope: [{ tick: 0, gain: 1 }, { tick: 960, gain: 0.5 }] } as Partial<ArrangementClip>);
        const once = after(one, turnedRound(one, 'turned', 5));
        expect(once).toMatchObject({ sourceId: 'turned', sourceStart: 5, fadeOut: { lengthTick: 100 }, envelope: [{ tick: 2880, gain: 0.5 }, { tick: 3840, gain: 1 }] });
        expect(once.fadeIn).toBeUndefined();
        expect(after(once, turnedRound(once, 'sound', 1000))).toEqual(one);
    });

    it('begins a loop where it ended', () => {
        // Two and a half rounds from a quarter in: it ends three quarters in, so backwards it is a quarter in.
        const one = clip({ round: 1536, into: 384 });
        expect(after(one, loopTurnedRound(one)).into).toBe(1536 * 3 - 384 - 3840);
        const twice = after(one, loopTurnedRound(one));
        expect(after(twice, loopTurnedRound(twice)).into).toBe(384);
        expect(loopTurnedRound(clip())).toEqual([]);
    });
});

describe('the loudest place of a clip', () => {
    it('counts what is heard, along the line drawn on it', () => {
        expect(loudestOf(clip(), [0.1, 0.5, 0.2, 0.1])).toBe(0.5);
        expect(loudestOf(clip({ envelope: [{ tick: 0, gain: 0 }, { tick: 1919, gain: 0 }, { tick: 1920, gain: 2 }] }), [0.1, 0.5, 0.2, 0.1])).toBeCloseTo(0.4);
        expect(loudestOf(clip({ lengthTick: 480, round: 960 }), [0.1, 0.1, 0.9, 0.9])).toBe(0.1);
        expect(loudestOf(clip({ lengthTick: 960, round: 960, into: 480 }), [0.7, 0.1, 0.2, 0.2])).toBe(0.7);
    });
});

describe('notes played backwards', () => {
    const at = (verbs: Verb[]) => {
        const source = applyVerbs(song(clip()), verbs).next.sources!.tune!;
        return source.kind === 'midi' ? Object.fromEntries(source.notes.map(({ id, tick, durTick }) => [id, [tick, durTick]])) : {};
    };

    it('end where they began, and one that rings over the end is cut there', () => {
        const { verbs } = notesTurnedRound(song(clip()), new Set(['one', 'two', 'long', 'past']), [0, 3840]);
        expect(at(verbs)).toEqual({ one: [3360, 480], two: [1920, 960], long: [0, 960], past: [3840, 480] });
    });

    it('keep to the time the chosen ones take', () => {
        const { verbs } = notesTurnedRound(song(clip()), new Set(['one', 'two']));
        expect(at(verbs)).toMatchObject({ one: [1440, 480], two: [0, 960], long: [2880, 1920] });
        expect(notesTurnedRound(song(clip()), new Set(['one'])).verbs).toEqual([]);
    });

    it('take their bends along, unless a note stays among them', () => {
        const bent = song(clip());
        const tune = bent.sources!.tune as MidiSource;
        tune.bend = [{ tick: 0, value: 0 }, { tick: 960, value: 0 }, { tick: 1920, value: 1 }, { tick: 1921, value: 0 }];
        const bend = (chosen: string[]) => {
            const source = applyVerbs(bent, notesTurnedRound(bent, new Set(chosen)).verbs).next.sources!.tune as MidiSource;
            return [0, 480, 960, 1500].map((tick) => Math.round(stripAt(source.bend, tick) * 10) / 10);
        };
        expect(bend(['one', 'two'])).toEqual([1, 0.5, 0, 0]);
        // `two` stays, and with it the bend it has.
        expect(bend(['one', 'long'])).toEqual([0, 0, 0, 0.6]);
    });
});
