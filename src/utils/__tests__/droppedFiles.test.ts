/** What a drag let go (`droppedFiles.ts`): files as they are, folders as the files in them. */

import { expect, it } from 'vitest';
import { carriesFiles, droppedFiles, droppedFolders, heldSounds, holdSounds, looseFiles } from '../droppedFiles';

type Tree = { [name: string]: Tree | File };
const isFile = (tree: Tree | File): tree is File => tree instanceof File;

/** An entry as a browser gives it: a folder is read two at a time. */
function entry(name: string, tree: Tree | File): FileSystemEntry {
    if (isFile(tree)) return { name, isFile: true, isDirectory: false, file: (done: (file: File) => void) => done(tree) } as unknown as FileSystemEntry;
    return { name, isFile: false, isDirectory: true, createReader() {
        const left = Object.entries(tree).map(([child, inside]) => entry(child, inside));
        return { readEntries: (done: (part: FileSystemEntry[]) => void) => done(left.splice(0, 2)) };
    } } as unknown as FileSystemEntry;
}
const transfer = (tree: Tree) => ({
    types: ['Files'],
    files: Object.entries(tree).map(([name, one]) => (isFile(one) ? one : new File([], name))),
    items: Object.entries(tree).map(([name, one]) => ({ webkitGetAsEntry: () => entry(name, one) })),
}) as unknown as DataTransfer;
const file = (name: string) => new File(['x'], name);

it('gives every file in a folder at its path, however many and deep, without the hidden ones', async () => {
    const found = await droppedFiles(transfer({
        'kick.wav': file('kick.wav'),
        Song: { 'Song.oj': file('Song.oj'), '.DS_Store': file('.DS_Store'), 'Song.oj.layout': file('Song.oj.layout'), 'Song.oj.blobs': { abc: file('abc') } },
    }));
    expect(found.map(({ path }) => path)).toEqual(['kick.wav', '0/Song/Song.oj', '0/Song/Song.oj.layout', '0/Song/Song.oj.blobs/abc']);
});

it('keeps two folders of one name apart', async () => {
    const song = (word: string) => ({ webkitGetAsEntry: () => entry('Song', { 'Song.oj': new File([word], 'Song.oj') }) });
    const found = await droppedFiles({ types: ['Files'], files: [], items: [song('one'), song('two')] } as unknown as DataTransfer);
    expect(new Set(found.map(({ path }) => path)).size).toBe(2);
});

it('leaves out a file that cannot be read, and keeps the rest', async () => {
    const gone = { name: 'gone.wav', isFile: true, isDirectory: false, file: (_: unknown, failed: () => void) => failed() };
    const folder = { name: 'Sounds', isFile: false, isDirectory: true, createReader() {
        const parts = [[gone, entry('kick.wav', file('kick.wav'))], []];
        return { readEntries: (done: (part: unknown[]) => void) => done(parts.shift()!) };
    } };
    const found = await droppedFiles({ types: ['Files'], files: [], items: [{ webkitGetAsEntry: () => folder }] } as unknown as DataTransfer);
    expect(found.map(({ path }) => path)).toEqual(['0/Sounds/kick.wav']);
});

it('takes the files as they are where the browser tells of no entries', async () => {
    const kick = file('kick.wav');
    expect(await droppedFiles({ types: ['Files'], files: [kick] } as unknown as DataTransfer)).toEqual([{ path: 'kick.wav', file: kick }]);
});

it('hands the folders over by themselves, with the browser\'s hold on each where it gives one', async () => {
    const drop = transfer({ 'kick.wav': file('kick.wav'), Samples: { 'hat.wav': file('hat.wav') } });
    const handle = { kind: 'directory', name: 'Samples' };
    Object.assign([...drop.items][1]!, { getAsFileSystemHandle: async () => handle });
    expect(looseFiles(drop).map(({ path }) => path)).toEqual(['kick.wav']);
    const [folder, ...others] = droppedFolders(drop);
    expect(others).toEqual([]);
    expect(await folder!.handle()).toBe(handle as never);
    expect((await folder!.files()).map(({ path }) => path)).toEqual(['0/Samples/hat.wav']);
});

it('takes the sounds held from the shelf as files, read once they are let go', async () => {
    const data = new Map<string, string>();
    const held = { files: [], items: [], get types() { return [...data.keys()]; }, setData: (type: string, words: string) => data.set(type, words) } as unknown as DataTransfer;
    let read = 0;
    const kick = async () => { read++; return file('kick.wav'); };
    holdSounds(held, [{ name: 'Kick', file: kick }, { name: 'Gone', file: () => Promise.reject(new Error('Not there')) }]);
    expect(carriesFiles(held)).toBe(true);
    expect(heldSounds(held).map(({ name }) => name)).toEqual(['Kick', 'Gone']);
    expect(read).toBe(0);
    expect((await droppedFiles(held)).map((one) => [one.path, one.file.name])).toEqual([['Kick', 'kick.wav']]);
    // A drag that is not the shelf's knows nothing of them.
    expect(heldSounds(transfer({}))).toEqual([]);
});
