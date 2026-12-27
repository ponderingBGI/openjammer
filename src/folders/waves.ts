/**
 * The small picture of a folder's sound, and the tempo and the key of a song: drawn and
 * found once, from the whole file, and kept. Reading a song only to draw it takes a while, so they are drawn one at
 * a time, and only those that rest in sight or are heard.
 */

import { drawSound } from '../core/coreSamples';
import { playerReads } from '../core/soundFiles';
import { songLook } from '../core/songLook';
import { fileOfSound, foldersOn, heardIn, keepWave, keptWave, learnAll, learnHeard, learnLength, listensItself, onNewSound, useFolderStore, type FolderSound } from '../store/folderStore';

/** A picture as it is kept: each part's loudest sample, in a byte. */
const drawn = (kept: Uint8Array) => Array.from(kept, (level) => level / 255);

/** Longer than this a sound is a song: it waits until it rests in sight. */
const SONG = 30;
/** How long a sound rests in sight before it is read. */
const RESTS = { hit: 150, song: 1200 } as const;
/** Past this a file is not read for its picture. */
const MOST = 256 * 1024 ** 2;

/** Read a file for its picture. */
async function draw(folder: string, sound: FolderSound, wanted: () => boolean): Promise<number[] | null> {
    const shape = await drawSound(async () => (await fileOfSound(folder, sound.path, false)).arrayBuffer(), (sound.seconds ?? 0) > SONG, wanted);
    if (!shape) return null;
    const { peaks, seconds } = shape;
    keepWave(sound, Uint8Array.from(peaks, (peak) => Math.round(peak * 255)));
    learnLength(folder, sound.path, seconds);
    return peaks;
}

/** The picture of a sound in sight, once there is one. Resolves to null when it is out of sight before, or may not be read now. */
export async function waveInSight(folder: string, sound: FolderSound, inSight: () => boolean, heard: boolean): Promise<number[] | null> {
    const kept = await keptWave(sound);
    if (kept) return drawn(kept);
    if (sound.size > MOST) return null;
    if (!heard) await new Promise((done) => setTimeout(done, (sound.seconds ?? 0) > SONG || !sound.seconds ? RESTS.song : RESTS.hit));
    if (!inSight()) return null;
    return draw(folder, sound, inSight).catch(() => null);
}

/** Shorter than this, in seconds, a sound is listened to for no tempo and no key. */
const IS_SONG = 20;

/** Whether a song is still to be listened to: its file was read and does not say its tempo and its key. */
export const lacksHearing = ({ read, seconds = 0, bpm, key, size }: FolderSound): boolean =>
    Boolean(read) && (bpm === undefined || key === undefined) && seconds > IS_SONG && size <= MOST;

/** Listen to a song as its player would, for its tempo and its key. */
async function listen(folder: string, sound: FolderSound): Promise<void> {
    let heard = await heardIn(folder, sound.path);
    if (heard === undefined) {
        const look = songLook();
        if (!look) return;
        const bytes = new Uint8Array(await (await fileOfSound(folder, sound.path, false)).arrayBuffer());
        heard = playerReads(bytes) ? await look(bytes) : null;
    }
    learnHeard(folder, sound, { bpm: Math.round((heard?.bpm ?? 0) * 10) / 10, key: heard?.key ?? '' });
}

/** Songs to listen to, one after the other, the next one first. */
const songs: Array<{ folder: string; path: string; wanted: () => boolean }> = [];
let listening = false;
async function listenToAll(): Promise<void> {
    if (listening) return;
    listening = true;
    for (let next = songs.shift(); next; next = songs.shift()) {
        const { folder, path, wanted } = next;
        // What is known of it may have come since.
        const sound = useFolderStore.getState().folders[folder]?.sounds.find((one) => one.path === path);
        if (sound && lacksHearing(sound) && wanted()) await listen(folder, sound).catch(() => undefined);
    }
    listening = false;
}

/** What was found is told together, so often in milliseconds: the lists are made anew each time. */
const TELLS = 2000;

let going = false;
/** Those that could not be read: they are tried again when the app starts anew. */
const unread = new Set<FolderSound>();
const waitsFor = (sound: FolderSound): boolean => Boolean(sound.read) && !sound.heard && sound.size <= MOST && !unread.has(sound);
/**
 * Listen to everything in the folders that can do it away from the page, one
 * sound after the other, the newest first: its length, its tempo, its key and
 * its picture are there before anybody looks. Each file once; what was found
 * is kept with it.
 */
async function listenAhead(): Promise<void> {
    if (going) return;
    going = true;
    for (const folder of foldersOn(useFolderStore.getState()).filter(listensItself)) {
        let found = new Map<string, Partial<FolderSound>>();
        let told = performance.now();
        const waits = folder.sounds.filter(waitsFor).sort((a, b) => b.modified - a.modified);
        for (const sound of waits) {
            // One they look at now, or that just came, goes first.
            if (songs.length) await listenToAll();
            const now = useFolderStore.getState().folders[folder.id];
            if (!now || now.off) break;
            const is = await heardIn(folder.id, sound.path).catch(() => undefined);
            if (is === undefined) {
                unread.add(sound);
                continue;
            }
            if (is?.peaks?.length) keepWave(sound, Uint8Array.from(is.peaks));
            const song = is && is.seconds > IS_SONG;
            found.set(sound.path, {
                heard: true,
                ...(is && !sound.seconds ? { seconds: is.seconds } : {}),
                ...(song ? { bpm: sound.bpm ?? Math.round(is.bpm * 10) / 10, key: sound.key ?? is.key ?? '' } : {}),
            });
            if (performance.now() - told < TELLS) continue;
            learnAll(folder.id, found);
            found = new Map();
            told = performance.now();
        }
        if (found.size) learnAll(folder.id, found);
    }
    going = false;
    // More may have come meanwhile.
    if (hasMore()) later();
}
const hasMore = () => foldersOn(useFolderStore.getState()).some((folder) => listensItself(folder) && folder.sounds.some(waitsFor));

/** The app is busy as it opens, and files come many at a time. */
const LATER = 3000;
let soon: ReturnType<typeof setTimeout> | undefined;
function later(): void {
    if (going || soon !== undefined) return;
    soon = setTimeout(() => {
        soon = undefined;
        void listenAhead();
    }, LATER);
}

/** Have all sounds of the folders known, from now on. */
export const listenToFolders = (): (() => void) => useFolderStore.subscribe((now, was) => {
    if (now.folders !== was.folders && hasMore()) later();
});

/** Have a song listened to that rests in sight, before all others, and only if it is still in sight when it is its turn. */
export async function listenInSight(folder: string, { path }: FolderSound, inSight: () => boolean): Promise<void> {
    await new Promise((done) => setTimeout(done, RESTS.song));
    if (!inSight()) return;
    songs.unshift({ folder, path, wanted: inSight });
    void listenToAll();
}

// A song that comes into a folder is listened to at once: it may be played in a minute.
onNewSound((folder, path) => {
    songs.push({ folder, path, wanted: () => true });
    void listenToAll();
});
