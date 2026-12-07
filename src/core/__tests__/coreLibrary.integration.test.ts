/**
 * The library and the MIDI controls against a real engine: `blobs` lists what
 * the patch names and what is beside it, `keep` adds a sample no input names,
 * a row dropped on the canvas is an `audio.sample` that plays it, and `bind`
 * writes the next control into a `midi.in` map as one step of undo here.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useLibraryStore } from '../../store/libraryStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { sha256Hex } from '../coreLive';
import { writeWav } from '../coreSamples';
import { addToLibrary, dropOnCanvas, itemIdOf, libraryRows, constantOf, loadOnNode, sampleInputOf, syncCoreLibrary } from '../coreLibrary';
import { addMidiIn, chooseDevice, isMidiIn } from '../coreMidiDevices';
import { MINILAB3_MAP } from '../coreControllers';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
// The newest build: a release binary left from before must not stand in for the one just built.
const OJ = ['target/debug/oj', 'target/release/oj']
    .map((path) => join(CORE, path))
    .filter((path) => existsSync(path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(25);
    }
}

function tone(frames: number, hz: number): Uint8Array {
    const samples = new Float32Array(frames);
    for (let i = 0; i < frames; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * hz * i) / 48_000);
    return writeWav([samples], 48_000);
}

describe.skipIf(!OJ)('the library and the controls on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const kick = tone(4800, 110);
    const lost = tone(2400, 330);
    let kickHash = '';
    let lostHash = '';
    const text = () => readFileSync(patchFile, 'utf8');

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-library-'));
        patchFile = join(dir, 'lib.oj');
        kickHash = await sha256Hex(kick);
        lostHash = await sha256Hex(lost);
        // The kick's bytes are beside the patch; the other sample's are not.
        mkdirSync(`${patchFile}.blobs`);
        writeFileSync(join(`${patchFile}.blobs`, kickHash), kick);
        writeFileSync(patchFile, [
            `node s audio.sample sample=blob:${kickHash}:kick.wav`,
            `node t audio.sample sample=blob:${lostHash}:snare.wav`,
            'node m midi.in map="k1=74"',
            'node out audio.out',
            'wire s.audio -> out.audio',
            '',
        ].join('\n'));
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null'], {
            cwd: dir,
            stdio: 'ignore',
            // Another project's bytes in the shared folder are never listed.
            env: { ...process.env, OJ_BLOBS: join(dir, 'shared') },
        });
        const door = await until('the door', () => {
            const said = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return said.includes(' ') ? said : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        useHistoryStore.getState().clear();
        await session.connect();
        await binding.idle();
    }, 90_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('lists what the patch names, here or missing, and syncs it into the library items', async () => {
        const list = await session.blobs();
        expect(list).not.toBeNull();
        const byHash = new Map(list!.map((blob) => [blob.hash, blob]));
        expect(byHash.get(kickHash)).toEqual({ hash: kickHash, size: kick.length, where: 'here', name: 'kick.wav', readers: ['s.sample'] });
        expect(byHash.get(lostHash)).toEqual({ hash: lostHash, size: 0, where: 'missing', name: 'snare.wav', readers: ['t.sample'] });
        syncCoreLibrary(list!);
        const items = useLibraryStore.getState().items;
        expect(items[itemIdOf(kickHash)]).toMatchObject({ fileName: 'kick.wav', status: 'available', fileSize: kick.length });
        expect(items[itemIdOf(lostHash)]).toMatchObject({ fileName: 'snare.wav', status: 'missing' });
        // The missing one first: it wants a hand.
        expect(libraryRows(list!, items, '', null).map((row) => row.item.fileName)).toEqual(['snare.wav', 'kick.wav']);
    });

    it('keeps an added sound beside the patch without naming it, and lists it', async () => {
        const kept: string[] = [];
        const off = session.on('kept', (hash) => kept.push(hash));
        const pad = tone(1200, 660);
        const results = await addToLibrary(session, [new File([pad.slice()], 'pad.wav', { type: 'audio/wav' }), new File(['no'], 'notes.txt')]);
        const padHash = await sha256Hex(pad);
        expect(results).toEqual([{ file: 'pad.wav', hash: padHash }, { file: 'notes.txt', why: 'not a sound file' }]);
        await until('kept is told', () => kept.includes(padHash));
        off();
        expect(readFileSync(join(`${patchFile}.blobs`, padHash))).toEqual(Buffer.from(pad));
        // Nothing in the patch names it.
        expect(text()).not.toContain(padHash);
        const list = (await session.blobs())!;
        expect(list.find((blob) => blob.hash === padHash)).toEqual({ hash: padHash, size: pad.length, where: 'here', name: '', readers: [] });
        // The page keeps its name and length, since the patch gives none.
        syncCoreLibrary(list);
        expect(useLibraryStore.getState().items[itemIdOf(padHash)]).toMatchObject({ fileName: 'pad.wav', sampleRate: 48_000, channels: 1 });
        // A second keep of the same bytes is answered at once.
        expect((await session.keepBlob(padHash, pad)).lines.map((line) => line.head)).toContain('kept');
    });

    it('drops a row on the canvas as an audio.sample that plays it, and loads one on a node, one undo step each', async () => {
        const list = (await session.blobs())!;
        syncCoreLibrary(list);
        const items = useLibraryStore.getState().items;
        const pad = libraryRows(list, items, 'pad', null)[0]!;
        const before = useHistoryStore.getState().cursor;
        const id = await dropOnCanvas(binding, constantOf(pad), { x: 400, y: 300 });
        expect(id).toBeTruthy();
        await binding.idle();
        expect(text()).toContain(`node ${id} audio.sample sample=blob:${pad.blob.hash}:pad.wav`);
        expect(useHistoryStore.getState().cursor).toBe(before + 1);
        // Loading the kick on the new node sets its sample input.
        expect(sampleInputOf(binding, id!)).toBe('sample');
        const kickRow = libraryRows(list, items, 'kick', null)[0]!;
        expect(await loadOnNode(binding, id!, 'sample', kickRow)).toBe(true);
        await binding.idle();
        expect(text()).toContain(`set ${id}.sample blob:${kickHash}:kick.wav`);
        // Now the patch names the pad no more, but it is still the project's.
        const after = (await session.blobs())!;
        expect(after.find((blob) => blob.hash === pad.blob.hash)?.readers).toEqual([]);
    });

    it('binds the next control a midi.in hears into its map, as one step of undo', async () => {
        const bound: string[] = [];
        const off = session.on('bound', (ref, entry, undo) => bound.push(`${ref} ${entry} ${undo}`));
        expect(await binding.bindControl('m.p2')).toBe(true);
        const before = useHistoryStore.getState().cursor;
        // A key sent to the node is a key it hears.
        expect((await session.request('note m on 40 0.5')).ok).toBe(true);
        await until('bound', () => bound.length === 1);
        off();
        expect(bound[0]).toBe('m.p2 n40 set m.map "k1=74"');
        await until('the patch has it', () => text().includes('set m.map "k1=74 p2=n40"') || text().includes('map="k1=74 p2=n40"'));
        expect(useHistoryStore.getState().cursor).toBe(before + 1);
        expect(useHistoryStore.getState().entries[useHistoryStore.getState().cursor - 1]?.label).toBe('Bind control');
        useGraphStore.getState().undo();
        await binding.idle();
        await until('undone', () => !text().includes('p2=n40'));
        // Only a midi.in binds, and only an output a map gives.
        expect(await binding.bindControl('s.k1')).toBe(false);
        expect(await binding.bindControl('m.control')).toBe(false);
    });

    it('adds a MiniLab 3 heard by its name, and chooses another device for a node', async () => {
        const id = await addMidiIn(binding, 'Minilab3 MIDI', 'arturia-minilab-3', { x: 100, y: 100 });
        expect(id).toBeTruthy();
        await binding.idle();
        expect(text()).toContain(`node ${id} midi.in name="Minilab3 MIDI" map="${MINILAB3_MAP}"`);
        expect(await chooseDevice(binding, 'm', 'Launchkey', 'generic')).toBe(true);
        await binding.idle();
        expect(text()).toContain('set m.name "Launchkey"');
        // The MiniLab shows its twenty controls as outputs, the plain one only what its map gives.
        const outputs = (node: string) => useGraphStore.getState().nodes.get(node)!.ports.filter((p) => p.direction === 'output').map((p) => p.id);
        expect(outputs(id!)).toHaveLength(25);
        expect(outputs('m')).toEqual(['notes', 'bend', 'wheel', 'sustain', 'control', 'k1']);
    });

    it('chooses a device for a midi.in inside a group, and binds its controls there', async () => {
        expect((await session.request('group group.1 g m')).ok).toBe(true);
        await until('the inside is read', () => (isMidiIn(binding, 'g/m') ? true : undefined));
        const nodes = () => [...session.patch.nodes.keys()].sort();
        const before = nodes();
        const inner = () => readFileSync(join(dir, 'kinds', 'group.1', 'patch.oj'), 'utf8');
        // The node inside is changed, and no other node is added.
        expect(await chooseDevice(binding, 'g/m', 'Bravo', 'generic')).toBe(true);
        await binding.idle();
        expect(inner()).toContain('set m.name "Bravo"');
        expect(nodes()).toEqual(before);
        // Its controls bind inside the kind, as one step of undo here.
        const bound: string[] = [];
        const off = session.on('bound', (ref) => bound.push(ref));
        expect(await binding.bindControl('g/m.k2')).toBe(true);
        const cursor = useHistoryStore.getState().cursor;
        expect((await session.request('note g/m cc 21 1')).ok).toBe(true);
        await until('bound', () => (bound.length === 1 ? true : undefined));
        off();
        expect(bound).toEqual(['g/m.k2']);
        expect(inner()).toContain('k2=21');
        await until('the step of undo', () => (useHistoryStore.getState().cursor === cursor + 1 ? true : undefined));
        expect(useHistoryStore.getState().entries[cursor]?.label).toBe('Bind control');
        useGraphStore.getState().undo();
        await binding.idle();
        await until('undone', () => (inner().includes('k2=21') ? undefined : true));
    });
});
