import { describe, expect, it } from 'vitest';
import {
    betweenPitches, clipTimeView, fitPitches, MIN_RESIZE_EDGE_WIDTH_PX, movePitches, noteForce, noteInSong, openingPitches, pitchesShown,
    resizeEdge, scalePitches, shouldAutoDetectDrums, showPitches,
} from '../geometry';
import { buildPaperSketch } from '../../../song/songs/paperSketch';

describe('piano-roll geometry', () => {
    it('BC-32 exposes resize zones from 10px up and caps them at 8px', () => {
        // HA-18: ten pixels is where the edges START working. The floor used to
        // be EXCLUSIVE (`width <= 10 -> null`), so a note exactly ten pixels wide
        // — the width one `Ctrl+wheel` notch produced from the inline roll's old
        // opening zoom — was still un-trimmable, with a cursor that never changed
        // to say so.
        expect(resizeEdge(1, MIN_RESIZE_EDGE_WIDTH_PX)).toBe('start');
        expect(resizeEdge(9, MIN_RESIZE_EDGE_WIDTH_PX)).toBe('end');
        expect(resizeEdge(1, MIN_RESIZE_EDGE_WIDTH_PX - 1)).toBeNull();
        expect(resizeEdge(7, 30)).toBe('start');
        expect(resizeEdge(9, 30)).toBeNull();
        expect(resizeEdge(23, 30)).toBe('end');
    });

    it('fills a note with its track the harder it was played, and never past the ends of the scale', () => {
        expect(noteForce(0)).toBeCloseTo(0.28);
        expect(noteForce(127)).toBeCloseTo(0.95);
        expect(noteForce(64)).toBeGreaterThan(noteForce(32));
        expect(noteForce(-40)).toBe(noteForce(0));
        expect(noteForce(400)).toBe(noteForce(127));
    });

    it('lets through what lies in the clip and no more', () => {
        const clip = { id: 'c', sourceId: 's', startTick: 1000, sourceStart: 100, lengthTick: 200 };
        expect(noteInSong({ tick: 80, durTick: 40, pitch: 60 }, clip)).toEqual({ tick: 1000, endTick: 1020 });
        expect(noteInSong({ tick: 290, durTick: 40, pitch: 60 }, clip)).toEqual({ tick: 1190, endTick: 1200 });
        expect(noteInSong({ tick: 310, durTick: 20, pitch: 60 }, clip)).toBeNull();
    });

    it('auto-detects a compact GM drum pitch set only', () => {
        expect(shouldAutoDetectDrums([{ tick: 0, durTick: 1, pitch: 36 }, { tick: 10, durTick: 1, pitch: 42 }])).toBe(true);
        expect(shouldAutoDetectDrums([{ tick: 0, durTick: 1, pitch: 20 }])).toBe(false);
        expect(shouldAutoDetectDrums([])).toBe(false);
    });
});

/**
 * W6-SHIP item 5 — the first clip a new player opens is not a drum grid.
 *
 * The old rule was `pitches.size <= 16 && every pitch in [35, 81]`, which is most
 * tonal music. The SHIPPED starter matched it: "Nylon Chords" is a four-note
 * karplus arpeggio in A minor, and it opened as duration-less 10px diamonds beside
 * a key gutter reading `D5 · C#5 · … · Low bongo · Ride · Cowbell`. Both halves of
 * that are visible damage — the labels are wrong, and collapsing every note to a
 * diamond throws away the difference between a 480-tick note and a 60-tick one.
 *
 * So the predicate now needs a kit SIGNAL. The three tests below are the three
 * signals, and the first one is the regression: the real shipped starter, built by
 * the real builder, not a fixture that approximates it.
 */
describe('drum-mode detection needs a kit signal', () => {
    /** The starter's chord clip, straight out of the shipping song builder. */
    function starterChordNotes() {
        const arrangement = buildPaperSketch();
        const track = arrangement.tracks.find((item) => item.ref === 'chords')!;
        const source = arrangement.sources![track.clips[0]!.sourceId]!;
        return source.kind === 'midi' ? source.notes : [];
    }

    it('opens the shipped starter melodic', () => {
        const notes = starterChordNotes();
        expect(notes.length, 'the starter really does have a chord part').toBeGreaterThan(0);
        // It is exactly the shape the old rule fell for: few distinct pitches,
        // all of them inside the 35-81 window.
        const pitches = new Set(notes.map((note) => note.pitch));
        expect(pitches.size).toBeLessThanOrEqual(16);
        expect([...pitches].every((pitch) => pitch >= 35 && pitch <= 81)).toBe(true);
        // And it is melodic, because the notes are HELD.
        expect(shouldAutoDetectDrums(notes, { trackName: 'Nylon Chords', ppq: 960 })).toBe(false);
    });

    it('opens a real drum clip as drums, on shape alone', () => {
        // A two-bar kick/snare/hat groove: every pitch named in the GM map, every
        // note a hit rather than a held pitch.
        const groove = [36, 42, 38, 42, 36, 42, 38, 42].map((pitch, index) => ({
            tick: index * 240, durTick: 60, pitch, vel: 100,
        }));
        expect(shouldAutoDetectDrums(groove, { ppq: 960 })).toBe(true);
    });

    it('takes the instrument at its word when it is a kit', () => {
        // The one unambiguous statement in the system beats every heuristic, even
        // for material whose SHAPE says melodic (held notes, an unmapped pitch).
        const held = [{ tick: 0, durTick: 1920, pitch: 74, vel: 90 }];
        expect(shouldAutoDetectDrums(held, {})).toBe(false);
        expect(shouldAutoDetectDrums(held, { instrumentIsPercussion: true })).toBe(true);
        expect(shouldAutoDetectDrums(held, { trackName: 'Drums' })).toBe(true);
        expect(shouldAutoDetectDrums(held, { instrumentId: 'gm-standard-kit' })).toBe(true);
    });

    it('one held note is enough to disqualify a kit-shaped clip', () => {
        // Things you hold are pitches. The tie goes to melodic on purpose: opening
        // a kit melodic costs one click of the Drums toggle, opening a song as
        // drums misnames every row and discards every duration on screen.
        const hits = [36, 38, 42].map((pitch, index) => ({ tick: index * 240, durTick: 60, pitch }));
        expect(shouldAutoDetectDrums(hits, { ppq: 960 })).toBe(true);
        expect(shouldAutoDetectDrums([...hits, { tick: 720, durTick: 960, pitch: 36 }], { ppq: 960 })).toBe(false);
    });

    it('rejects a pitch the GM map does not name, not merely one outside a window', () => {
        // 58 (Vibraslap) sits inside the old 35-81 window and is NOT in the map
        // the key gutter reads from — which is exactly how the starter ended up
        // with `A#3` sitting between `Ride` and `Crash` in a drum-mode gutter.
        const withUnmapped = [
            { tick: 0, durTick: 60, pitch: 36 },
            { tick: 240, durTick: 60, pitch: 58 },
        ];
        expect(shouldAutoDetectDrums(withUnmapped, { ppq: 960 })).toBe(false);
    });
});

describe('the pitches one looks at', () => {
    const rowOf = (pitches: { lo: number; hi: number }, height: number) => height / (pitches.hi - pitches.lo + 1);
    const note = (pitch: number) => ({ tick: 0, durTick: 480, pitch });

    it('opens on all the notes when a hand can still take them', () => {
        const pitches = openingPitches([note(48), note(60), note(72)], 320, false);
        expect(pitches.lo).toBeLessThanOrEqual(48);
        expect(pitches.hi).toBeGreaterThanOrEqual(72);
        expect(rowOf(pitches, 320)).toBeGreaterThanOrEqual(8);
    });

    it('opens where most of the notes are when they are too far apart for that', () => {
        const pitches = openingPitches([note(12), note(60), note(61), note(62), note(120)], 320, false);
        expect(rowOf(pitches, 320)).toBeCloseTo(8);
        expect(pitches.lo).toBeLessThan(60);
        expect(pitches.hi).toBeGreaterThan(62);
        expect(pitches.lo).toBeGreaterThan(12);
    });

    it('opens an empty clip round middle C, and one note in rows no taller than a hand needs', () => {
        const empty = openingPitches([], 320, false);
        expect(empty.lo).toBeLessThan(60);
        expect(empty.hi).toBeGreaterThan(60);
        expect(rowOf(openingPitches([note(60)], 320, false), 320)).toBeCloseTo(16);
        expect(rowOf(openingPitches([note(36)], 320, true), 320)).toBeCloseTo(20);
    });

    it('keeps the rows takeable at any height', () => {
        expect(rowOf(fitPitches({ lo: 0, hi: 127 }, 320, false), 320)).toBeCloseTo(8);
        expect(rowOf(fitPitches({ lo: 0, hi: 127 }, 320, true), 320)).toBeCloseTo(13);
        expect(rowOf(fitPitches({ lo: 60, hi: 62 }, 320, false), 320)).toBeCloseTo(16);
        const fits = { lo: 50, hi: 79 };
        expect(fitPitches(fits, 320, false)).toBe(fits);
    });

    it('moves up and down as far as there are pitches', () => {
        expect(movePitches({ lo: 40, hi: 59 }, 5)).toEqual({ lo: 45, hi: 64 });
        expect(movePitches({ lo: 40, hi: 59 }, 500)).toEqual({ lo: 108, hi: 127 });
        expect(movePitches({ lo: 40, hi: 59 }, -500)).toEqual({ lo: 0, hi: 19 });
    });

    it('makes the rows taller about the pitch under the hand, within what a hand needs', () => {
        const from = { lo: 40, hi: 71 };
        const taller = scalePitches(from, 1.25, 56, 320, false);
        expect(rowOf(taller, 320)).toBeCloseTo(12.5);
        // The pitch under the hand is as far down the field as it was.
        expect((56 - taller.lo) / (taller.hi - taller.lo + 1)).toBeCloseTo((56 - from.lo) / 32);
        expect(rowOf(scalePitches(from, 50, 56, 320, false), 320)).toBeCloseTo(16);
        expect(rowOf(scalePitches(from, 0.01, 56, 320, false), 320)).toBeCloseTo(8);
        const low = scalePitches({ lo: 0, hi: 24 }, 0.7, 24, 320, false);
        expect(low.lo).toBe(0);
    });

    it('follows a note out of sight just as far as it takes', () => {
        const pitches = { lo: 40, hi: 59 };
        expect(showPitches(pitches, 45, 50)).toBe(pitches);
        expect(showPitches(pitches, 62, 62)).toEqual({ lo: 43, hi: 62 });
        expect(showPitches(pitches, 36, 38)).toEqual({ lo: 36, hi: 55 });
    });

    it('goes from the clip\'s picture to its inside without a jump at either end', () => {
        const [from, to] = [{ lo: 40, hi: 50 }, { lo: 30, hi: 70 }];
        expect(betweenPitches(from, to, 0)).toEqual(from);
        expect(betweenPitches(from, to, 0.5)).toEqual({ lo: 35, hi: 60 });
        expect(betweenPitches(from, to, 1)).toBe(to);
    });

    it('has a row for every pitch in sight, the highest first', () => {
        expect(pitchesShown({ lo: 59.5, hi: 62.2 })).toEqual([63, 62, 61, 60, 59]);
        expect(pitchesShown({ lo: 126, hi: 127 })).toEqual([127, 126]);
    });
});

describe('the stretch of time one sees inside a clip', () => {
    const bars = { field: 1200, ticksPerBar: 3840, ticksPerBeat: 960 };
    const view = (startTick: number, lengthTick: number, pxPerTick = 0.01, atTick?: number) =>
        clipTimeView({ startTick, lengthTick }, { leftTick: 0, pxPerTick }, { ...bars, atTick });

    it('is all of the clip, with a little of what is beside it', () => {
        const { leftTick, pxPerTick } = view(7680, 4 * 3840);
        expect(4 * 3840 * pxPerTick).toBeCloseTo(1200 * 0.86);
        expect(leftTick).toBeLessThan(7680);
        expect(leftTick + 1200 / pxPerTick).toBeGreaterThan(7680 + 4 * 3840);
    });

    it('comes no closer than one bar', () => {
        expect(3840 * view(0, 480).pxPerTick).toBeCloseTo(1200);
    });

    it('stays close enough to take a short note by its ends, where the hand was', () => {
        const { leftTick, pxPerTick } = view(0, 100 * 3840, 0.01, 50 * 3840);
        expect(480 * pxPerTick).toBeCloseTo(24);
        expect(resizeEdge(1, 480 * pxPerTick)).toBe('start');
        expect(leftTick + 600 / pxPerTick).toBeCloseTo(50 * 3840);
    });

    it('leaves a hand that was closer as close as it was, and never shows what is before the song', () => {
        expect(view(0, 4 * 3840, 2).pxPerTick).toBe(2);
        expect(view(0, 4 * 3840).leftTick).toBe(0);
    });
});
