import { describe, expect, it } from 'vitest';
import { barNear, closed, COLUMNS, hitNear, isLoop, lineBeats, phraseBegins, Playhead, pulled, songName, tempoText, timeOf } from '../songGrid';

const grid = { bpm: 120, first: 0.5 };

describe('a bar line that is pulled', () => {
    it('moves the whole grid in the first bars, and never the tempo', () => {
        expect(pulled(grid, 0, 0.62)).toEqual({ bpm: 120, first: 0.62 });
        // Bar 3 lies at 6.5 s.
        expect(pulled(grid, 3, 6.4)).toEqual({ bpm: 120, first: 0.4 });
    });
    it('keeps the first downbeat in the file, a bar further on where it would lie before it', () => {
        expect(pulled(grid, 0, -0.25)).toEqual({ bpm: 120, first: 1.75 });
    });
    it('stretches the bars after them from the first downbeat, which stays', () => {
        // Bar 8 lies at 16.5 s: at 16 s the tempo is 32 beats in 15.5 s.
        const next = pulled(grid, 8, 16);
        expect(next.first).toBe(0.5);
        expect(next.bpm).toBeCloseTo((32 * 60) / 15.5, 2);
        expect(timeOf(next, 32)).toBeCloseTo(16, 3);
    });
    it('is taken where it is near, within the song', () => {
        expect(barNear(grid, 2.55, 0.1, 60)).toBe(1);
        expect(barNear(grid, 1.5, 0.1, 60)).toBeNull();
        expect(barNear(grid, -1.5, 0.1, 60)).toBeNull();
        expect(barNear({ bpm: 0, first: 0 }, 0, 0.1, 60)).toBeNull();
    });
    it('goes to the hit beside it, and stays where there is none', () => {
        const bands = new Uint8Array(3 * COLUMNS);
        for (let column = 90; column < 110; column++) bands.fill(200, 3 * column, 3 * column + 3);
        expect(hitNear(bands, 0.63, 0.08)).toBeCloseTo(0.6, 2);
        expect(hitNear(bands, 0.3, 0.08)).toBe(0.3);
    });
});

describe('a start that waits', () => {
    it('has a ring that is closed as its line comes', () => {
        expect(closed(0, 32)).toBe(0);
        expect(closed(40, 32)).toBe(0.25);
        expect(closed(63.99, 32)).toBeCloseTo(1, 2);
        expect(closed(5, 0)).toBe(0);
        // Counted in, before the first beat.
        expect(closed(-1, 4)).toBe(0.75);
    });
    it('has a ring that is closed as the loop goes round, where that comes first', () => {
        // Bars 5 to 8: the line at beat 32 is the loop's end. Bars 3 to 5: it never comes to one.
        expect(closed(24, 32, { from: 16, to: 32 })).toBe(0.75);
        expect(closed(12, 32, { from: 8, to: 20 })).toBe(0.75);
        expect(closed(19.99, 32, { from: 8, to: 20 })).toBeCloseTo(1, 2);
        // The line lies in the loop, or the transport beside it.
        expect(closed(24, 32, { from: 16, to: 64 })).toBe(0.75);
        expect(closed(4, 32, { from: 8, to: 20 })).toBe(0.125);
    });
    it('waits for the line its input names, in the meter of the transport', () => {
        expect([0, 1, 2, 3].map((start) => lineBeats(start, 3))).toEqual([0, 1, 3, 24]);
    });
    it('begins the set with the phrase the transport stands in', () => {
        expect([0, 31.5, 32, 70].map((beat) => phraseBegins(beat, 4))).toEqual([0, 0, 32, 64]);
    });
});

describe('where the song is between two words of the engine', () => {
    it('goes on at its pace, takes a small error back without a jump, and goes at once where it was moved', () => {
        const head = new Playhead();
        head.put(10);
        head.go(0.1, 1, null);
        head.hear(10.13);
        expect(head.at).toBeCloseTo(10.1);
        for (let i = 0; i < 60; i++) head.go(1 / 60, 0, null);
        expect(head.at).toBeCloseTo(10.13, 2);
        head.hear(40);
        expect(head.at).toBe(40);
    });
    it('goes round a loop', () => {
        const head = new Playhead();
        head.put(3.95);
        expect(head.go(0.1, 1, { from: 2, to: 4 })).toBeCloseTo(2.05);
    });
});

it('tells a loop, a whole number of beats long, from a song', () => {
    expect(isLoop((32 * 60) / 124, 124)).toBe(true);
    expect(isLoop(15.6, 124)).toBe(false);
    expect(isLoop(15.6, 0)).toBe(false);
});

it('reads a tempo and a name as a person writes them', () => {
    expect([123.999, 124.04, 87.46].map(tempoText)).toEqual([{ whole: '124', tenths: '' }, { whole: '124', tenths: '' }, { whole: '87', tenths: '.5' }]);
    // As the shelf says it: the title, not who made it.
    expect(['Night_Drive_-_Low_Tide.flac', '1000-Handz---Cascada.mp3', '4_bars_120-2.wav', '03_-_Low_Tide.mp3', 'Long-Way.mp3'].map(songName)).toEqual(['Low Tide', 'Cascada', '4 bars 120-2', '03 - Low Tide', 'Long Way']);
});
