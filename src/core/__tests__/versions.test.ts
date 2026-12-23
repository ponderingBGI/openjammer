/**
 * A project's version history: which versions are kept as they age, how a
 * kept list is read back, and when a keeper takes one, with a stand-in clock,
 * timers and engine.
 */

import { describe, expect, it } from 'vitest';
import { EVERY_MS, MAX_KEPT, PAUSE_MS, VersionKeeper, compact, readVersions, versionsText, type KeeperHost, type Snapshot, type Version } from '../versions';

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

function version(time: number, extra: Partial<Version> = {}): Version {
    return { id: `v${time}`, time, why: 'edit', summary: 'Edited', more: 0, patch: `p${time}`, layout: '', at: 0, ...extra };
}

describe('compact', () => {
    // Noon, so a day's hours do not straddle midnight wherever the test runs.
    const now = new Date(2026, 11, 10, 12, 0, 0).getTime();

    it('keeps every version of the last hour', () => {
        const recent = Array.from({ length: 30 }, (_, i) => version(now - i * MIN));
        expect(compact(recent, now)).toHaveLength(30);
    });

    it('keeps the newest of each hour for a day, and of each day before', () => {
        const list: Version[] = [];
        // Every ten minutes for three days.
        for (let t = now - 3 * DAY; t <= now; t += 10 * MIN) list.push(version(t));
        const kept = compact(list, now);
        const lastHour = kept.filter((v) => now - v.time < HOUR);
        const lastDay = kept.filter((v) => now - v.time >= HOUR && now - v.time < DAY);
        const older = kept.filter((v) => now - v.time >= DAY);
        expect(lastHour).toHaveLength(6);
        // One an hour, each the newest of its hour.
        expect(new Set(lastDay.map((v) => Math.floor(v.time / HOUR))).size).toBe(lastDay.length);
        expect(lastDay.length).toBeGreaterThanOrEqual(23);
        for (const v of lastDay) expect(list.some((w) => Math.floor(w.time / HOUR) === Math.floor(v.time / HOUR) && w.time > v.time && now - w.time >= HOUR)).toBe(false);
        // One a day.
        expect(new Set(older.map((v) => new Date(v.time).toDateString())).size).toBe(older.length);
        expect(older.length).toBeLessThanOrEqual(3);
    });

    it('always keeps named versions and the newest one', () => {
        const list = [version(now - 10 * DAY, { name: 'First take' }), version(now - 10 * DAY + MIN), version(now - 5 * DAY)];
        const kept = compact(list, now);
        expect(kept.map((v) => v.name ?? v.id)).toContain('First take');
        expect(kept[kept.length - 1]!.time).toBe(now - 5 * DAY);
    });

    it('keeps at most MAX_KEPT unnamed versions, the newest', () => {
        const list = Array.from({ length: MAX_KEPT + 20 }, (_, i) => version(now - i * 1000));
        const kept = compact(list, now);
        expect(kept).toHaveLength(MAX_KEPT);
        expect(kept[kept.length - 1]!.time).toBe(now);
    });
});

describe('readVersions', () => {
    it('reads what was kept, and leaves out what it cannot read', () => {
        const kept = [version(1, { name: ' Chorus\u0007 idea ', own: 'group.1\n' }), version(2, { to: 1, why: 'back' })];
        const text = versionsText(kept).replace('"versions":[', '"versions":[{"id":3},null,"x",');
        const read = readVersions(text);
        expect(read.map((v) => v.id)).toEqual(['v1', 'v2']);
        expect(read[0]!.name).toBe('Chorus idea');
        expect(read[1]!.to).toBe(1);
        expect(read.map((v) => v.own)).toEqual(['group.1\n', undefined]);
        expect(readVersions('')).toEqual([]);
        expect(readVersions('{"versions":5}')).toEqual([]);
    });
});

/** A host with a clock and timers that only move when told, and an engine that is a snapshot. */
function host(start: Snapshot = { patch: 'a', layout: '' }) {
    let now = 1_000_000;
    let state = { ...start };
    let at = 0;
    const timers: Array<{ due: number; run: () => void; live: boolean }> = [];
    const persisted: string[] = [];
    let failPersist = false;
    const h: KeeperHost = {
        snapshot: async () => ({ ...state, at }),
        restore: async (snapshot) => {
            state = { patch: snapshot.patch, layout: snapshot.layout };
        },
        persist: async (text) => {
            if (failPersist) throw new Error('full');
            persisted.push(text);
        },
        changed: () => {},
        now: () => now,
        later: (ms, run) => {
            const timer = { due: now + ms, run, live: true };
            timers.push(timer);
            return () => (timer.live = false);
        },
    };
    return {
        h,
        persisted,
        edit(patch: string) {
            state = { ...state, patch };
            at += 10;
        },
        state: () => state,
        async pass(ms: number) {
            now += ms;
            for (const timer of timers) {
                if (timer.live && timer.due <= now) {
                    timer.live = false;
                    timer.run();
                }
            }
            await new Promise((resolve) => setTimeout(resolve, 0));
        },
        failPersist(fail: boolean) {
            failPersist = fail;
        },
    };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('VersionKeeper', () => {
    it('takes a first version on open, and none again while nothing changed', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        await keeper.opened();
        expect(keeper.list().map((v) => [v.why, v.summary])).toEqual([['open', 'New']]);
        const again = new VersionKeeper(keeper.list(), world.h);
        await again.opened();
        expect(again.list()).toHaveLength(1);
        world.edit('b');
        await again.opened();
        expect(again.list().map((v) => v.summary)).toEqual(['New', 'Opened']);
    });

    it('takes a version when only the inside of a group changed, and keeps the group in it', async () => {
        const start = { patch: 'node g group.1\n', layout: '', own: 'group.1\ngroup.1 node a audio.saw\n' };
        const keeper = new VersionKeeper([], host(start).h);
        await keeper.opened();
        const changed = { ...start, own: 'group.1\ngroup.1 node a audio.saw freq=110\n' };
        const again = new VersionKeeper(keeper.list(), host(changed).h);
        await again.opened();
        expect(again.list().map((v) => v.own)).toEqual([start.own, changed.own]);
    });

    it('takes a version after a pause in editing, named by what was done', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        await keeper.opened();
        world.edit('b');
        keeper.edited('Set value');
        await world.pass(PAUSE_MS / 2);
        world.edit('c');
        keeper.edited('Moved');
        keeper.note('Moved');
        await world.pass(PAUSE_MS / 2 + 1);
        expect(keeper.list()).toHaveLength(1);
        await world.pass(PAUSE_MS / 2);
        await settle();
        const last = keeper.list()[keeper.list().length - 1]!;
        expect([last.summary, last.more, last.patch, last.at]).toEqual(['Moved', 1, 'c', 20]);
        expect(readVersions(world.persisted[world.persisted.length - 1]!)).toHaveLength(2);
    });

    it('takes one at least every few minutes while editing goes on', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        await keeper.opened();
        for (let i = 0; i < 20; i++) {
            world.edit(`p${i}`);
            keeper.edited('Set value');
            await world.pass(PAUSE_MS / 2);
        }
        await settle();
        // 200 s of editing with no pause: one version (at 180 s) besides the first.
        expect(EVERY_MS).toBeLessThan(20 * (PAUSE_MS / 2));
        expect(keeper.list()).toHaveLength(2);
    });

    it('keeps the project from before a destructive edit, once', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        await keeper.opened();
        world.edit('b');
        keeper.edited('Set value');
        await keeper.before({ patch: 'b', layout: '', at: 10 });
        await keeper.before({ patch: 'b', layout: '', at: 10 });
        expect(keeper.list().map((v) => [v.why, v.summary, v.patch])).toEqual([
            ['open', 'New', 'a'],
            ['before', 'Set value', 'b'],
        ]);
    });

    it('goes back as a new version, keeping what was there, so going back is undone the same way', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        await keeper.opened();
        const first = keeper.list()[0]!;
        world.edit('b');
        keeper.edited('Deleted');
        await keeper.back(first.id);
        expect(world.state().patch).toBe('a');
        expect(keeper.list().map((v) => [v.why, v.patch, v.to])).toEqual([
            ['open', 'a', undefined],
            ['edit', 'b', undefined],
            ['back', 'a', first.time],
        ]);
        // And back again to what was there before going back.
        await keeper.back(keeper.list()[1]!.id);
        expect(world.state().patch).toBe('b');
        expect(keeper.list()).toHaveLength(4);
    });

    it('names a version and takes the name away', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        await keeper.opened();
        const id = keeper.list()[0]!.id;
        await keeper.name(id, '  Verse  ');
        expect(keeper.list()[0]!.name).toBe('Verse');
        await keeper.name(id, '');
        expect(keeper.list()[0]!.name).toBeUndefined();
    });

    it('says when the list cannot be kept, and keeps taking versions after', async () => {
        const world = host();
        const keeper = new VersionKeeper([], world.h);
        world.failPersist(true);
        await expect(keeper.opened()).rejects.toThrow('full');
        world.failPersist(false);
        world.edit('b');
        keeper.edited('Set value');
        await keeper.take();
        expect(keeper.list()).toHaveLength(2);
        expect(readVersions(world.persisted[0]!)).toHaveLength(2);
    });
});
