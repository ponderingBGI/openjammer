/**
 * The small picture of a folder's sound: drawn once, from the whole file, and
 * kept. Reading a song only to draw it takes a while, so they are drawn one at
 * a time, and only those that rest in sight or are heard.
 */

import { drawSound } from '../core/coreSamples';
import { fileOfSound, keepWave, keptWave, learnLength, type FolderSound } from '../store/folderStore';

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
