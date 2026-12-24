/**
 * The library and the MIDI controls against a real engine: `blobs` lists what
 * the patch names and what is beside it, `keep` adds a sample no input names,
 * a row dropped on the canvas is an `audio.sample` that plays it, a device
 * plugged in is one step of undo, and a cable from its knob writes the map.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useLibraryStore } from '../../store/libraryStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { sha256Hex } from '../coreLive';
import { writeWav } from '../coreSamples';
import { addToLibrary, itemIdOf, libraryRows, constantOf, loadOnNode, syncCoreLibrary } from '../coreLibrary';
import { fetchBlob } from '../coreSamples';
import { placeSound } from '../dropFiles';
import { arriveLines } from '../deviceEdits';
import { emptyOverlay } from '../projection';
import type { Control } from '../../midi/devices';
import { NodeSocket } from './nodeSocket';
import { OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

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

describe.skipIf(SKIP)('the library and the controls on a served patch', () => {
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
        // It can be heard all the same, by asking for what is kept and not only for what is used.
        expect(await fetchBlob(session, padHash)).toBeNull();
        expect(await fetchBlob(session, padHash, true)).toEqual(pad);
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
        const id = await placeSound(binding, constantOf(pad), { x: 400, y: 300 }, null);
        expect(id).toBeTruthy();
        await binding.idle();
        expect(text()).toContain(`node ${id} audio.sample sample=blob:${pad.blob.hash}:pad.wav`);
        expect(useHistoryStore.getState().cursor).toBe(before + 1);
        // Loading the kick on the new node sets its sample input.
        const kickRow = libraryRows(list, items, 'kick', null)[0]!;
        expect(await loadOnNode(binding, id!, 'sample', kickRow)).toBe(true);
        await binding.idle();
        expect(text()).toContain(`set ${id}.sample blob:${kickHash}:kick.wav`);
        // Now the patch names the pad no more, but it is still the project's.
        const after = (await session.blobs())!;
        expect(after.find((blob) => blob.hash === pad.blob.hash)?.readers).toEqual([]);
    });

    it('puts a device in the patch as one step of undo, and a cable from its knob brings the range of what it turns', async () => {
        const before = useHistoryStore.getState().cursor;
        const controls: Control[] = [['knob', '1', '74'], ['fader', '1', '82'], ['pad', '1', 'n36@10'], ['keys', '', 'keys48-72']];
        // The plain `midi.in` that hears whatever there is becomes the device.
        const answer = await binding.applyEdit((model, reserved) => arriveLines(model, emptyOverlay(), 'Minilab3 MIDI', { name: 'MiniLab 3', height: 50, controls }, new Set(), reserved)!.lines, 'Plug in', { together: true });
        expect(answer.reasons).toEqual([]);
        expect(text()).toContain('set m.name "Minilab3 MIDI"');
        expect(useHistoryStore.getState().cursor).toBe(before + 1);
        const id = (await binding.addKind('audio.distortion', { x: 0, y: 0 }))!;
        await binding.idle();
        useGraphStore.getState().addConnection('m', 'k1', id, 'level');
        await binding.idle();
        expect(session.patch.wires.get(`${id}.level`)).toBe('m.k1');
        expect(session.patch.nodes.get('m')!.sets.get('map')).toBe('"k1=74:0..2~0.3"');
        // One undo takes the cable and the range away.
        useGraphStore.getState().undo();
        await binding.idle();
        expect(session.patch.nodes.get('m')!.sets.get('map')).toBe('"k1=74"');
    });
});
