/**
 * The person's folders (`folderStore.ts`) over the ways a page reads one
 * (`folderSource.ts`): listed, kept, looked through again, asked for again.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const kept = vi.hoisted(() => new Map<string, unknown>());
vi.mock('idb-keyval', () => ({
    createStore: () => ({}),
    get: async (key: string) => kept.get(key),
    getMany: async (all: string[]) => all.map((key) => kept.get(key)),
    keys: async () => [...kept.keys()],
    set: async (key: string, value: unknown) => void kept.set(key, value),
    update: async (key: string, next: (was: unknown) => unknown) => void kept.set(key, next(kept.get(key))),
    delMany: async (all: string[]) => all.forEach((key) => kept.delete(key)),
}));

import { useHistoryStore } from '../../store/historyStore';
import { recordLibraryEdit } from '../../store/libraryVerbs';
import { addToFolder, fileNameOf, fileOfSound, idOfFolder, keepLooking, keepWave, lookThrough, movedTo, putFolder, soundId, takeFolderOff, useFolderStore } from '../../store/folderStore';
import { listenToFolders } from '../waves';
import { pickFolder, takeFolder, type Listed, type Picked } from '../folderSource';

type Tree = { [name: string]: Tree | string };
/** A folder as Chrome hands one over. `allowed` is what the person said when asked. */
class Dir {
    readonly kind = 'directory';
    allowed: PermissionState = 'granted';
    answer: PermissionState = 'granted';
    asked: string[] = [];
    read: string[] = [];
    away = false;
    full = false;
    name: string;
    tree: Tree;
    constructor(name: string, tree: Tree) { this.name = name; this.tree = tree; }
    async queryPermission({ mode }: { mode: string }) { return mode === 'readwrite' && !this.asked.includes(mode) ? 'prompt' as const : this.allowed; }
    async requestPermission({ mode }: { mode: string }) { this.asked.push(mode); return this.allowed = this.answer; }
    async isSameEntry(other: unknown) { return other === this; }
    async *values() {
        if (this.away) throw new DOMException('gone', 'NotFoundError');
        for (const name of Object.keys(this.tree)) yield typeof this.tree[name] === 'string' ? this.file(name) : this.dir(name);
    }
    private dir(name: string) {
        const under = new Dir(name, this.tree[name] as Tree);
        under.read = this.read;
        return under;
    }
    private file(name: string) {
        return { kind: 'file', name, getFile: async () => { this.read.push(name); return new File([this.tree[name] as string], name, { lastModified: 5 }); },
            createWritable: async () => ({
                write: async (bytes: Uint8Array) => {
                    if (this.full) throw new DOMException('full', 'QuotaExceededError');
                    this.tree[name] = new TextDecoder().decode(bytes);
                },
                close: async () => undefined,
                abort: async () => undefined,
            }) };
    }
    async getDirectoryHandle(name: string) { if (typeof this.tree[name] !== 'object') throw new DOMException('gone', 'NotFoundError'); return this.dir(name); }
    async removeEntry(name: string) { delete this.tree[name]; }
    async getFileHandle(name: string, { create = false } = {}) {
        if (create) this.tree[name] ??= '';
        if (typeof this.tree[name] !== 'string') throw new DOMException('gone', 'NotFoundError');
        return this.file(name);
    }
}
const picked = (dir: Dir): Picked => ({ name: dir.name, place: { handle: dir as unknown as FileSystemDirectoryHandle } });
async function add(folder: Picked) {
    const id = await idOfFolder(folder);
    recordLibraryEdit('Add folder', () => putFolder(id, folder));
    await lookThrough(id);
    return id;
}
const paths = (id: string) => useFolderStore.getState().folders[id]!.sounds.map(({ path }) => path).sort();
const settled = () => new Promise((done) => setTimeout(done, 10));

beforeEach(() => {
    useFolderStore.setState({ folders: {}, said: {} });
    useHistoryStore.getState().clear();
    kept.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});
afterEach(() => {
    vi.restoreAllMocks();
    delete (window as { __TAURI__?: unknown }).__TAURI__;
    delete window.showDirectoryPicker;
});

const tree = (): Tree => ({ 'Song.flac': 'song', 'notes.txt': 'no', '.DS_Store': 'no', Drums: { 'Kick.wav': 'kick', Hats: { 'Hat.wav': 'hat' } }, __MACOSX: { 'Kick.wav': 'no' } });

it('names a file as every disk takes it', () => {
    expect(['AC/DC - T.N.T..wav', '...wav', ' Vol. 2 .flac', 'a\nb.mp3'].map(fileNameOf)).toEqual(['AC-DC - T.N.T.wav', 'Sound.wav', 'Vol. 2.flac', 'a-b.mp3']);
    const long = fileNameOf(`${'ö'.repeat(300)}.wav`);
    expect(long).toBe(`${'ö'.repeat(100)}.wav`);
    expect(fileNameOf(`x${'ö'.repeat(300)}.wav`)).toBe(`x${'ö'.repeat(99)}.wav`);
});

describe('a folder the browser hands over', () => {
    it('is listed without a copy, kept, and looked through again without reading what it knows', async () => {
        const dir = new Dir('Samples', tree());
        const id = await add(picked(dir));
        expect(paths(id)).toEqual(['Drums/Hats/Hat.wav', 'Drums/Kick.wav', 'Song.flac']);
        expect(useFolderStore.getState().folders[id]!.sounds.find(({ path }) => path === 'Song.flac')).toMatchObject({ size: 4, modified: 5 });
        await settled();
        expect(kept.get(`folder:${id}`)).toMatchObject({ name: 'Samples', sounds: [{}, {}, {}] });
        dir.read.length = 0;
        (dir.tree.Drums as Tree)['New.wav'] = 'new';
        delete dir.tree['Song.flac'];
        await lookThrough(id);
        expect(paths(id)).toEqual(['Drums/Hats/Hat.wav', 'Drums/Kick.wav', 'Drums/New.wav']);
        expect(dir.read[0]).toBe('New.wav');
        expect(new Set(dir.read).size).toBe(1);
    });

    it('stays as it was while its disk is away or the browser wants to be asked, and a press asks', async () => {
        const dir = new Dir('Samples', tree());
        const id = await add(picked(dir));
        await settled();
        dir.away = true;
        await lookThrough(id);
        expect(paths(id)).toHaveLength(3);
        dir.away = false;
        dir.allowed = 'prompt';
        dir.tree['More.wav'] = 'more';
        await lookThrough(id);
        expect(paths(id)).toHaveLength(3);
        await expect(fileOfSound(id, 'Song.flac', false)).rejects.toThrow();
        expect(dir.asked).toEqual([]);
        expect(await (await fileOfSound(id, 'Song.flac')).text()).toBe('song');
        expect(dir.asked).toEqual(['read']);
        await lookThrough(id);
        expect(paths(id)).toHaveLength(4);
        dir.allowed = 'prompt';
        dir.answer = 'denied';
        await expect(fileOfSound(id, 'Song.flac')).rejects.toThrow('Not allowed');
        dir.allowed = 'granted';
        await expect(fileOfSound(id, 'Drums/None.wav')).rejects.toThrow('Not there');
    });

    it('keeps what was said of a file that was moved, or taken off and brought back', async () => {
        const dir = new Dir('Samples', tree());
        const id = await add(picked(dir));
        const said = { more: ['dark'], less: [] };
        useFolderStore.setState({ said: { [soundId(id, 'Drums/Kick.wav')]: said } });
        dir.tree.Kicks = { 'Kick.wav': 'kick' };
        delete (dir.tree.Drums as Tree)['Kick.wav'];
        await lookThrough(id);
        expect(useFolderStore.getState().said).toEqual({ [soundId(id, 'Kicks/Kick.wav')]: said });

        recordLibraryEdit('Remove folder', () => takeFolderOff(id));
        expect(paths(id)).toEqual([]);
        // The same folder picked again is the same one.
        expect(await idOfFolder(picked(dir))).toBe(id);
        useHistoryStore.getState().undo();
        await lookThrough(id);
        expect(paths(id)).toHaveLength(3);
        // Undo again takes back that it was added.
        useHistoryStore.getState().undo();
        expect(useFolderStore.getState().folders[id]).toMatchObject({ off: true });
        useHistoryStore.getState().redo();
        await lookThrough(id);
        expect(paths(id)).toHaveLength(3);
        expect(await idOfFolder(picked(new Dir('Samples', {})))).not.toBe(id);
    });

    it('keeps what was said of a file that is copied first and deleted later, or the other way round', async () => {
        const dir = new Dir('Samples', tree());
        const id = await add(picked(dir));
        const said = { more: ['dark'], less: [] };
        useFolderStore.setState({ said: { [soundId(id, 'Drums/Kick.wav')]: said } });
        dir.tree.Kicks = { 'Kick.wav': 'kick' };
        await lookThrough(id);
        expect(useFolderStore.getState().said).toEqual({ [soundId(id, 'Drums/Kick.wav')]: said });
        delete (dir.tree.Drums as Tree)['Kick.wav'];
        await lookThrough(id);
        expect(useFolderStore.getState().said).toEqual({ [soundId(id, 'Kicks/Kick.wav')]: said });
        delete dir.tree.Kicks;
        await lookThrough(id);
        dir.tree['Kick.wav'] = 'kick';
        await lookThrough(id);
        expect(useFolderStore.getState().said).toEqual({ [soundId(id, 'Kick.wav')]: said });

        // Nothing changed: nothing is written, which may lie in that folder itself.
        await settled();
        const { folders } = useFolderStore.getState();
        await lookThrough(id);
        expect(useFolderStore.getState().folders).toBe(folders);
    });

    it('keeps what is said of one sound beside what another tab said of others', async () => {
        const id = await add(picked(new Dir('Samples', tree())));
        const [kick, song] = [soundId(id, 'Drums/Kick.wav'), soundId(id, 'Song.flac')];
        const [here, there] = [{ more: ['dark'] }, { name: 'Theirs' }];
        useFolderStore.setState({ said: { [kick]: here } });
        kept.set('said', { ...kept.get('said') as object, [song]: there });
        useFolderStore.setState({ said: { [kick]: { more: ['dark', 'long'] } } });
        expect(kept.get('said')).toEqual({ [kick]: { more: ['dark', 'long'] }, [song]: there });
        useFolderStore.setState({ said: {} });
        expect(kept.get('said')).toEqual({ [song]: there });
    });

    it('takes a sound of the project under a name that is free, once the person allows it', async () => {
        const dir = new Dir('Samples', { 'Take.wav': 'old' });
        const id = await add(picked(dir));
        await addToFolder(id, 'Take.wav', new TextEncoder().encode('new'));
        await addToFolder(id, '../a/b.wav', new TextEncoder().encode('x'));
        expect(dir.asked).toEqual(['readwrite']);
        expect(dir.tree).toEqual({ 'Take.wav': 'old', 'Take 2.wav': 'new', '-a-b.wav': 'x' });
        expect(paths(id)).toEqual(['-a-b.wav', 'Take 2.wav', 'Take.wav']);
    });

    it('gives two sounds saved at once a file each, and leaves none behind that could not be written', async () => {
        const dir = new Dir('Samples', {});
        const id = await add(picked(dir));
        const save = (words: string) => addToFolder(id, 'Take.wav', new TextEncoder().encode(words));
        await Promise.all([save('one'), save('two')]);
        expect(dir.tree).toEqual({ 'Take.wav': 'one', 'Take 2.wav': 'two' });
        dir.full = true;
        await expect(save('three')).rejects.toThrow('full');
        expect(Object.keys(dir.tree)).toEqual(['Take.wav', 'Take 2.wav']);
        // The next one is not held up by it.
        dir.full = false;
        await save('four');
        expect(dir.tree['Take 3.wav']).toBe('four');
    });

    it('lets go of the pictures of a folder that is taken off', async () => {
        const id = await add(picked(new Dir('Samples', { 'Kick.wav': 'kick' })));
        keepWave(useFolderStore.getState().folders[id]!.sounds[0]!, Uint8Array.of(1));
        expect([...kept.keys()].some((key) => key.startsWith('wave:'))).toBe(true);
        takeFolderOff(id);
        expect([...kept.keys()].some((key) => key.startsWith('wave:'))).toBe(false);
    });
});

it('lists a folder again when something changes in it, and reads anew what did', async () => {
    let changed: (records: Array<{ relativePathComponents: string[] }>) => void = () => undefined;
    const left = vi.fn();
    vi.stubGlobal('FileSystemObserver', class {
        constructor(told: typeof changed) { changed = told; }
        observe = async () => undefined;
        disconnect = left;
    });
    const dir = new Dir('Samples', tree());
    const id = await add(picked(dir));
    await settled();
    vi.useFakeTimers();
    try {
        dir.tree['Song.flac'] = 'a longer song';
        (dir.tree.Drums as Tree)['New.wav'] = 'new';
        changed([{ relativePathComponents: ['Song.flac'] }, { relativePathComponents: ['Drums', 'New.wav'] }]);
        await vi.advanceTimersByTimeAsync(500);
        expect(paths(id)).toHaveLength(3);
        // It goes on changing: it is listed in between all the same.
        for (let n = 0; n < 12; n++) {
            changed([{ relativePathComponents: ['Song.flac'] }]);
            await vi.advanceTimersByTimeAsync(400);
        }
        expect(paths(id)).toEqual(['Drums/Hats/Hat.wav', 'Drums/Kick.wav', 'Drums/New.wav', 'Song.flac']);
        expect(useFolderStore.getState().folders[id]!.sounds.find(({ path }) => path === 'Song.flac')).toMatchObject({ size: 13 });
    } finally {
        vi.useRealTimers();
    }
    takeFolderOff(id);
    await settled();
    expect(left).toHaveBeenCalledOnce();
    vi.unstubAllGlobals();
});

it('has the app listen to a song that comes into a folder, and keeps what its file says', async () => {
    let tell: (event: { payload: string }) => void = () => undefined;
    const files = [{ path: 'Old.mp3', size: 9, modified: 1 }];
    const asked: string[] = [];
    // A FLAC of a minute and a half that says its key.
    const words = new TextEncoder().encode('INITIALKEY=8A');
    const song = new Uint8Array(200);
    song.set(new TextEncoder().encode('fLaC'));
    song.set([0, 0, 0, 34], 4);
    new DataView(song.buffer).setBigUint64(18, (44_100n << 44n) | (1n << 41n) | (15n << 36n) | (44_100n * 90n));
    song.set([0x84, 0, 0, 12 + words.length], 42);
    song.set([0, 0, 0, 0, 1, 0, 0, 0, words.length, 0, 0, 0, ...words], 46);
    const invoke = vi.fn(async (command: string, args?: unknown) => {
        const { path = '', from = 0, to = 0 } = (args ?? {}) as { path?: string; from?: number; to?: number };
        if (command === 'folder_hear') asked.push(path);
        if (command === 'folder_list') return [...files];
        if (command === 'folder_read') return song.slice(from, to).buffer;
        return command === 'folder_hear' ? { seconds: 90, bpm: 127.96, key: 'C' } : null;
    });
    Object.assign(window, { __TAURI__: { core: { invoke }, event: { listen: async (_: string, handler: typeof tell) => { tell = handler; return () => undefined; } } } });
    const id = await add({ name: 'Music', place: { app: 'app-2' } });
    await settled();
    expect(asked).toEqual([]);
    files.push({ path: 'New.flac', size: song.length, modified: 2 });
    tell({ payload: 'another' });
    tell({ payload: 'app-2' });
    await vi.waitFor(() => expect(useFolderStore.getState().folders[id]!.sounds.find(({ path }) => path === 'New.flac')).toMatchObject({ seconds: 90, bpm: 128, key: 'Am' }), 3000);
    expect(asked).toEqual(['New.flac']);
});

it('knows every sound of the app’s folders before anybody looks, each file once, and sees new ones by itself', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const files = [{ path: 'Hit.wav', size: 9, modified: 1 }, { path: 'Song.wav', size: 9, modified: 2 }];
    const asked: string[] = [];
    const invoke = vi.fn(async (command: string, args?: unknown) => {
        const { path = '' } = (args ?? {}) as { path?: string };
        if (command === 'folder_list') return [...files];
        if (command === 'folder_read') return new Uint8Array(9).buffer;
        if (command !== 'folder_hear') return null;
        asked.push(path);
        return path === 'Hit.wav' ? { seconds: 1, bpm: 90, key: 'C', peaks: [9, 5] } : { seconds: 90, bpm: 127.96, key: 'Am', peaks: [200, 100] };
    });
    Object.assign(window, { __TAURI__: { core: { invoke }, event: { listen: async () => () => undefined } } });
    const leave = listenToFolders();
    const id = await add({ name: 'Music', place: { app: 'app-3' } });
    const end = keepLooking();
    await vi.advanceTimersByTimeAsync(6000);
    const sounds = () => Object.fromEntries(useFolderStore.getState().folders[id]!.sounds.map((sound) => [sound.path, sound]));
    // A hit has a length, and no tempo to go by.
    expect(sounds()['Hit.wav']).toMatchObject({ heard: true, seconds: 1 });
    expect(sounds()['Hit.wav']!.bpm).toBeUndefined();
    expect(sounds()['Song.wav']).toMatchObject({ heard: true, bpm: 128, key: 'Am' });
    expect(asked).toEqual(['Song.wav', 'Hit.wav']);
    expect([...kept.keys()].filter((key) => key.startsWith('wave:'))).toHaveLength(2);
    // Nobody says that something came: it is seen by looking.
    files.push({ path: 'Later.wav', size: 9, modified: 3 });
    await vi.advanceTimersByTimeAsync(12_000);
    expect(sounds()['Later.wav']).toMatchObject({ heard: true });
    expect(asked).toEqual(['Song.wav', 'Hit.wav', 'Later.wav']);
    end();
    leave();
    vi.useRealTimers();
});

it('follows a moved file only when one alone can be it', () => {
    const file = (path: string, size = 1): Listed => ({ path, size, modified: 0 });
    expect([...movedTo([file('a/x.wav')], [file('b/x.wav'), file('b/y.wav')])]).toEqual([['a/x.wav', 'b/x.wav']]);
    expect(movedTo([file('a/x.wav')], [file('b/x.wav', 2)]).size).toBe(0);
    expect(movedTo([file('a/x.wav')], [file('b/x.wav'), file('c/x.wav')]).size).toBe(0);
    expect(movedTo([file('a/x.wav'), file('d/x.wav')], [file('b/x.wav')]).size).toBe(0);
});

it('asks for a folder again in a later visit, where the browser keeps none', async () => {
    const dropped = (words: string) => takeFolder({ name: 'Loops', handle: async () => null, files: async () => [{ path: '0/Loops/Tops/Top.wav', file: new File([words], 'Top.wav') }, { path: '0/Loops/read.me', file: new File([], 'read.me') }] });
    const id = await add(await dropped('one'));
    expect(paths(id)).toEqual(['Tops/Top.wav']);
    expect(await (await fileOfSound(id, 'Tops/Top.wav')).text()).toBe('one');
    // A later visit: the files are gone, the list is not.
    useFolderStore.setState({ folders: { [id]: { ...useFolderStore.getState().folders[id]!, place: { files: 'before' } } } });
    await lookThrough(id);
    expect(paths(id)).toEqual(['Tops/Top.wav']);

    const input = document.createElement('input');
    const made = vi.spyOn(document, 'createElement').mockReturnValue(input);
    vi.spyOn(input, 'click').mockImplementation(() => input.dispatchEvent(new Event('cancel')));
    await expect(fileOfSound(id, 'Tops/Top.wav')).rejects.toThrow('Choose Loops again');
    const file = Object.defineProperty(new File(['again'], 'Top.wav'), 'webkitRelativePath', { value: 'Loops/Tops/Top.wav' });
    Object.defineProperty(input, 'files', { value: [file] });
    vi.mocked(input.click).mockImplementation(() => input.dispatchEvent(new Event('change')));
    expect(await (await fileOfSound(id, 'Tops/Top.wav')).text()).toBe('again');
    made.mockRestore();
    // Dropped again it is the same one.
    expect(await idOfFolder(await dropped('two'))).toBe(id);
});

it('reads through the app, in pieces, and never names a place itself', async () => {
    const asked: Array<[string, unknown]> = [];
    const song = new Uint8Array(9 * 1024 ** 2).fill(7);
    const invoke = vi.fn(async (command: string, args?: unknown) => {
        asked.push([command, args]);
        if (command === 'folder_pick') return { id: 'app-1', name: 'Music' };
        if (command === 'folder_list') return [{ path: 'Song.wav', size: song.length, modified: 3 }];
        const { from, to } = args as { from: number; to: number };
        return command === 'folder_read' ? song.slice(from, to).buffer : 'Take.wav';
    });
    Object.assign(window, { __TAURI__: { core: { invoke }, event: { listen: async () => () => undefined } } });
    const music = (await pickFolder())!;
    expect(music).toEqual({ name: 'Music', place: { app: 'app-1' } });
    const id = await add(music);
    await settled();
    // What the file says of itself takes a small part of it.
    expect(asked.filter(([command]) => command === 'folder_read').every(([, args]) => (args as { to: number }).to < 100_000)).toBe(true);
    asked.length = 0;
    const file = await fileOfSound(id, 'Song.wav');
    expect([file.name, file.size, file.lastModified]).toEqual(['Song.wav', song.length, 3]);
    expect(asked).toHaveLength(2);
    await addToFolder(id, 'Take.wav', Uint8Array.of(1, 2));
    const sent = asked.find(([command]) => command === 'folder_add')![1] as Uint8Array;
    expect(new TextDecoder().decode(sent.slice(0, -2))).toBe('{"id":"app-1","name":"Take.wav"}\n');
    expect([...sent.slice(-2)]).toEqual([1, 2]);
});
