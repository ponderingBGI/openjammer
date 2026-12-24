/** The songs of a side go into the folder `Songs`, each a file of its own that says what it is. */

import { songsFolder } from '../folders/folderSource';
import { tagSong } from '../songs/tagSong';
import { addToFolder, foldersOn, idOfFolder, putFolder, useFolderStore } from '../store/folderStore';
import { keyOf, partsOf, useSide } from './sideStore';

/** Where each song was written that was kept since the app began: pressed again, after one that failed too, it is there once. */
const written = new Map<string, string>();
/** One side is written after the other. */
let last: Promise<unknown> = Promise.resolve();

/** Keep the songs of the side that is open. Answers whether it is still the one that is open. */
export async function keepSide(): Promise<boolean> {
    const { side, album, sides, is, first, songs, to: end, keeping } = useSide.getState();
    if (!side || keeping !== null) return false;
    const isStill = () => useSide.getState().side === side;
    useSide.setState({ keeping: 0 });
    const before = last;
    const mine = (async () => {
        await before;
        const picked = await songsFolder();
        const folder = await idOfFolder(picked);
        if (!foldersOn(useFolderStore.getState()).some(({ id }) => id === folder)) putFolder(folder, picked);
        /** Which song of the record the first one is. */
        const number = 1 + first + sides.slice(0, is).reduce((sum, one) => sum + one.songs.length, 0);
        for (const [n, { from, to, title, artist }] of partsOf({ side, songs, to: end }).entries()) {
            const called = title || `Song ${n + 1}`;
            const words = { title: called, artist, album, track: album ? String(number + n) : '' };
            const key = JSON.stringify([folder, keyOf(side), from, to, words]);
            const had = written.get(key);
            if (!had || !useFolderStore.getState().folders[folder]?.sounds.some(({ path }) => path === had)) {
                const path = await addToFolder(folder, `${artist ? `${artist} - ` : ''}${called}.wav`, tagSong(await side.sound.part(from, to), words), { title: called, artist: artist || undefined, seconds: to - from });
                if (!path) throw new Error('Not kept');
                written.set(key, path);
            }
            if (isStill()) useSide.setState({ keeping: n + 1 });
        }
    })();
    last = mine.catch(() => { /* Said to who asked for it. */ });
    try {
        await mine;
    } finally {
        if (isStill()) useSide.setState({ keeping: null });
    }
    return isStill();
}
