/**
 * Keeping a free song: its best file is fetched, its licence is written into
 * it (`tagSong.ts`), and it goes into the folder `Songs`, which stands on the
 * shelf like any other folder of the person. From then on it is there without
 * the internet, for every project.
 */

import { create } from 'zustand';
import { BLOB_MAX } from '../core/coreLive';
import { playerReads, type Bytes } from '../core/soundFiles';
import { songsFolder } from '../folders/folderSource';
import { addToFolder, foldersOn, idOfFolder, putFolder, useFolderStore } from '../store/folderStore';
import type { FreeSong } from './freeSongs';
import { tagSong } from './tagSong';

/** Where a kept song lies. */
export interface KeptSong {
    folder: string;
    path: string;
}

/** How much of each song on its way is here, from 0 to 1, by where it comes from. */
export const useSongsComing = create<Readonly<Record<string, number>>>(() => ({}));

const say = (from: string, part: number | null) => useSongsComing.setState((all) => {
    const { [from]: _, ...others } = all;
    return part === null ? others : { ...others, [from]: part };
}, true);

/** The song from this page, when it is kept already. */
export function keptFrom(from: string): KeptSong | null {
    for (const { id, sounds } of foldersOn(useFolderStore.getState())) {
        const sound = sounds.find((one) => one.from === from);
        if (sound) return { folder: id, path: sound.path };
    }
    return null;
}

async function fetched({ file, size, from }: FreeSong): Promise<Bytes> {
    const answer = await fetch(file, { credentials: 'omit', referrerPolicy: 'no-referrer' });
    if (!answer.ok || !answer.body) throw new Error(answer.status === 404 ? 'No longer there' : `Not fetched (${answer.status})`);
    const parts: Bytes[] = [];
    let here = 0;
    const reader = answer.body.getReader();
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
        parts.push(next.value);
        const before = here;
        here += next.value.length;
        if (here > BLOB_MAX) {
            await reader.cancel();
            throw new Error('Too large');
        }
        // Said by the hundredth: a row is not drawn for every piece that comes.
        if (Math.floor((here / size) * 100) !== Math.floor((before / size) * 100)) say(from, Math.min(1, here / size));
    }
    return new Uint8Array(await new Blob(parts).arrayBuffer());
}

/** Those on their way: a second ask for one waits for the first. */
const coming = new Map<string, Promise<KeptSong>>();

/** Keep a song. One that is kept already is not fetched again. Rejects with why, in the fewest words its row can say. */
export function keepSong(song: FreeSong): Promise<KeptSong> {
    const had = keptFrom(song.from);
    if (had) return Promise.resolve(had);
    const running = coming.get(song.from);
    if (running) return running;
    const keeping = (async () => {
        say(song.from, 0);
        const { title, artist, licence, from, seconds, ending } = song;
        const bytes = await fetched(song).catch((error: unknown) => {
            throw navigator.onLine ? error : new Error('Offline');
        });
        if (!playerReads(bytes)) throw new Error('Not a song');
        const details = { title, artist, licence: licence.url, from };
        const picked = await songsFolder();
        const id = await idOfFolder(picked);
        if (!foldersOn(useFolderStore.getState()).some((folder) => folder.id === id)) putFolder(id, picked);
        const path = await addToFolder(id, `${artist ? `${artist} - ` : ''}${title}${ending}`, tagSong(bytes, details), { ...details, seconds });
        if (!path) throw new Error('Not kept');
        return { folder: id, path };
    })().finally(() => {
        coming.delete(song.from);
        say(song.from, null);
    });
    coming.set(song.from, keeping);
    return keeping;
}
