/**
 * A project's version history, kept beside its stamped log so that nobody
 * ever has to think about saving.
 *
 * A version is a place in the project's log (how many bytes of it there were)
 * together with a snapshot of the patch, its layout and its song at that place, as an
 * engine says them (`patch` and `layout`, the `is` and `at` lines with their
 * word taken off). The log alone could rebuild any of them, but a snapshot
 * makes going back one `load`, and it is what would let the log be shortened
 * one day. Snapshots are small: a patch is a few hundred bytes to a few KB.
 *
 * When versions are taken (`VersionKeeper`):
 * - on open, when the project is not as its newest version holds it;
 * - after a pause in editing (`PAUSE_MS`), and at most every `EVERY_MS`
 *   while the editing goes on;
 * - before a destructive step (a node deleted, a node's kind changed, going
 *   back), with the snapshot the engine took just before it;
 * - going back to a version is itself a version, so nothing is ever lost.
 * Two versions in a row that hold the same patch and layout are one.
 *
 * What is kept (`compact`): every version of the last hour; the newest of
 * each hour for the last day; the newest of each day before that; every
 * named version; the newest version. At most `MAX_KEPT` versions besides the
 * named ones.
 *
 * Nothing here knows where the versions are kept or which engine gives the
 * snapshots: the page keeps them in its own files (`web/webStorage.ts`), and
 * the desktop app could keep them beside the patch file the same way, asking
 * its engine for `patch` and `layout` over the socket.
 */

/** Why a version was taken. */
export type VersionWhy = 'open' | 'edit' | 'before' | 'back';

/** The patch and its layout, as text an engine loads, and the song beside them. */
export interface Snapshot {
    patch: string;
    layout: string;
    /** The song, as a song file holds it; none for a project that has none, or a version from before songs were kept. */
    song?: string;
    /** The project's own kinds (its groups), as its engine says them; none for a project without, or a version from before there were any. */
    own?: string;
}

export interface Version extends Snapshot {
    id: string;
    /** When, in milliseconds since 1970. */
    time: number;
    why: VersionWhy;
    /** What changed since the version before, in the history's words ("Set value"). */
    summary: string;
    /** How many other changes there were besides the one the summary names. */
    more: number;
    /** A name the person gave it; a named version is always kept. */
    name?: string;
    /** For a step back: the time of the version it went back to. */
    to?: number;
    /** How many bytes of the project's log there were. */
    at: number;
}

/** How long editing must pause before a version is taken. */
export const PAUSE_MS = 20_000;
/** While editing goes on, a version at least this often. */
export const EVERY_MS = 3 * 60_000;
/** How many versions are kept besides the named ones. */
export const MAX_KEPT = 300;
/** The longest name kept. */
const NAME_MAX = 60;

const HOUR = 60 * 60_000;
const DAY = 24 * HOUR;

/** The versions kept of a list, newest last. Named versions and the newest are always kept. */
export function compact(versions: readonly Version[], now: number): Version[] {
    const sorted = [...versions].sort((a, b) => a.time - b.time);
    const newest = sorted[sorted.length - 1];
    const keep = new Set<Version>();
    // The newest of each bucket: walking from the newest down, the first seen in a bucket wins.
    const seen = new Set<string>();
    for (let i = sorted.length - 1; i >= 0; i--) {
        const version = sorted[i]!;
        const age = now - version.time;
        if (version.name || version === newest || age < HOUR) {
            keep.add(version);
            continue;
        }
        const bucket = age < DAY ? `h${Math.floor(version.time / HOUR)}` : `d${dayOf(version.time)}`;
        if (seen.has(bucket)) continue;
        seen.add(bucket);
        keep.add(version);
    }
    let kept = sorted.filter((v) => keep.has(v));
    const unnamed = kept.filter((v) => !v.name);
    if (unnamed.length > MAX_KEPT) {
        const drop = new Set(unnamed.slice(0, unnamed.length - MAX_KEPT));
        kept = kept.filter((v) => !drop.has(v));
    }
    return kept;
}

/** A day number in the place's own time, so a day ends at midnight where the person is. */
function dayOf(time: number): string {
    const date = new Date(time);
    return `${date.getFullYear()}-${date.getMonth()}-${date.getDate()}`;
}

/** A name as it is kept: one line, no control characters, not too long; empty is no name. */
export function cleanVersionName(name: string): string {
    // eslint-disable-next-line no-control-regex
    return name.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX).trim();
}

/** The text a list of versions is kept as. */
export function versionsText(versions: readonly Version[]): string {
    return JSON.stringify({ v: 1, versions });
}

/** Read kept versions; what cannot be read is left out, never thrown. */
export function readVersions(text: string): Version[] {
    let data: unknown;
    try {
        data = JSON.parse(text);
    } catch {
        return [];
    }
    const list = (data as { versions?: unknown } | null)?.versions;
    if (!Array.isArray(list)) return [];
    const whys = new Set<VersionWhy>(['open', 'edit', 'before', 'back']);
    const out: Version[] = [];
    for (const item of list as Array<Partial<Version>>) {
        if (!item || typeof item !== 'object') continue;
        const { id, time, why, summary, patch, layout, at, song, own } = item;
        if (typeof id !== 'string' || typeof time !== 'number' || !Number.isFinite(time)) continue;
        if (typeof patch !== 'string' || typeof layout !== 'string') continue;
        const version: Version = {
            id,
            time,
            why: why && whys.has(why) ? why : 'edit',
            summary: typeof summary === 'string' ? summary.slice(0, 80) : '',
            more: typeof item.more === 'number' && item.more > 0 ? Math.floor(item.more) : 0,
            patch,
            layout,
            at: typeof at === 'number' && at >= 0 ? at : 0,
        };
        if (typeof song === 'string' && song) version.song = song;
        if (typeof own === 'string' && own) version.own = own;
        const name = typeof item.name === 'string' ? cleanVersionName(item.name) : '';
        if (name) version.name = name;
        if (typeof item.to === 'number' && Number.isFinite(item.to)) version.to = item.to;
        out.push(version);
    }
    return out.sort((a, b) => a.time - b.time);
}

/** What a keeper needs of the world around it. */
export interface KeeperHost {
    /** The patch and layout now, and how many bytes of the log they come after. */
    snapshot(): Promise<Snapshot & { at: number }>;
    /** Put the patch and layout back as a snapshot holds them, as an edit. Rejects with why it could not. */
    restore(snapshot: Snapshot): Promise<void>;
    /** Keep the list; rejects when it cannot. */
    persist(text: string): Promise<void>;
    /** The list changed. */
    changed(versions: readonly Version[]): void;
    now(): number;
    /** A timer, as `setTimeout`; returns a way to stop it. */
    later(ms: number, run: () => void): () => void;
}

const same = (a: Snapshot | undefined, b: Snapshot) => !!a && a.patch === b.patch && a.layout === b.layout && (a.song ?? '') === (b.song ?? '') && (a.own ?? '') === (b.own ?? '');

/**
 * Takes a project's versions as it is edited, keeps them bounded, and goes
 * back to one. One keeper a project; every call is safe to make at any time.
 */
export class VersionKeeper {
    private versions: Version[];
    private readonly host: KeeperHost;
    /** What was done since the last version, in the history's words, newest last. */
    private phrases: string[] = [];
    private dirty = false;
    private lastTaken = 0;
    private stopPause: (() => void) | null = null;
    /** Versions are taken and kept one at a time, in order. */
    private queue: Promise<unknown> = Promise.resolve();
    private counter = 0;

    constructor(versions: readonly Version[], host: KeeperHost) {
        this.versions = [...versions].sort((a, b) => a.time - b.time);
        this.host = host;
    }

    /** Every version kept, newest last. */
    list(): readonly Version[] {
        return this.versions;
    }

    /** The project was opened: a version, unless it is as its newest version holds it. A first one is called `first`. */
    opened(first = 'New'): Promise<void> {
        this.lastTaken = this.host.now();
        return this.run(async () => {
            const now = await this.host.snapshot();
            if (same(this.versions[this.versions.length - 1], now)) return;
            await this.add({ ...now, why: 'open', summary: this.versions.length ? 'Opened' : first });
        });
    }

    /** An edit was taken; `phrase` names it in the history's words, when it is known. */
    edited(phrase?: string): void {
        this.dirty = true;
        if (phrase) this.note(phrase);
        this.stopPause?.();
        this.stopPause = this.host.later(PAUSE_MS, () => {
            this.stopPause = null;
            void this.take('edit');
        });
        if (this.host.now() - this.lastTaken >= EVERY_MS) void this.take('edit');
    }

    /** Name an edit that was already counted (the history's words come after the engine's answer). */
    note(phrase: string): void {
        if (this.phrases[this.phrases.length - 1] !== phrase) this.phrases.push(phrase);
        if (this.phrases.length > 50) this.phrases.splice(0, this.phrases.length - 50);
    }

    /** The engine is about to take a destructive step: the project as it was just before. */
    before(snapshot: Snapshot & { at: number }): Promise<void> {
        return this.run(() => this.addIfChanged({ ...snapshot, why: 'before' }));
    }

    /** Take a version now, if anything changed since the last. */
    take(why: 'edit' = 'edit'): Promise<void> {
        if (!this.dirty) return this.queue.then(() => undefined);
        return this.run(async () => this.addIfChanged({ ...(await this.host.snapshot()), why }));
    }

    /** Give a version a name, or take its name away with an empty one. */
    name(id: string, name: string): Promise<void> {
        return this.run(async () => {
            const clean = cleanVersionName(name);
            this.versions = this.versions.map((v) => {
                if (v.id !== id) return v;
                const named: Version = { ...v };
                if (clean) named.name = clean;
                else delete named.name;
                return named;
            });
            await this.keep();
        });
    }

    /** Go back to a version: what is there now is kept first, and the step back is a version of its own. */
    back(id: string): Promise<void> {
        return this.run(async () => {
            const target = this.versions.find((v) => v.id === id);
            if (!target) throw new Error('that version is not kept');
            await this.addIfChanged({ ...(await this.host.snapshot()), why: 'edit' });
            await this.host.restore(target);
            const now = await this.host.snapshot();
            this.phrases = [];
            await this.add({ ...now, why: 'back', summary: 'Back', to: target.time }, true);
        });
    }

    /** Stop the timers; nothing more is taken. */
    stop(): void {
        this.stopPause?.();
        this.stopPause = null;
    }

    private run<T>(step: () => Promise<T>): Promise<T> {
        const next = this.queue.then(step);
        this.queue = next.catch(() => undefined);
        return next;
    }

    private async addIfChanged(taken: Snapshot & { at: number; why: VersionWhy }): Promise<void> {
        if (same(this.versions[this.versions.length - 1], taken)) {
            this.dirty = false;
            this.phrases = [];
            return;
        }
        await this.add({ ...taken, summary: this.phrases[this.phrases.length - 1] ?? 'Edited' });
    }

    private async add(taken: Snapshot & { at: number; why: VersionWhy; summary: string; to?: number }, always = false): Promise<void> {
        const time = Math.max(this.host.now(), (this.versions[this.versions.length - 1]?.time ?? 0) + 1);
        const version: Version = {
            id: `v${time.toString(36)}${(this.counter++).toString(36)}`,
            time,
            why: taken.why,
            summary: taken.summary,
            more: always ? 0 : Math.max(0, this.phrases.length - 1),
            patch: taken.patch,
            layout: taken.layout,
            at: taken.at,
        };
        if (taken.song) version.song = taken.song;
        if (taken.own) version.own = taken.own;
        if (taken.to !== undefined) version.to = taken.to;
        this.versions = compact([...this.versions, version], time);
        this.phrases = [];
        this.dirty = false;
        this.lastTaken = time;
        await this.keep();
    }

    private async keep(): Promise<void> {
        this.host.changed(this.versions);
        await this.host.persist(versionsText(this.versions));
    }
}
