/** Nothing that was played is lost: dropped, wiped or put aside, it is written down, and can be had back, also after a new start. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useArrangementStore } from '../../store/arrangementStore';
import { useInk, shownPhrase } from '../ink';
import { followPlayed, tooMany, usePlayed, type Played } from '../played';
import { Take } from '../soundInk';

/** As much of the browser's database as is asked of it. */
function database() {
    /** Whether there is room on the disk. */
    const disk = { full: false };
    const stores = new Map<string, Map<string, { key: unknown[]; value: unknown }>>();
    const done = <T>(result: T) => {
        const request = { result } as IDBRequest<T>;
        queueMicrotask(() => request.onsuccess?.({} as Event));
        return request;
    };
    const base = {
        createObjectStore: (name: string) => void stores.set(name, new Map()),
        close: () => {},
        transaction: () => {
            const writes = { error: null as Error | null } as { error: Error | null; oncomplete?: () => void; onabort?: () => void };
            const kept = new Map([...stores].map(([name, store]) => [name, new Map(store)]));
            queueMicrotask(() => {
                if (!disk.full) return writes.oncomplete?.();
                for (const [name, store] of kept) stores.set(name, store);
                writes.error = new Error('no room');
                return writes.onabort?.();
            });
            return Object.assign(writes, { objectStore: (name: string) => {
                const store = stores.get(name)!;
                return {
                    put: (value: unknown, key: unknown[]) => void store.set(JSON.stringify(key), { key, value: structuredClone(value) }),
                    get: (key: unknown[]) => done(store.get(JSON.stringify(key))?.value),
                    getAll: ({ project }: { project: string }) => done([...store.values()].filter(({ key }) => key[0] === project).map(({ value }) => value)),
                    delete: (key: unknown[]) => void store.delete(JSON.stringify(key)),
                };
            } });
        },
    };
    return {
        disk,
        open: () => {
            const request = { result: base } as unknown as IDBOpenDBRequest;
            queueMicrotask(() => { if (!stores.size) request.onupgradeneeded?.({} as IDBVersionChangeEvent); request.onsuccess?.({} as Event); });
            return request;
        },
    };
}

let now = 50_000;
const pass = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms); };
const ink = () => useInk.getState();
const takes = () => usePlayed.getState().takes;
const place = { tick: 0, rolling: false, ticksPerMs: 1.92 };
const strike = async (key: number, on = 'synth') => { ink().press('keys', key, 90, now, place, on); await pass(100); ink().release('keys', key, now); };
const sung = (seconds: number): Take => { const take = new Take(100, 1, 0, 0); take.add(Float32Array.from({ length: seconds * 100 }, (_, i) => Math.fround(i / 1000))); return take; };
let leave = () => {};
let disk: { full: boolean };

beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(performance, 'now').mockImplementation(() => now);
    const base = database();
    ({ disk } = base);
    vi.stubGlobal('indexedDB', base);
    vi.stubGlobal('IDBKeyRange', { bound: ([project]: string[]) => ({ project }) });
    now += 100_000;
    ink().clear();
    useArrangementStore.setState({ playheadTick: 0 });
    leave = followPlayed('song');
    await pass(0);
});
afterEach(() => { leave(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('what was played', () => {
    it('is written once it is over, and not before', async () => {
        await strike(60);
        await strike(64);
        await pass(2000);
        expect(takes()).toEqual([]);
        await pass(3000);
        expect(takes()).toMatchObject([{ node: 'keys', on: 'synth', notes: [{ pitch: 60 }, { pitch: 64 }] }]);
    });

    it('is written while somebody plays on and on', async () => {
        await strike(60);
        for (let i = 0; i < 14; i++) { await strike(40, 'bass'); await pass(900); }
        expect(takes()).toMatchObject([{ on: 'synth', notes: [{ pitch: 60 }] }]);
    });

    it('is not said to be kept where it could not be written, and is tried again', async () => {
        disk.full = true;
        ink().sound('mic', Object.assign(sung(2), { over: true }), now, { ...place, looped: false });
        await pass(5000);
        expect(takes()).toEqual([]);
        disk.full = false;
        await pass(31_000);
        expect(takes()).toHaveLength(1);
        expect(await usePlayed.getState().bring(takes()[0]!)).toBe(true);
    });

    it('is had back after it was dropped, from the playhead on, and is written once', async () => {
        await strike(60);
        ink().wipeAll(ink().phrases.map(({ id }) => id), true);
        await pass(5000);
        expect(shownPhrase(ink(), 'synth')).toBeNull();
        useArrangementStore.setState({ playheadTick: 3840 });
        expect(await usePlayed.getState().bring(takes()[0]!)).toBe(true);
        expect(shownPhrase(ink(), 'synth')).toMatchObject({ startTick: 3840, along: false, notes: [{ pitch: 60 }] });
        // Twice is the same one.
        await usePlayed.getState().bring(takes()[0]!);
        expect(ink().phrases.filter(({ wiped }) => !wiped)).toHaveLength(1);
        await pass(5000);
        expect(takes()).toHaveLength(1);
    });

    it('is there after a new start, with its sound, each project with its own', async () => {
        await strike(60);
        await strike(60, 'bass');
        const take = sung(3);
        ink().sound('mic', take, now, place);
        take.over = true;
        await pass(6000);
        expect(ink().aside).toHaveLength(1);
        leave();
        ink().clear();
        expect(takes()).toEqual([]);
        leave = followPlayed('another');
        await pass(0);
        expect(takes()).toEqual([]);
        leave();
        leave = followPlayed('song');
        await pass(0);
        expect(takes().map(({ on }) => on).sort()).toEqual(['bass', 'mic', 'synth']);
        await usePlayed.getState().bring(takes().find(({ sound }) => sound)!);
        const { take: again } = shownPhrase(ink(), 'mic')!;
        expect(again).toMatchObject({ rate: 100, over: true });
        expect([...again!.sound()[0]!]).toEqual([...take.sound()[0]!]);
    });

    it('ends a note that is still held as it is written, and has its whole length once it is let go', async () => {
        ink().press('keys', 60, 90, now, place, 'synth');
        await pass(500);
        ink().setKept(ink().phrases[0]!.id, true);
        await pass(1500);
        expect(takes()[0]!.notes).toEqual([expect.not.objectContaining({ down: expect.anything() as unknown })]);
        const { durTick } = takes()[0]!.notes[0]!;
        expect(durTick).toBeGreaterThan(900);
        await pass(500);
        ink().release('keys', 60, now);
        await pass(1500);
        expect(takes()[0]!.notes[0]!.durTick).toBeGreaterThan(durTick);
    });

    it('is two where two keyboards play one instrument at once, also after a new start', async () => {
        for (const keys of ['left', 'right']) ink().press(keys, 60, 90, now, place, 'synth');
        await pass(100);
        for (const keys of ['left', 'right']) ink().release(keys, 60, now);
        await pass(6000);
        leave();
        ink().clear();
        leave = followPlayed('song');
        await pass(0);
        expect(takes().map(({ node }) => node).sort()).toEqual(['left', 'right']);
    });

    it('is written as far as it is when the page goes in the middle of it, and whole should it stay after all', async () => {
        await strike(60);
        const take = sung(2);
        ink().sound('mic', take, now, place);
        window.dispatchEvent(new Event('pagehide'));
        await pass(0);
        expect(takes().map(({ on }) => on).sort()).toEqual(['mic', 'synth']);
        take.add(Float32Array.from({ length: 100 }, () => 0.5));
        take.over = true;
        ink().turned(ink().aside[0]!.id, {});
        await pass(6000);
        leave();
        ink().clear();
        leave = followPlayed('song');
        await pass(0);
        const again = takes().find(({ sound }) => sound)!;
        expect(again.ms).toBe(3000);
        await usePlayed.getState().bring(again);
        expect(shownPhrase(ink(), 'mic')!.take!.sound()[0]).toHaveLength(300);
    });

    it('goes nowhere when its project was left while its sound was read', async () => {
        ink().sound('mic', Object.assign(sung(2), { over: true }), now, place);
        await pass(6000);
        const bringing = usePlayed.getState().bring(takes()[0]!);
        leave();
        ink().clear();
        expect(await bringing).toBe(false);
        expect(ink().phrases).toEqual([]);
        leave = () => {};
    });

    it('has its place in the song also where it was played at a tempo of its own', async () => {
        await strike(60);
        await pass(5000);
        useArrangementStore.setState({ playheadTick: 3840 });
        await usePlayed.getState().bring({ ...takes()[0]!, pace: [{ tick: 0, bpm: 90 }] });
        expect(shownPhrase(ink(), 'synth')).toMatchObject({ startTick: 3840, room: 3840 });
    });

    it('says what of it is in the song, also when that was taken out again', async () => {
        await strike(60);
        await pass(5000);
        expect(takes()[0]!.kept).toBeFalsy();
        const { id } = ink().phrases[0]!;
        ink().setKept(id, true);
        await pass(2000);
        expect(takes()).toMatchObject([{ kept: true }]);
    });
});

it('forgets the oldest sounds there is no room for, and no notes', () => {
    const one = (at: number, more: Partial<Played>): Played => ({ at, node: 'mic', on: 'mic', name: 'Mic', startTick: 0, ticksPerMs: 1.92, ms: 1000, notes: [], ...more });
    const sound = { rate: 48_000, lead: 0, samples: 60, peaks: [] };
    const all = [one(1, { sound }), one(2, {}), one(3, { sound, kept: true }), one(4, { sound }), one(5, { sound })];
    expect(tooMany(all, 120).map(({ at }) => at)).toEqual([1]);
});
