import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { writeWav } from '../../core/coreSamples';
import { keepSide } from '../keepSide';
import { callSong, joinSong, laySleeve, openSide, redoStep, undoStep, useSide } from '../sideStore';

const folder = vi.hoisted(() => ({ paths: [] as string[], fails: '' }));
vi.mock('../../folders/folderSource', () => ({ songsFolder: async () => ({}) }));
vi.mock('../../store/folderStore', () => ({
    idOfFolder: async () => 'songs',
    foldersOn: () => [{ id: 'songs' }],
    putFolder: () => {},
    useFolderStore: { getState: () => ({ folders: { songs: { sounds: folder.paths.map((path) => ({ path })) } } }) },
    addToFolder: async (_: string, name: string) => {
        if (folder.fails && name.includes(folder.fails)) throw new Error('full');
        folder.paths.push(name);
        return name;
    },
}));

const RATE = 4000;
/** Songs of these seconds, two seconds of groove after each. */
function record(songs: readonly number[]): Uint8Array {
    const all = new Float32Array(songs.reduce((sum, seconds) => sum + seconds + 2, 2) * RATE).map((_, n) => Math.sin(n * n) * 0.001);
    let at = 2 * RATE;
    for (const seconds of songs) {
        for (let n = 0; n < seconds * RATE; n++) all[at + n] = Math.sin(n * 1.1) * 0.4;
        at += (seconds + 2) * RATE;
    }
    return writeWav([all], RATE);
}
const sleeve = (...lengths: number[]) => ({ name: 'Disc 1', songs: lengths.map((seconds, n) => ({ title: `Song ${n}`, artist: 'Lea', seconds })) });
const state = () => useSide.getState();
const titles = () => state().songs.map(({ title }) => title);
const artists = () => state().songs.map(({ artist }) => artist);

beforeEach(async () => {
    folder.paths = [];
    folder.fails = '';
    // Each its own length, or what was made of the one before is there again.
    await openSide(async () => [record([60, 80, 50 + Math.floor(Math.random() * RATE) / RATE])]);
    expect(state().songs).toHaveLength(3);
});
afterEach(() => state().close());

describe('a side in the hand', () => {
    it('goes back one thing at a time, and on again', () => {
        laySleeve('Fog', [sleeve(60, 80, 50)]);
        for (const title of ['N', 'Na']) callSong(0, { title });
        undoStep();
        expect(titles()).toEqual(['Song 0', 'Song 1', 'Song 2']);
        // Typed again in the same field: the sleeve stays.
        callSong(0, { title: 'X' });
        undoStep();
        expect(titles()).toEqual(['Song 0', 'Song 1', 'Song 2']);
        redoStep();
        expect(titles()[0]).toBe('X');
        joinSong(1);
        undoStep();
        undoStep();
        undoStep();
        expect(titles()).toEqual(['', '', '']);
        undoStep();
        expect(titles()).toEqual(['', '', '']);
    });

    it('has one artist until another one is named', () => {
        for (const artist of ['M', 'Mo', 'Moby']) callSong(0, { artist });
        expect(artists()).toEqual(['Moby', 'Moby', 'Moby']);
        for (const artist of ['Mob', 'Mo', 'Mona']) callSong(1, { artist });
        expect(artists()).toEqual(['Moby', 'Mona', 'Moby']);
        callSong(0, { artist: 'Lea' });
        expect(artists()).toEqual(['Lea', 'Mona', 'Lea']);
    });

    it('is found among all the songs of a CD', () => {
        laySleeve('Fog', [sleeve(100, 200, 60, 80, 56, 130, 95)]);
        expect(titles().slice(0, 2)).toEqual(['Song 2', 'Song 3']);
        expect(state()).toMatchObject({ first: 2 });
        expect(state().songs).toHaveLength(3);
    });

    it('is as it was left when it is opened again, and another one is not', async () => {
        const mine = record([70, 60]);
        await openSide(async () => [mine]);
        callSong(0, { title: 'Nacht' });
        state().close();
        await openSide(async () => [record([61, 71])]);
        expect(titles()).toEqual(['', '']);
        await openSide(async () => [mine]);
        expect(titles()).toEqual(['Nacht', '']);
    });

    it('is written once, however often it is asked for', async () => {
        callSong(1, { title: 'Nacht' });
        folder.fails = 'Song 3';
        await expect(keepSide()).rejects.toThrow('full');
        expect(state().keeping).toBeNull();
        folder.fails = '';
        expect(await keepSide()).toBe(true);
        expect(folder.paths).toEqual(['Song 1.wav', 'Nacht.wav', 'Song 3.wav']);
        // Closed meanwhile, it is written to its end, and what is open by then stays open.
        folder.paths = [];
        const keeping = keepSide();
        expect(await keepSide()).toBe(false);
        await openSide(async () => [record([75, 65])]);
        expect(await keeping).toBe(false);
        expect(folder.paths).toHaveLength(3);
        expect(state()).toMatchObject({ open: true, keeping: null });
    });
});
