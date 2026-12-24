/** The songs of a side go into the folder `Songs`, each a file of its own that says what it is. */

import { songsFolder } from '../folders/folderSource';
import { tagSong } from '../songs/tagSong';
import { addToFolder, foldersOn, idOfFolder, putFolder, useFolderStore } from '../store/folderStore';
import { partsOf, useSide } from './sideStore';

/** Keep them, saying after each how many are kept. Answers where they are. */
export async function keepSide(kept: (songs: number) => void): Promise<{ folder: string; paths: string[] }> {
    const { side, album, sides, is, ...state } = useSide.getState();
    const parts = partsOf({ side, ...state });
    const picked = await songsFolder();
    const folder = await idOfFolder(picked);
    if (!foldersOn(useFolderStore.getState()).some(({ id }) => id === folder)) putFolder(folder, picked);
    const paths: string[] = [];
    /** Which song of the record the first one is. */
    const before = sides.slice(0, is).reduce((sum, { songs }) => sum + songs.length, 0);
    for (const [n, { from, to, title, artist }] of parts.entries()) {
        const called = title || `Song ${n + 1}`;
        const words = { title: called, artist, album, track: album ? String(before + n + 1) : '' };
        const path = await addToFolder(folder, `${artist ? `${artist} - ` : ''}${called}.wav`, tagSong(side!.sound.part(from, to), words), { title: called, artist: artist || undefined, seconds: to - from });
        if (!path) throw new Error('Not kept');
        paths.push(path);
        kept(n + 1);
    }
    return { folder, paths };
}
