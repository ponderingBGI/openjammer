import { describe, expect, it } from 'vitest';
import { stripAt } from '../strips';
import { heardOf, partOf, pulledTo, roundAt, roundsOf, seamNear, tickInSource, timesOf } from '../rounds';
import { copyNotes, deleteRange, drawNotes, moveNotes, slipClips, splitAt, splitRange, trimClip, writtenOut } from '../ops';
import { applyVerbs, type Verb } from '../verbs';
import type { Arrangement, ArrangementClip, MidiSource } from '../types';

const BAR = 3840;

/** A bar of two notes, four times, from bar 2 on. */
const loop: ArrangementClip = { id: 'c', sourceId: 's', startTick: BAR, lengthTick: 4 * BAR, round: BAR };
const song = (clip: ArrangementClip = loop): Arrangement => ({
    id: 'song', name: 'Song', ppq: 960, tempoBpm: 120, graph: { nodes: [], connections: [] },
    sources: { s: { id: 's', kind: 'midi', name: 'Beat', lengthTick: BAR, notes: [{ id: 'kick', tick: 0, durTick: 240, pitch: 36, vel: 100 }, { id: 'snare', tick: 2880, durTick: 1200, pitch: 38, vel: 90 }] } },
    tracks: [{ id: 't', ref: 'n', clips: [clip] }],
} as unknown as Arrangement);
let minted = 0;
const mint = (prefix: string) => `${prefix}:${++minted}`;
const after = (arrangement: Arrangement, verbs: Verb[]) => applyVerbs(arrangement, verbs).next;
const clipsOf = (arrangement: Arrangement) => arrangement.tracks[0]!.clips;
const notesOf = (arrangement: Arrangement, clip: ArrangementClip) => {
    const source = arrangement.sources![clip.sourceId]!;
    return source.kind === 'midi' ? source.notes : [];
};
/** What one hears of a song: each note at its place in it. */
const heardIn = (arrangement: Arrangement) => clipsOf(arrangement)
    .flatMap((clip) => notesOf(arrangement, clip).flatMap((note) => heardOf(note, clip).map(({ tick, endTick }) => `${note.pitch} ${tick} ${endTick}`))).sort();

describe('the rounds of a clip', () => {
    it('is one for a clip that plays once', () => {
        const clip = { startTick: 100, lengthTick: 200, sourceStart: 50 };
        expect(roundsOf(clip)).toEqual([{ origin: 100, from: 100, to: 300 }]);
        expect(tickInSource(clip, 130)).toBe(80);
        expect(timesOf(clip)).toBe(1);
    });

    it('come one after another, the last cut where the clip ends', () => {
        const clip = { startTick: 100, lengthTick: 250, round: 100, into: 30 };
        expect(roundsOf(clip)).toEqual([{ origin: 70, from: 100, to: 170 }, { origin: 170, from: 170, to: 270 }, { origin: 270, from: 270, to: 350 }]);
        expect(roundAt(clip, 200)).toEqual({ origin: 170, from: 170, to: 270 });
        expect([100, 169, 170, 349].map((tick) => tickInSource(clip, tick))).toEqual([30, 99, 0, 79]);
        expect(timesOf(clip)).toBeCloseTo(2.8);
    });

    it('lets a note through each time, and no more of it than lies in the round', () => {
        const once = { startTick: 1000, sourceStart: 100, lengthTick: 200 };
        expect(heardOf({ tick: 80, durTick: 40 }, once)).toEqual([{ tick: 1000, endTick: 1020, shift: 900 }]);
        expect(heardOf({ tick: 290, durTick: 40 }, once)).toEqual([{ tick: 1190, endTick: 1200, shift: 900 }]);
        expect(heardOf({ tick: 310, durTick: 20 }, once)).toEqual([]);
        expect(heardIn(song())).toEqual([1, 2, 3, 4].flatMap((bar) => [`36 ${bar * BAR} ${bar * BAR + 240}`, `38 ${bar * BAR + 2880} ${(bar + 1) * BAR}`]).sort());
    });
});

describe('a clip pulled off its roll', () => {
    const once: ArrangementClip = { id: 'c', sourceId: 's', startTick: BAR, lengthTick: BAR };

    it('plays what it was again and again, and is a plain clip when it is pushed back', () => {
        const out = pulledTo(song(once), once, 4 * BAR);
        expect(out).toEqual({ ...once, lengthTick: 3 * BAR, round: BAR });
        expect(pulledTo(song(out), out, 4.5 * BAR)).toEqual({ ...once, lengthTick: 3.5 * BAR, round: BAR });
        expect(pulledTo(song(out), out, 0)).toEqual(once);
    });

    it('feels the seams', () => {
        expect(seamNear(once, 2 * BAR + 100)).toBe(2 * BAR);
        expect(seamNear(once, 4 * BAR - 100)).toBe(4 * BAR);
        expect(seamNear({ ...once, round: BAR, lengthTick: 3 * BAR, into: 960 }, 0)).toBe(2 * BAR - 960);
    });

    it('knows a sound by its frames: a round begins where the sound does', () => {
        const sound = song(once);
        sound.sources = { s: { id: 's', kind: 'audio', name: 'Loop', assetId: 'a', frames: 96_000, sampleRate: 48_000, channels: 2 } as never };
        const loops = pulledTo(sound, { ...once, sourceStart: 4800 }, 4 * BAR);
        expect(loops).toMatchObject({ sourceStart: 4800, round: BAR, lengthTick: 3 * BAR });
        // Half a bar at 120 is a second.
        expect(partOf(sound, loops, 2.5 * BAR, 3 * BAR)).toEqual({ ...once, startTick: 2.5 * BAR, lengthTick: BAR / 2, sourceStart: 4800 + 48_000 });
        expect(partOf(sound, loops, 2.5 * BAR, 4 * BAR)).toMatchObject({ sourceStart: 4800, round: BAR, into: BAR / 2 });
    });
});

describe('cutting a loop', () => {
    it('sounds the same wherever it is cut', () => {
        const before = song();
        for (const at of [BAR + 960, 2 * BAR, 2 * BAR + 3000, 4 * BAR + 960]) expect(heardIn(after(before, splitAt(before, ['c'], at, mint).verbs)).filter((note) => !note.startsWith('38'))).toEqual(heardIn(before).filter((note) => !note.startsWith('38')));
        expect(heardIn(after(before, splitRange(before, 2 * BAR, 3 * BAR, ['t'], mint).verbs))).toEqual(heardIn(before));
    });

    it('gives what is cut off notes of its own, for a fill', () => {
        const before = song();
        const cut = splitAt(before, ['c'], 4 * BAR, mint);
        const now = after(before, cut.verbs);
        const [rest, fill] = clipsOf(now);
        expect(fill).toMatchObject({ id: cut.selectedClipIds![0], startTick: 4 * BAR, lengthTick: BAR });
        expect(fill!.round).toBeUndefined();
        expect(fill!.sourceId).not.toBe(rest!.sourceId);
        expect(notesOf(now, fill!).map(({ id }) => id)).not.toContain('kick');
        expect(applyVerbs(now, applyVerbs(before, cut.verbs).inverse).next).toEqual(before);
    });

    it('goes on in time on both sides of what is taken out', () => {
        const before = song();
        const now = after(before, deleteRange(before, 2 * BAR + 960, 3 * BAR + 960, ['t'], mint).verbs);
        expect(clipsOf(now).map(({ startTick, round, into }) => [startTick, round, into])).toEqual([[BAR, BAR, undefined], [3 * BAR + 960, BAR, 960]]);
        expect(heardIn(now)).toEqual(heardIn(before).filter((note) => note !== `38 ${2 * BAR + 2880} ${3 * BAR}` && note !== `36 ${3 * BAR} ${3 * BAR + 240}`));
    });

    it('goes on when its edges are pulled, also before it began', () => {
        const before = song({ ...loop, startTick: 2 * BAR, lengthTick: 2 * BAR });
        const longer = after(before, trimClip(before, ['c'], 'start', BAR - 960).verbs);
        expect(clipsOf(longer)[0]).toMatchObject({ startTick: BAR - 960, lengthTick: 3 * BAR + 960, round: BAR, into: BAR - 960 });
        expect(heardIn(longer)).toContain(`36 ${BAR} ${BAR + 240}`);
        const short = after(before, trimClip(before, ['c'], 'end', 2 * BAR + 960).verbs);
        expect(clipsOf(short)[0]).toEqual({ id: 'c', sourceId: 's', startTick: 2 * BAR, lengthTick: 960 });
    });

    it('turns under its window when it is slipped', () => {
        const before = song();
        expect(clipsOf(after(before, slipClips(before, ['c'], -960).verbs))[0]).toMatchObject({ round: BAR, into: BAR - 960, startTick: BAR });
    });
});

describe('the notes of a loop', () => {
    it('go round: what leaves at one end comes in at the other', () => {
        const before = song();
        const now = after(before, moveNotes(before, ['snare'], 1920).verbs);
        expect(notesOf(now, clipsOf(now)[0]!).find(({ id }) => id === 'snare')!.tick).toBe(960);
        expect(clipsOf(now)[0]!.lengthTick).toBe(4 * BAR);
        const back = after(before, moveNotes(before, ['kick'], -960).verbs);
        expect(notesOf(back, clipsOf(back)[0]!).find(({ id }) => id === 'kick')!.tick).toBe(2880);
        const copied = after(before, copyNotes(before, ['kick'], BAR + 960, 0, mint).verbs);
        expect(notesOf(copied, clipsOf(copied)[0]!).map(({ tick }) => tick).sort((a, b) => a - b)).toEqual([0, 960, 2880]);
    });

    it('are heard in every round once one is put in', () => {
        const before = song();
        const now = after(before, drawNotes(before, 'c', [{ tick: tickInSource(loop, 3 * BAR + 1920), durTick: 240, pitch: 42, vel: 80 }], mint).verbs);
        expect(heardIn(now).filter((note) => note.startsWith('42'))).toEqual([1, 2, 3, 4].map((bar) => `42 ${bar * BAR + 1920} ${bar * BAR + 2160}`).sort());
    });

    it('can all be written out, and sound the same', () => {
        const before = song({ ...loop, into: 960 });
        const now = after(before, writtenOut(before, clipsOf(before)[0]!, mint));
        expect(clipsOf(now)[0]!.round).toBeUndefined();
        expect(heardIn(now)).toEqual(heardIn(before));
    });

    it('keep their bends in every round when they are written out', () => {
        const before = song({ ...loop, into: 960 });
        (before.sources!.s as MidiSource).bend = [{ tick: 0, value: 0 }, { tick: 1920, value: 1 }, { tick: 1921, value: 0 }];
        const now = after(before, writtenOut(before, clipsOf(before)[0]!, mint));
        const [was, is] = [before, now].map((arrangement) => {
            const clip = clipsOf(arrangement)[0]!;
            const { bend } = arrangement.sources![clip.sourceId] as MidiSource;
            return Array.from({ length: 63 }, (_, i) => stripAt(bend, tickInSource(clip, BAR + 100 + i * 240)));
        });
        is!.forEach((value, i) => expect(value).toBeCloseTo(was![i]!, 2));
        expect(Math.max(...is!.slice(50))).toBeGreaterThan(0.7);
    });
});
