/** What was played is still there when the project is opened again. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { shownPhrase, useInk, type InkPlace } from '../ink';
import { followLeft } from '../inkLeft';

const place: InkPlace = { tick: 3840, rolling: false, ticksPerMs: 1.92 };
const { press, release, wipe, clear } = useInk.getState();
const shown = (on = 'keys') => shownPhrase(useInk.getState(), on);
let leave: (() => void) | null = null;

/** The page goes, and the project `key` is opened in a new one. */
function open(key: string) {
    leave?.();
    clear();
    leave = followLeft(key);
}
function strike(pitch: number, at = performance.now()) {
    press('keys', pitch, 100, at, place);
    release('keys', pitch, at + 100);
}

beforeEach(() => {
    localStorage.clear();
    clear();
    leave = followLeft('one');
});
afterEach(() => {
    leave?.();
    leave = null;
    vi.useRealTimers();
});

describe('what was left', () => {
    it('is drawn again where it was, in its own project only', () => {
        strike(60);
        open('two');
        expect(shown()).toBeNull();
        open('one');
        expect(shown()).toMatchObject({ on: 'keys', startTick: 3840, notes: [{ tick: 0, durTick: 192, pitch: 60, vel: 100 }] });
    });

    it('is a phrase of its own: what is played next does not go on with it', () => {
        strike(60);
        open('one');
        strike(64);
        expect(shown()!.notes.map((note) => note.pitch)).toEqual([64]);
        expect(useInk.getState().phrases).toHaveLength(2);
    });

    it('ends a note that was held when the page went', () => {
        press('keys', 60, 100, performance.now() - 500, place);
        open('one');
        const [note] = shown()!.notes;
        expect(note!.down).toBeUndefined();
        expect(note!.durTick).toBeGreaterThanOrEqual(960);
    });

    it('does not come back once it was wiped away', () => {
        strike(60);
        open('one');
        wipe(shown()!.id);
        open('one');
        expect(shown()).toBeNull();
        expect(localStorage).toHaveLength(0);
    });

    it('is written once the hands rest, for an app that ends without a word', () => {
        vi.useFakeTimers();
        strike(60);
        expect(localStorage).toHaveLength(0);
        vi.advanceTimersByTime(1000);
        expect(localStorage).toHaveLength(1);
    });

    it('is nothing when it cannot be read', () => {
        for (const text of ['{', '{}', '[null]', '[{"node":"keys","on":"keys","startTick":0,"ticksPerMs":1.92,"notes":[{"tick":null}]}]']) {
            localStorage.setItem('openjammer:ink:three', text);
            open('three');
            expect(useInk.getState().phrases).toHaveLength(0);
        }
    });
});
