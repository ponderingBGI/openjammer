/**
 * The page's projects (plan step A13, step 2): which one this tab opens, the
 * lock that keeps a second tab from writing it too, and the writer that puts
 * each edit's stamped lines in its log.
 *
 * - The project a tab opens is the one it had (kept for the tab, so a reload
 *   comes back to it), else the one last opened in this browser, else a new
 *   one made from the shipped example.
 * - One tab writes a project at a time: it holds a Web Lock named after the
 *   project for as long as it lives. A second tab opens the project read only:
 *   it plays it, and refuses every edit.
 * - Saving is never asked for: every edit is written as it is taken, and the
 *   state is `saved` only once it is on disk. A write that fails keeps its
 *   lines and is tried again with the next edit, so the log never has a gap;
 *   until then the state is `unsaved`, which the page shows.
 * - A tab closed or reloaded while a write is still under way cannot wait
 *   for it: what is not yet on disk is put in the browser's local storage as
 *   the page goes (`spill`), and appended to the log by the next tab that
 *   opens the project. A line written twice merges as once.
 * - When there is no storage (a private window, storage turned off, a full
 *   disk) the page plays the example and shows `unsaved`.
 */

import type { WebExample } from './webAssets';
import type { ProjectStart } from './webBoot';
import { exampleTitle } from './webProjectStore';
import { logText, readLog, wholeLog, type Stamped } from './webLog';
import type { Version } from '../versions';
import { byOpened, isProjectId, type ProjectMeta, type ProjectStorage } from './webStorage';

/** What the page says of its project's saving. */
export type SaveState = 'saved' | 'saving' | 'unsaved' | 'readonly';

/** Where the tab's project is remembered, for the tab and for the browser. */
export const REMEMBERED = 'openjammer:core-web-project';

/** What a tab opens. */
export interface ProjectChoice {
    storage: ProjectStorage | null;
    /** The project, or null when there is no storage. */
    meta: ProjectMeta | null;
    start: ProjectStart;
    readOnly: boolean;
    /** The other projects, the last opened first. */
    recent: ProjectMeta[];
    /** The project's kept versions, as text (`../versions.ts`). */
    versions: string;
    /** How many bytes its log holds. */
    logBytes: number;
    /** What its first version is called, when not `New` (`Imported`). */
    firstSummary?: string;
    /** Why nothing can be saved, when it cannot. */
    unsaved?: string;
}

export interface ChooseOptions {
    storage: () => Promise<ProjectStorage>;
    /** The example a first project starts with, and its name. */
    example: { name: string; patch: string };
    remembered: () => string | null;
    remember: (id: string) => void;
    lock: (id: string) => Promise<boolean>;
    /** What a tab that went left unwritten for a project, and forgetting it once written. */
    spilled?: (id: string) => string | null;
    unspill?: (id: string) => void;
}

const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Choose and open this tab's project. Never throws: without storage, the example plays unsaved. */
export async function chooseProject(options: ChooseOptions): Promise<ProjectChoice> {
    let storage: ProjectStorage;
    try {
        storage = await options.storage();
    } catch (error) {
        return unsavedExample(options, error);
    }
    try {
        const all = await storage.list();
        const wanted = options.remembered();
        let meta = all.find((p) => p.id === wanted) ?? all[0] ?? null;
        let fresh = false;
        if (!meta) {
            meta = await storage.create(options.example.name);
            fresh = true;
        }
        const recent = all.filter((p) => p.id !== meta!.id);
        options.remember(meta.id);
        const mine = await options.lock(meta.id);
        if (mine) meta = await storage.touch(meta);
        if (fresh) return { storage, meta, start: { patch: options.example.patch }, readOnly: !mine, recent, versions: '', logBytes: 0 };
        let log = await storage.read(meta.id);
        const whole = wholeLog(log);
        if (mine && whole !== log) {
            // What a write cut short left goes, so the next line does not run on from it.
            log = whole;
            await storage.rewrite(meta.id, log);
        }
        const spill = mine ? options.spilled?.(meta.id) : null;
        if (spill) {
            await storage.append(meta.id, spill);
            options.unspill?.(meta.id);
            log += spill;
        }
        const versions = await storage.readVersions(meta.id);
        const choice: ProjectChoice = { storage, meta, start: { log: readLog(log) }, readOnly: !mine, recent: recent.sort(byOpened), versions, logBytes: byteLength(log) };
        // A project made from an old one starts from the patch it was made of, until its log holds it.
        if (!log) {
            const made = readStart(await storage.readNote(meta.id, 'start.json'));
            if (made) {
                choice.start = { patch: made.patch, layout: made.layout, lenient: true, ...(made.song ? { song: made.song } : {}), ...(made.groups ? { groups: made.groups } : {}) };
                choice.firstSummary = made.summary;
            }
        }
        return choice;
    } catch (error) {
        // Storage that lists but cannot be read or written: the example, unsaved.
        return unsavedExample(options, error);
    }
}

/** What a project made from an old one starts from (`start.json`). */
interface StartNote {
    patch: string;
    layout: string;
    summary: string;
    /** The song beside the patch, as a song file holds it. */
    song?: string;
    /** The requests that make the old containers groups again (`CoreImport.groups`). */
    groups?: string[];
    /** Made of this browser's old song (`webImportOld.ts`): kept with the project, so it holds where local storage cannot. */
    oldSong?: true;
}

export function startText(note: StartNote): string {
    return JSON.stringify({ v: 1, ...note });
}

/** An example's name as a project's: `loop-station` is `Loop station`, then `Loop station 2`, ... while one is taken. */
export function exampleProjectName(example: string, all: readonly ProjectMeta[]): string {
    const base = exampleTitle(example) || 'Song';
    const taken = new Set(all.map((p) => p.name));
    if (!taken.has(base)) return base;
    let n = 2;
    while (taken.has(`${base} ${n}`)) n++;
    return `${base} ${n}`;
}

/**
 * A new project that starts from an example: the bytes it names in the
 * project's folder (under their hashes, which the caller checked), its patch,
 * layout and song as the start (`start.json`). It is called `name`, else after
 * the example. The caller opens it.
 */
export async function projectFromExample(storage: ProjectStorage, example: WebExample, name?: string): Promise<ProjectMeta> {
    const meta = await storage.create(name ?? exampleProjectName(example.name, await storage.list()));
    for (const blob of example.blobs) await storage.writeBlob(meta.id, blob.hash, blob.bytes);
    await storage.writeNote(meta.id, 'start.json', startText({ patch: example.patch, layout: example.layout, song: example.song, summary: 'New' }));
    return meta;
}

/** Read `start.json`; null when there is none or it cannot be read. */
export function readStart(text: string): StartNote | null {
    if (!text) return null;
    try {
        const note = JSON.parse(text) as Partial<StartNote>;
        if (typeof note.patch !== 'string' || typeof note.layout !== 'string') return null;
        const start: StartNote = { patch: note.patch, layout: note.layout, summary: typeof note.summary === 'string' ? note.summary.slice(0, 40) : 'Imported' };
        if (typeof note.song === 'string' && note.song) start.song = note.song;
        const groups = Array.isArray(note.groups) ? note.groups.filter((line) => typeof line === 'string' && /^(group|inside|layout|set|wire) [^\n\r]+$/.test(line)) : [];
        if (groups.length) start.groups = groups;
        if (note.oldSong === true) start.oldSong = true;
        return start;
    } catch {
        return null;
    }
}

function unsavedExample(options: ChooseOptions, error: unknown): ProjectChoice {
    return { storage: null, meta: null, start: { patch: options.example.patch }, readOnly: false, recent: [], versions: '', logBytes: 0, unsaved: reason(error) };
}

/** How many bytes a text is in UTF-8. */
export function byteLength(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length) {
            bytes += 4;
            i++;
        } else bytes += 3;
    }
    return bytes;
}

const lockOf = (id: string) => `openjammer-core-project-${id}`;

/**
 * Hold this tab's lock on a project for as long as the tab lives. Resolves
 * true when it is this tab's, false when another tab holds it. Without Web
 * Locks every tab may write (and the page says nothing of it).
 */
export function lockProject(id: string): Promise<boolean> {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    if (!locks) return Promise.resolve(true);
    return new Promise((resolve) => {
        locks
            .request(lockOf(id), { ifAvailable: true }, (lock) => {
                if (!lock) {
                    resolve(false);
                    return undefined;
                }
                resolve(true);
                // Held until the tab goes.
                return new Promise<void>(() => {});
            })
            .catch(() => resolve(true));
    });
}

/** Whether a tab has the project open, this one or another. */
export async function projectInUse(id: string): Promise<boolean> {
    const locks = (globalThis.navigator as Navigator | undefined)?.locks;
    return locks ? locks.request(lockOf(id), { ifAvailable: true }, (lock) => lock === null) : false;
}

/** How long a project that was thrown away can be brought back. */
export const KEPT_THROWN_MS = 30 * 24 * 60 * 60 * 1000;

/** Erase the projects that were thrown away so long ago. */
export async function forgetThrown(storage: ProjectStorage, now = Date.now()): Promise<void> {
    for (const { id, thrown } of await storage.thrown()) if (now - thrown! > KEPT_THROWN_MS && !(await projectInUse(id))) await storage.erase(id);
}

/**
 * Whether a new project was only looked at: it is as it was made, under the
 * name it was given, and holds no sound that came in since.
 */
export async function isUntouched(storage: ProjectStorage, meta: ProjectMeta, versions: readonly Version[]): Promise<boolean> {
    const [first] = versions;
    if (meta.named || versions.length !== 1 || first!.name || first!.summary !== 'New') return false;
    const own = `${first!.patch}\n${first!.song ?? ''}`;
    return [...(await storage.listBlobs(meta.id)).keys()].every((hash) => own.includes(hash));
}

/** The tab's project, then the browser's last; and remembering one for both. */
export function rememberedProject(): string | null {
    for (const store of [() => sessionStorage, () => localStorage]) {
        try {
            const id = store().getItem(REMEMBERED);
            if (id && isProjectId(id)) return id;
        } catch {
            // No storage for this page: nothing remembered.
        }
    }
    return null;
}

const SPILL = 'openjammer:core-web-unwritten:';

/** What a tab that went left unwritten, kept in local storage (whole lines). */
export function spilledProject(id: string): string | null {
    try {
        return localStorage.getItem(SPILL + id);
    } catch {
        return null;
    }
}

export function unspillProject(id: string): void {
    try {
        localStorage.removeItem(SPILL + id);
    } catch {
        // Written again next time: a line written twice merges as once.
    }
}

/**
 * Keep what is not on disk yet, as the page goes. Synchronous: nothing waits
 * for a page that is going. Whether it is kept; the same text kept twice in a
 * row is kept once.
 */
export function spillProject(id: string, text: string): boolean {
    if (!text) return true;
    try {
        const was = localStorage.getItem(SPILL + id) ?? '';
        if (!was.endsWith(text)) localStorage.setItem(SPILL + id, was + text);
        return true;
    } catch {
        // No room: the edits since the last write are lost with the tab.
        return false;
    }
}

export function rememberProject(id: string): void {
    for (const store of [() => sessionStorage, () => localStorage]) {
        try {
            store().setItem(REMEMBERED, id);
        } catch {
            // Not remembered: the page opens the last project again.
        }
    }
}

/** What a project writes: its log, its sounds, its versions. */
type SavePart = 'log' | 'blobs' | 'versions';

/**
 * The project's one save state, from the state of each part it writes. A
 * part whose write failed keeps the project `unsaved` until a write of that
 * same part is done: the log written after a sound that was not does not
 * make the sound saved.
 */
export class ProjectSaving {
    private readonly parts = new Map<SavePart, { state: 'saving' | 'saved' | 'unsaved'; why?: string }>();
    private readonly said: (state: SaveState, why?: string) => void;

    constructor(said: (state: SaveState, why?: string) => void) {
        this.said = said;
    }

    set(part: SavePart, state: 'saving' | 'saved' | 'unsaved', why?: string): void {
        this.parts.set(part, { state, why });
        const parts = [...this.parts.values()];
        const failed = parts.find((p) => p.state === 'unsaved');
        if (failed) this.said('unsaved', failed.why);
        else this.said(parts.some((p) => p.state === 'saving') ? 'saving' : 'saved');
    }
}

/** Puts each edit's stamped lines in the project's log, in order, with no gap. */
export class ProjectWriter {
    private pending = '';
    private writing: Promise<void> | null = null;
    private readonly storage: ProjectStorage;
    private readonly id: string;
    private readonly said: (state: SaveState, why?: string) => void;
    /** How many bytes the log holds once everything taken is written. */
    accepted: number;

    constructor(storage: ProjectStorage, id: string, said: (state: SaveState, why?: string) => void, logBytes = 0) {
        this.storage = storage;
        this.id = id;
        this.said = said;
        this.accepted = logBytes;
    }

    /** An edit's stamped lines: written now, or after the write under way. */
    keep(stamped: Stamped): void {
        const text = logText(stamped);
        this.accepted += byteLength(text);
        this.pending += text;
        if (this.pending && !this.writing) this.writing = this.write();
    }

    /** What is not known to be on disk yet: the write under way and what waits behind it. */
    unwritten(): string {
        return this.pending;
    }

    /** Write what waits now, and resolve whether all of it is on disk. */
    async flush(): Promise<boolean> {
        if (this.pending && !this.writing) this.writing = this.write();
        await this.drained();
        return !this.pending;
    }

    /** Resolves once nothing waits to be written, or the last try failed. */
    async drained(): Promise<void> {
        while (this.writing) await this.writing;
    }

    private async write(): Promise<void> {
        try {
            while (this.pending) {
                this.said('saving');
                const text = this.pending;
                await this.storage.append(this.id, text);
                this.pending = this.pending.slice(text.length);
            }
            this.said('saved');
        } catch (error) {
            // The lines stay, in order, and go with the next edit's.
            this.said('unsaved', reason(error));
        } finally {
            this.writing = null;
        }
    }
}
