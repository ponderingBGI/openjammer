/**
 * The person's own folders of sounds: which they are, the sounds found in them,
 * and what the person says of each (a name, tags). The files stay where they
 * are (`folders/folderSource.ts`).
 *
 * All of it is kept in IndexedDB, so a folder is listed at once in the next
 * visit, also while its disk is away. A look through a folder brings the list up
 * to what is there now, in the background, when the browser lets the page look.
 * Only a look that came to its end takes a file off the list.
 *
 * What the person says belongs to the folder and the path. A file moved within
 * its folder keeps it, when one file alone has its name and size.
 */

import { createStore, delMany, get, getMany, keys, set, update } from 'idb-keyval';
import { create } from 'zustand';
import { pickFolder, samePlace, sourceOf, type FolderSource, type HeardSong, type Listed, type Picked, type Place } from '../folders/folderSource';
import { readDetails, type Bytes, type SoundDetails } from '../core/soundFiles';

/** Another number has the files read anew for what they say of themselves: there is more to know. */
const READ = 2;

export interface FolderSound extends Listed, SoundDetails {
    /** What the file says of itself was read, as {@link READ} has it. */
    read?: number;
    /** The folder itself listened to it, from beginning to end: its picture is kept, and nothing more is to be found. */
    heard?: true;
}
export interface Folder {
    id: string;
    name: string;
    place: Place;
    sounds: readonly FolderSound[];
    /** Taken off the shelf. What was said of its sounds is there again when it comes back. */
    off?: true;
}
/** What a person said of a sound: its tags are those of its path, without some and with others. */
export interface Said {
    name?: string;
    more?: readonly string[];
    less?: readonly string[];
}

interface FolderState {
    folders: Readonly<Record<string, Folder>>;
    /** By {@link soundId}. */
    said: Readonly<Record<string, Said>>;
}

export const useFolderStore = create<FolderState>(() => ({ folders: {}, said: {} }));

/** The folders that stand on the shelf. */
export const foldersOn = ({ folders }: Pick<FolderState, 'folders'>): Folder[] => Object.values(folders).filter(({ off }) => !off);

/** What a sound of a folder is known by. */
export const soundId = (folder: string, path: string) => `${folder}/${path}`;

// ---- kept ----------------------------------------------------------------------------

const kept = createStore('openjammer-folders', 'kept');
const FOLDER = 'folder:';
/** A picture goes with the bytes, wherever they are moved. */
const waveKey = ({ path, size, modified }: Listed) => `wave:${size}:${modified}:${path.split('/').at(-1)}`;

const lost = (error: unknown) => console.error('[folders] not kept:', error);
/** Keep something for the next visit. A browser that keeps nothing still has it in this one. */
async function keep(key: string, value: unknown): Promise<void> {
    try {
        await set(key, value, kept);
    } catch (error) {
        lost(error);
    }
}
async function keepFolder(id: string): Promise<void> {
    const folder = useFolderStore.getState().folders[id];
    if (folder) await keep(FOLDER + id, folder);
}

/** Folders kept a moment ago, and whether they changed since. */
const justKept = new Map<string, boolean>();
/** Keep a folder now, and what follows within a few seconds together: many songs are listened to one after the other, and each time the whole list is written. */
function keepOften(id: string): void {
    if (justKept.has(id)) {
        justKept.set(id, true);
        return;
    }
    justKept.set(id, false);
    void keepFolder(id);
    setTimeout(() => {
        const again = justKept.get(id);
        justKept.delete(id);
        if (again) keepOften(id);
    }, 3000);
}

/** Keep what changed of what was said. Another tab says things of other sounds, which stay. */
async function keepSaid(was: FolderState['said'], now: FolderState['said']): Promise<void> {
    const changed = Object.keys({ ...was, ...now }).filter((id) => was[id] !== now[id]);
    if (!changed.length) return;
    await update<FolderState['said']>('said', (all) => {
        const next = { ...all };
        for (const id of changed) {
            if (now[id]) next[id] = now[id];
            else delete next[id];
        }
        return next;
    }, kept).catch(lost);
}

/** The picture of a sound, as it was drawn once. */
export const keptWave = async (sound: Listed) => get<Uint8Array>(waveKey(sound), kept).catch(() => undefined);
export const keepWave = (sound: Listed, peaks: Uint8Array) => void keep(waveKey(sound), peaks);

/** What earlier visits said is known: until then nothing said here is written over it. */
let knowsSaid = false;

useFolderStore.subscribe((now, was) => {
    if (knowsSaid && now.said !== was.said) void keepSaid(was.said, now.said);
    if (now.folders === was.folders) return;
    for (const [id, folder] of Object.entries(now.folders)) {
        const had = was.folders[id];
        if (!had || had.off !== folder.off) void keepFolder(id);
        // Just added, there from an earlier visit, or brought back.
        if ((!had || had.off) && !folder.off) void lookThrough(id);
        else if (had && !had.off && folder.off) {
            leave(id);
            void delMany(had.sounds.map(waveKey), kept).catch(lost);
        }
    }
});

let loaded: Promise<void> | null = null;

/** The folders of earlier visits, listed as they were, and looked through again where that needs no asking. */
export function loadFolders(): Promise<void> {
    loaded ??= (async () => {
        const all = (await keys<string>(kept)).filter((key) => key.startsWith(FOLDER));
        const [said, ...folders] = await getMany<Folder | FolderState['said'] | undefined>(['said', ...all], kept);
        useFolderStore.setState({
            folders: Object.fromEntries((folders as Folder[]).map((folder) => [folder.id, folder])),
            said: (said ?? {}) as FolderState['said'],
        });
        knowsSaid = true;
    })().catch(lost);
    return loaded;
}

// ---- looking through -----------------------------------------------------------------

const sources = new Map<string, { place: Place; source: FolderSource }>();

function sourceOfFolder({ id, place }: Folder): FolderSource {
    const had = sources.get(id);
    if (had?.place === place) return had.source;
    const source = sourceOf(place);
    sources.set(id, { place, source });
    return source;
}

/** Change a folder that is still on the shelf. */
function change(id: string, next: (folder: Folder) => Partial<Folder>): void {
    const { folders } = useFolderStore.getState();
    const folder = folders[id];
    if (folder) useFolderStore.setState({ folders: { ...folders, [id]: { ...folder, ...next(folder) } } });
}
/** Know more of some sounds of a folder. */
const learn = (id: string, facts: ReadonlyMap<string, Partial<FolderSound>>) =>
    change(id, ({ sounds }) => ({ sounds: sounds.map((sound) => (facts.has(sound.path) ? { ...sound, ...facts.get(sound.path) } : sound)) }));

const byNameAndSize = (sounds: readonly Listed[]) => {
    const found = new Map<string, Listed[]>();
    for (let i = 0; i < sounds.length; i++) {
        const sound = sounds[i]!;
        const slash = sound.path.lastIndexOf('/');
        const key = `${sound.size}/${slash >= 0 ? sound.path.slice(slash + 1) : sound.path}`;
        const list = found.get(key);
        if (list) list.push(sound);
        else found.set(key, [sound]);
    }
    return found;
};
/** Where files went that were moved: from their path to the one new path with their name and size. */
export function movedTo(gone: readonly Listed[], fresh: readonly Listed[]): Map<string, string> {
    const from = byNameAndSize(gone);
    const to = byNameAndSize(fresh);
    return new Map([...from].flatMap(([key, was]) => {
        const is = to.get(key);
        return was.length === 1 && is?.length === 1 ? [[was[0]!.path, is[0]!.path] as const] : [];
    }));
}

/** Folders the page hears of when something changes in them. */
const watched = new Map<string, { source: FolderSource; leave: Promise<(() => void | Promise<void>) | undefined> }>();
/** The watch of a folder that ends: the next one begins after it. */
const leaving = new Map<string, Promise<void>>();
/** Paths that changed in a folder since it was listed last. */
const changedIn = new Map<string, Set<string>>();
/** A folder is listed again when nothing changed in it for so long, and at the latest so long after the first change, in milliseconds: a song being copied changes all the time. */
const QUIET = 700;
const LATEST = 5000;

/** Hear what changes in a folder from now on. Without a word where that is not possible: it is looked through as the page comes to the front. */
function watch(id: string, source: FolderSource): void {
    if (watched.get(id)?.source === source || !source.watch) return;
    leave(id);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let first = 0;
    const list = () => {
        timer = undefined;
        // One that is being listed may have passed the change by.
        void (looking.get(id) ?? Promise.resolve()).then(() => lookThrough(id));
    };
    const begun = {
        source,
        leave: (leaving.get(id) ?? Promise.resolve()).then(() => source.watch!((paths) => {
            const all = changedIn.get(id) ?? new Set();
            for (const path of paths) all.add(path);
            changedIn.set(id, all);
            if (timer === undefined) first = Date.now();
            clearTimeout(timer);
            timer = setTimeout(list, Math.max(0, Math.min(QUIET, first + LATEST - Date.now())));
        })).catch(() => {
            // It is tried again as it is looked through next: its disk may be back then.
            if (watched.get(id) === begun) watched.delete(id);
            return undefined;
        }),
    };
    watched.set(id, begun);
}
function leave(id: string): void {
    const had = watched.get(id);
    if (!had) return;
    watched.delete(id);
    leaving.set(id, had.leave.then((stop) => stop?.()).catch(() => undefined));
}

const looking = new Map<string, Promise<void>>();
/** When each folder was looked through last. */
const looked = new Map<string, number>();
/** Folders are looked through again no sooner than this, in milliseconds. */
const AGAIN = 60_000;

/** So often each folder is looked through while the app runs, in milliseconds, */
const OFTEN = 5000;
/** and no more often than this many times what a look takes: a disk full of sounds is not read all day. */
const SHARE = 50;

/**
 * Know the folders from the start: list them as they were, and see what came
 * and went, now and every few seconds. What was read of a file before is kept,
 * so only what is new is read. Where a folder says itself what changes, that
 * is known sooner.
 */
export function keepLooking(): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ended = false;
    const round = async () => {
        const began = performance.now();
        for (const { id } of foldersOn(useFolderStore.getState())) await lookThrough(id);
        const wait = Math.max(OFTEN, (performance.now() - began) * SHARE);
        if (!ended) timer = setTimeout(() => void round(), wait);
    };
    void loadFolders().then(round);
    return () => {
        ended = true;
        clearTimeout(timer);
    };
}

/** See what changed in the folders, when that is some time ago. */
export function lookAgain(): void {
    for (const { id } of foldersOn(useFolderStore.getState())) if (Date.now() - (looked.get(id) ?? 0) > AGAIN) void lookThrough(id);
}

/** Bring the list of a folder up to what is in it now. Without a word when it may not be looked at, or is not there: it stays as it was. */
export function lookThrough(id: string): Promise<void> {
    const running = looking.get(id) ?? look(id).catch((error: unknown) => {
        // What watched it may have gone with its disk.
        leave(id);
        console.warn('[folders] not looked through:', error);
    }).finally(() => looking.delete(id));
    looking.set(id, running);
    return running;
}

async function look(id: string): Promise<void> {
    const folder = useFolderStore.getState().folders[id];
    if (!folder || folder.off) return;
    const source = sourceOfFolder(folder);
    if (!(await source.open(false))) return;
    watch(id, source);
    const had = new Map(folder.sounds.map((sound) => [sound.path, sound]));
    /** Whether what is new came since the folder was put here. */
    const known = looked.has(id) || had.size > 0;
    const changed = changedIn.get(id);
    changedIn.delete(id);
    for (const path of changed ?? []) had.delete(path);
    const found: Listed[] = [];
    // The first time it shows as it is found, half of it anew each time: the list is not drawn more often for a big folder.
    let next = 100;
    let since = performance.now();
    for await (const some of source.list(had)) {
        for (const one of some) found.push(one);
        // The page is drawn and heard in between, however quickly the files come.
        if (performance.now() - since > 8) {
            await new Promise((done) => setTimeout(done));
            since = performance.now();
        }
        if (known || found.length < next) continue;
        change(id, () => ({ sounds: [...found] }));
        next = found.length * 2;
    }
    const fresh = settle(id, found, known);
    looked.set(id, Date.now());
    // Nothing is written of a look that found nothing: the page's own files may lie in the folder, and that would be the next change.
    if (fresh) await keepFolder(id);
    // A folder that was just added is listened to as its songs are looked at: it may have thousands.
    if (known) arrived.set(id, [...arrived.get(id) ?? [], ...fresh ?? []]);
    void readAll(id, source);
}

/** Files that came into a folder and are not read yet. */
const arrived = new Map<string, string[]>();
/** Told of each file that came into a folder, once it was read. */
let heardOf: (folder: string, path: string) => void = () => undefined;
export const onNewSound = (tell: typeof heardOf): void => { heardOf = tell; };

/** What went from a folder and what came into it a short while ago: a file may be moved by being copied first and deleted later, or the other way round. */
const lately = new Map<string, { gone: Map<string, { sound: FolderSound; at: number }>; came: Map<string, number> }>();
/** So long, in milliseconds. */
const LATELY = 10 * 60_000;

/** The whole list is known: what is gone goes, and what was moved keeps all that is known of it. Answers what is new or changed, or null when it is all as it was. */
function settle(id: string, found: readonly Listed[], known: boolean): string[] | null {
    const { folders, said } = useFolderStore.getState();
    if (!folders[id]) return null;
    const had = new Map(folders[id].sounds.map((sound) => [sound.path, sound]));
    const paths = new Set(found.map(({ path }) => path));
    const now = Date.now();
    const { gone, came } = lately.get(id) ?? { gone: new Map<string, { sound: FolderSound; at: number }>(), came: new Map<string, number>() };
    if (known) lately.set(id, { gone, came });
    for (const [path, { at }] of gone) if (paths.has(path) || now - at > LATELY) gone.delete(path);
    for (const [path, at] of came) if (!paths.has(path) || now - at > LATELY) came.delete(path);
    for (const sound of had.values()) if (!paths.has(sound.path)) gone.set(sound.path, { sound, at: now });
    if (known) for (const { path } of found) if (!had.has(path)) came.set(path, now);
    const moved = gone.size ? movedTo([...gone.values()].map(({ sound }) => sound), found.filter(({ path }) => !had.has(path) || came.has(path))) : EMPTY_MOVED;
    const cameFrom = moved.size ? new Map([...moved].map(([from, to]) => [to, gone.get(from)!.sound])) : null;
    const before = ({ path }: Listed) => had.get(path) ?? cameFrom?.get(path);
    const same = (was: FolderSound | undefined, is: Listed) => was?.size === is.size && was.modified === is.modified;
    const sounds = found.map((is): FolderSound => {
        const was = before(is);
        return !was || !same(was, is) ? is : was.path === is.path ? was : { ...was, path: is.path };
    });
    let says: Record<string, Said> | null = null;
    let words = false;
    for (const [from, to] of moved) {
        gone.delete(from);
        came.delete(to);
        const fromId = soundId(id, from);
        const toId = soundId(id, to);
        const about = (says ?? said)[fromId];
        // What was said of it where it is now counts more.
        if (!about || (says ?? said)[toId]) continue;
        says ??= { ...said };
        says[toId] = about;
        delete says[fromId];
        words = true;
    }
    if (known && !words && sounds.length === had.size && sounds.every((is) => had.get(is.path) === is)) return null;
    useFolderStore.setState({ folders: { ...folders, [id]: { ...folders[id], sounds } }, ...(words && says ? { said: says } : {}) });
    return found.flatMap((is) => (same(before(is), is) ? [] : [is.path]));
}
const EMPTY_MOVED: ReadonlyMap<string, string> = new Map();

/** How many files are read together for what they say of themselves. */
const TOGETHER = 6;
const reading = new Set<string>();

/** Read what the files say of themselves, one small part of a few files at a time, until all are read: more may come meanwhile. */
async function readAll(id: string, source: FolderSource): Promise<void> {
    if (reading.has(id)) return;
    reading.add(id);
    let wait = 500;
    for (;;) {
        const { sounds = [], off } = useFolderStore.getState().folders[id] ?? {};
        const left = off ? [] : sounds.filter(({ read }) => read !== READ);
        const came = arrived.get(id) ?? [];
        if (!left.length) {
            arrived.delete(id);
            for (const path of off ? [] : came) heardOf(id, path);
            break;
        }
        let facts = new Map<string, Partial<FolderSound>>();
        let since = performance.now();
        for (let at = 0; at < left.length; at += TOGETHER) {
            if (useFolderStore.getState().folders[id]?.off) break;
            await Promise.all(left.slice(at, at + TOGETHER).map(async ({ path }) => {
                const details = await source.at(path).then((file) => readDetails(file.part, file.size)).catch(() => ({}));
                facts.set(path, { ...details, read: READ });
            }));
            if (performance.now() - since < wait) continue;
            learn(id, facts);
            facts = new Map();
            since = performance.now();
            wait *= 2;
        }
        if (facts.size) learn(id, facts);
        await keepFolder(id);
    }
    reading.delete(id);
}

// ---- what a hand does ----------------------------------------------------------------

/** Why a sound cannot be had now, in the fewest words its row can say. */
export class Unread extends Error {}

/** The id of a picked folder: its own, when it was there before, with all that was said of its sounds, or a new one. */
export async function idOfFolder({ name, place }: Picked): Promise<string> {
    await loadFolders();
    for (const { id, name: called, place: was } of Object.values(useFolderStore.getState().folders)) {
        if ((await samePlace(was, place)) || ('files' in place && 'files' in was && called === name)) return id;
    }
    return crypto.randomUUID();
}
/** Put a folder on the shelf. One that is there is looked through again. */
export function putFolder(id: string, { name, place }: Picked): void {
    const { folders } = useFolderStore.getState();
    const { off = false, sounds = [] } = folders[id] ?? {};
    useFolderStore.setState({ folders: { ...folders, [id]: { id, name, place, sounds } } });
    if (!off) void lookThrough(id);
}
/** Take a folder off the shelf. Its files are not touched. */
export const takeFolderOff = (id: string) => change(id, () => ({ sounds: [], off: true }));

/** A folder that may be read now, asking the person if need be; only while a hand presses something. */
async function opened(id: string, ask: boolean): Promise<FolderSource> {
    const folder = useFolderStore.getState().folders[id];
    if (!folder) throw new Unread('Not there');
    const source = sourceOfFolder(folder);
    if (await source.open(false)) return source;
    if (!ask) throw new Unread('');
    if (!('files' in folder.place)) {
        if (!(await source.open(true))) throw new Unread('Not allowed');
        void lookThrough(id);
        return source;
    }
    const picked = await pickFolder();
    if (!picked) throw new Unread(`Choose ${folder.name} again`);
    change(id, () => ({ place: picked.place }));
    void lookThrough(id);
    return sourceOfFolder(useFolderStore.getState().folders[id]!);
}

/** The file of a sound. With `ask` the person may be asked for its folder. Rejects with {@link Unread}. */
export async function fileOfSound(folder: string, path: string, ask = true): Promise<File> {
    const source = await opened(folder, ask);
    try {
        const file = await source.at(path);
        const known = useFolderStore.getState().folders[folder]?.sounds.find((sound) => sound.path === path);
        if (known && (known.size !== file.size || known.modified !== file.modified)) {
            learn(folder, new Map([[path, { size: file.size, modified: file.modified, read: undefined, heard: undefined, bpm: undefined, key: undefined }]]));
        }
        return await file.whole();
    } catch {
        void lookThrough(folder);
        throw new Unread('Not there');
    }
}

/** How long a sound turned out to be, where its file was read and did not say. */
export function learnLength(folder: string, path: string, seconds: number): void {
    const sound = useFolderStore.getState().folders[folder]?.sounds.find((one) => one.path === path);
    if (!sound?.read || sound.seconds) return;
    learn(folder, new Map([[path, { seconds }]]));
    void keepFolder(folder);
}

/** What was found in a song by listening to it, where its file does not say it: 0 where there is no beat, nothing where there is no key. */
export function learnHeard(folder: string, { path, size, modified }: Listed, heard: { bpm: number; key: string }): void {
    const sound = useFolderStore.getState().folders[folder]?.sounds.find((one) => one.path === path);
    // The file may have been written anew meanwhile.
    if (!sound || sound.size !== size || sound.modified !== modified) return;
    learn(folder, new Map([[path, { bpm: sound.bpm ?? heard.bpm, key: sound.key ?? heard.key }]]));
    keepOften(folder);
}

/** Everything the folder itself hears in one of its sounds is known now. */
export function learnAll(folder: string, all: ReadonlyMap<string, Partial<FolderSound>>): void {
    learn(folder, all);
    keepOften(folder);
}

/** Whether the folder can listen to its sounds itself, away from the page. */
export const listensItself = (folder: Folder): boolean => sourceOfFolder(folder).hear !== undefined;

/** What the folder itself hears in one of its songs, undefined where the page listens. */
export async function heardIn(folder: string, path: string): Promise<HeardSong | null | undefined> {
    const known = useFolderStore.getState().folders[folder];
    return known && !known.off ? sourceOfFolder(known).hear?.(path) : null;
}

/** Whether a sound can be put into a folder. */
export const takesSounds = (folder: Folder): boolean => !('files' in folder.place);

/** A name as every disk takes it: no longer than 255 bytes with what is added to a name that is taken. */
export function fileNameOf(name: string): string {
    const [, stem, ending] = /^(.*?)(\.[^.]*)?$/su.exec(name)!;
    let bare = stem!.replace(/[/\\:*?"<>|\p{Cc}]/gu, '-').replace(/^[. ]+|[. ]+$/g, '');
    const long = new TextEncoder().encode(bare);
    // Cut between two letters: what is left of a half one is no letter.
    if (long.length > 200) bare = new TextDecoder().decode(long.subarray(0, 200)).replace(/\uFFFD+$/, '').trimEnd();
    return `${bare || 'Sound'}${ending ?? ''}`;
}

/** Put a sound into a folder of the person, as a file of its own, and answer where it is in it. `details`: what the file says of itself, where that is known. */
export async function addToFolder(id: string, name: string, bytes: Bytes, details?: SoundDetails): Promise<string | null> {
    const folder = useFolderStore.getState().folders[id];
    if (!folder) return null;
    const path = await sourceOfFolder(folder).add!(fileNameOf(name), bytes);
    const there = () => useFolderStore.getState().folders[id]?.sounds.some((sound) => sound.path === path);
    await lookThrough(id);
    // A look that had begun before may have passed it by.
    if (!there()) await lookThrough(id);
    if (details && there()) learn(id, new Map([[path, { ...details, read: READ }]]));
    return path;
}
