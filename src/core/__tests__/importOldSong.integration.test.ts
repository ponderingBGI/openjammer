/**
 * An old song on a real engine.
 *
 * 1. `two-takes.workflow.json`, written by the old app's own code, is imported
 *    and written out as a core project: `<name>.oj`, its layout, its blobs and
 *    the song beside it, `<name>.oj.song`. `oj check` takes all of it, and a
 *    render plays the song: the keys' notes, and the vocal take where its clip
 *    is, as the old song did.
 * 2. The same import through the app's own path into a served patch: the song
 *    file holds the tracks and clips, the take's bytes reach the blob folder,
 *    one `Ctrl+Z` takes the patch, the layout and the song back, and redo
 *    brings them again.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import kindsJson from './fixtures/kinds.json';
import { TAKE_ASSET, TAKE_FRAMES } from './fixtures/old/songFixture';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { applyImport, importIntoCore, planImport } from '../coreImport';
import { readWav, writeWav } from '../coreSamples';
import { sha256Hex } from '../coreLive';
import { _resetCoreModeForTests } from '../coreSwitch';
import { importOldProject, type CoreImport, type ImportOptions } from '../importOld';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

const KINDS = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
const FILE = readFileSync(join(__dirname, 'fixtures/old/two-takes.workflow.json'), 'utf8');

/** The take: one second of a 330 Hz tone. */
function take(): Uint8Array {
    const samples = new Float32Array(TAKE_FRAMES);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 330 * i) / 48_000);
    return writeWav([samples], 48_000);
}
const sound: ImportOptions['sound'] = async (source) => (source.assetId === TAKE_ASSET ? { name: 'take-1.wav', bytes: take() } : null);

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(50);
    }
}

const oj = (args: string[], cwd: string) =>
    execFileSync(OJ!, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000, env: engineEnv({}) });

/** Write an import as a core project folder, its song beside it; returns the patch file. */
function writeProject(dir: string, name: string, made: CoreImport): string {
    const patch = join(dir, `${name}.oj`);
    writeFileSync(patch, `${made.patch.join('\n')}\n`);
    writeFileSync(`${patch}.layout`, `${made.layout.join('\n')}\n`);
    writeFileSync(`${patch}.song`, `${made.song.join('\n')}\n`);
    if (made.blobs.length) {
        mkdirSync(`${patch}.blobs`, { recursive: true });
        for (const blob of made.blobs) writeFileSync(join(`${patch}.blobs`, blob.hash), blob.bytes);
    }
    return patch;
}

/** The loudest sample between two times of a render, in seconds. */
function peakBetween(wav: string, from: number, to: number): number {
    const read = readWav(new Uint8Array(readFileSync(wav)));
    if (typeof read === 'string') throw new Error(read);
    let peak = 0;
    const end = Math.min(read.frames, Math.round(to * read.rate));
    for (let frame = Math.round(from * read.rate); frame < end; frame++) peak = Math.max(peak, Math.abs(read.at(frame)));
    return peak;
}

// 92 BPM, 960 ticks a beat: a tick is 60 / 92 / 960 s.
const at = (tick: number) => (tick * 60) / 92 / 960;

describe.skipIf(SKIP)('an old song as a core project', () => {
    let dir = '';
    let made: CoreImport;
    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-import-song-'));
        made = await importOldProject(FILE, KINDS, { sound });
    });
    afterAll(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('oj check takes the patch, its layout, its blob and its song', () => {
        const patch = writeProject(dir, 'two-takes', made);
        const said = oj(['check', patch], dir);
        expect(said).not.toMatch(/problem|error|note:/i);
        expect(said).toMatch(/two-takes\.oj\.song: ok \(2 tracks, 3 clips, 8 notes, 2 lanes\)/);
        // The take's bytes beside the patch are named (by the song): none missing, none left over.
        expect(oj(['blob', 'check', patch], dir)).not.toMatch(/missing|damaged|named by nothing/i);
    }, 300_000);

    it('a render plays the keys from the start and the take where its clip is', () => {
        const patch = writeProject(dir, 'played', made);
        // The import keeps the transport still until played; a render has no hands.
        oj(['op', patch, 'set', 'transport.autoplay', '1'], dir);
        const all = join(dir, 'all.wav');
        oj(['render', patch, '--seconds', '3.5', '--out', all], dir);
        expect(peakBetween(all, 0.05, at(2880))).toBeGreaterThan(0.01);

        // The keys unplayed: silence until the take's clip, its tone in it, silence after it.
        oj(['op', patch, 'unwire', 'epiano2.notes'], dir);
        const vox = join(dir, 'vox.wav');
        oj(['render', patch, '--seconds', '3.5', '--out', vox], dir);
        expect(peakBetween(vox, 0, at(2880) - 0.05)).toBeLessThan(0.001);
        expect(peakBetween(vox, at(2880) + 0.1, at(2880 + 1440) - 0.1)).toBeGreaterThan(0.05);
        expect(peakBetween(vox, at(2880 + 1440) + 0.05, 3.5)).toBeLessThan(0.001);
    }, 300_000);
});

describe.skipIf(SKIP)('two old tracks into one effect', () => {
    let dir = '';
    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), 'oj-import-bus-'));
    });
    afterAll(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    /** Two tracks of notes, each its own instrument, meeting in a reverb before the speaker. */
    const bus = (a: Record<string, unknown>, b: Record<string, unknown>) => JSON.stringify({
        version: '1.1.0', name: 'Bus', nodes: [], connections: [],
        arrangement: {
            name: 'Bus', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
            sources: Object.fromEntries(['a', 'b'].map((id) => [`src:midi:${id}`, { id: `src:midi:${id}`, kind: 'midi', name: id, lengthTick: 3840, notes: [{ id: `${id}.n0`, tick: 0, durTick: 3000, pitch: 60, vel: 110 }] }])),
            graph: {
                nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'b-voice', type: 'strings' }, { ref: 'verb', type: 'effect', data: { effectType: 'reverb' } }, { ref: 'out', type: 'speaker' }],
                connections: [{ from: 'a-voice', to: 'verb' }, { from: 'b-voice', to: 'verb' }, { from: 'verb', to: 'out' }],
            },
            tracks: ['a', 'b'].map((id) => ({ id, name: id, ref: `${id}-voice`, clips: [{ id: `${id}-c`, sourceId: `src:midi:${id}`, startTick: 0, lengthTick: 3840 }], ...(id === 'a' ? a : b) })),
        },
    });
    const render = async (name: string, a: Record<string, unknown>, b: Record<string, unknown>) => {
        const made = await importOldProject(bus(a, b), KINDS);
        const patch = writeProject(dir, name, made);
        expect(oj(['check', patch], dir)).not.toMatch(/problem|error|note:/i);
        oj(['op', patch, 'set', 'transport.autoplay', '1'], dir);
        const wav = join(dir, `${name}.wav`);
        oj(['render', patch, '--seconds', '1.5', '--out', wav], dir);
        return peakBetween(wav, 0.2, 1.4);
    };

    it('each track\'s mute and solo from the song silence its strip before the bus', async () => {
        expect(await render('open', {}, {})).toBeGreaterThan(0.01);
        expect(await render('muted', { mute: true }, { mute: true })).toBeLessThan(0.001);
        // b soloed and muted: a is not heard for the solo, b for its mute.
        expect(await render('solo', {}, { solo: true, mute: true })).toBeLessThan(0.001);
    }, 300_000);
});

describe.skipIf(SKIP)('two old tracks on one instrument', () => {
    let dir = '';
    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), 'oj-import-twin-'));
    });
    afterAll(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('the second track\'s notes are heard when the first is muted', async () => {
        const riff = (id: string, at: number) => ({ id: `src:midi:${id}`, kind: 'midi', name: id, lengthTick: 3840, notes: [{ id: `${id}.n0`, tick: at, durTick: 900, pitch: 60, vel: 110 }] });
        const file = JSON.stringify({
            version: '1.1.0', name: 'Twin', nodes: [], connections: [],
            arrangement: {
                name: 'Twin', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
                // a plays at the start, b in the second beat.
                sources: { 'src:midi:a': riff('a', 0), 'src:midi:b': riff('b', 960) },
                graph: { nodes: [{ ref: 'voice', type: 'keys' }, { ref: 'out', type: 'speaker' }], connections: [{ from: 'voice', to: 'out' }] },
                tracks: ['a', 'b'].map((id) => ({ id, name: id, ref: 'voice', ...(id === 'a' ? { mute: true } : {}), clips: [{ id: `${id}-c`, sourceId: `src:midi:${id}`, startTick: 0, lengthTick: 3840 }] })),
            },
        });
        const patch = writeProject(dir, 'twin', await importOldProject(file, KINDS));
        expect(oj(['check', patch], dir)).not.toMatch(/problem|error|note:/i);
        oj(['op', patch, 'set', 'transport.autoplay', '1'], dir);
        const wav = join(dir, 'twin.wav');
        oj(['render', patch, '--seconds', '1.2', '--out', wav], dir);
        // a is muted: nothing in the first beat; b's note in the second.
        expect(peakBetween(wav, 0.02, 0.45)).toBeLessThan(0.001);
        expect(peakBetween(wav, 0.55, 0.95)).toBeGreaterThan(0.01);
    }, 300_000);
});

describe.skipIf(SKIP)('an old speaker turned down, and a lane of the track\'s gain', () => {
    let dir = '';
    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), 'oj-import-speaker-'));
    });
    afterAll(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    /** One track of notes into the speaker at `volume`, its gain held at 0 dB by a lane. */
    const song = (volume: number) => JSON.stringify({
        version: '1.1.0', name: 'Speaker', nodes: [], connections: [],
        arrangement: {
            name: 'Speaker', schemaVersion: 2, tempoBpm: 120, ppq: 960, timeSignature: [4, 4],
            sources: { 'src:midi:a': { id: 'src:midi:a', kind: 'midi', name: 'a', lengthTick: 3840, notes: [{ id: 'a.n0', tick: 0, durTick: 3000, pitch: 60, vel: 110 }] } },
            graph: { nodes: [{ ref: 'a-voice', type: 'keys' }, { ref: 'out', type: 'speaker', data: { volume } }], connections: [{ from: 'a-voice', to: 'out' }] },
            tracks: [{ id: 'a', name: 'a', ref: 'a-voice', clips: [{ id: 'a-c', sourceId: 'src:midi:a', startTick: 0, lengthTick: 3840 }], automation: [{ id: 'a-fade', ref: 'a-voice:output:gain', param: 0, points: [{ tick: 0, value: 0 }] }] }],
        },
    });
    const render = async (name: string, volume: number) => {
        const patch = writeProject(dir, name, await importOldProject(song(volume), KINDS));
        expect(oj(['check', patch], dir)).not.toMatch(/problem|error|note:/i);
        oj(['op', patch, 'set', 'transport.autoplay', '1'], dir);
        const wav = join(dir, `${name}.wav`);
        oj(['render', patch, '--seconds', '1.5', '--out', wav], dir);
        return peakBetween(wav, 0.2, 1.4);
    };

    it('the lane does not lift the speaker\'s volume', async () => {
        const full = await render('full', 1);
        expect(full).toBeGreaterThan(0.01);
        // At half, half as loud (6 dB down), not the lane's 0 dB.
        expect((await render('half', 0.5)) / full).toBeCloseTo(0.5, 1);
        // At zero, silent.
        expect(await render('silent', 0)).toBeLessThan(0.001);
    }, 300_000);
});

describe.skipIf(SKIP)('an old song into a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const read = (file: string): CoreDoc => docFromLines(existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []);
    const patch = () => read(patchFile);
    const song = () => read(`${patchFile}.song`);
    const kinds = (doc: CoreDoc) => [...doc.nodes.values()].map((n) => n.kind);

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-import-song-served-'));
        patchFile = join(dir, 'set.oj');
        writeFileSync(patchFile, 'node osc audio.sine freq=220\nnode out audio.out\nwire osc.audio -> out.audio\n');
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore', env: engineEnv({}) });
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        }, 120_000);
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        useHistoryStore.getState().clear();
        await session.connect();
        await binding.idle();
    }, 180_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('the song file holds the import, its take is a blob, and one undo takes it all back', async () => {
        const made = await planImport(binding, FILE, async () => null, sound);
        const report = await applyImport(binding, made);
        await binding.idle();
        expect(report.refused).toEqual([]);
        expect(report.song?.tracks.map((t) => t.id)).toEqual(['keys', 'vox']);

        // The engine confirms the song: its file has the tracks, clips, notes and lanes.
        const written = await until('the song file with the import', () => (song().nodes.has('vox-take') ? song() : undefined));
        expect(kinds(written).filter((k) => k === 'track')).toHaveLength(2);
        expect(kinds(written).filter((k) => k === 'clip')).toHaveLength(3);
        expect(kinds(written).filter((k) => k === 'note')).toHaveLength(8);
        expect(kinds(written).filter((k) => k === 'automation')).toHaveLength(2);
        expect(written.nodes.get('verse')?.kind).toBe('location');
        // The take: its bytes in the blob folder, and the engine's own reading of them on its source.
        const hash = await sha256Hex(take());
        const source = [...written.nodes.values()].find((n) => n.kind === 'audio')!;
        expect(source.sets.get('sound')).toBe(`blob:${hash}:take-1.wav`);
        expect(source.sets.get('frames')).toBe(String(TAKE_FRAMES));
        expect(source.sets.get('peaks')).toBeDefined();
        await until('the take in the blob folder', () => (existsSync(join(`${patchFile}.blobs`, hash)) ? true : undefined));
        expect(await session.missingBlobs()).toEqual([]);
        // The patch: each track a timeline.track node, on the transport the import made.
        expect(patch().nodes.get('keys')?.kind).toBe('timeline.track');
        expect(patch().nodes.get('vox')?.kind).toBe('timeline.track');
        expect(patch().wires.get('keys.clock')).toBe('transport.beat');
        expect(patch().nodes.get('osc')?.kind).toBe('audio.sine');
        // The engine says the patch and its song are sound.
        expect(oj(['check', patchFile], dir)).not.toMatch(/problem|error|note:/i);

        // One step of undo: the patch, the layout and the song as they were.
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        await binding.idle();
        await until('the song emptied', () => (song().nodes.has('vox-take') ? undefined : true));
        expect([...patch().nodes.keys()].sort()).toEqual(['osc', 'out']);
        expect(kinds(song()).filter((k) => k !== 'song')).toEqual([]);

        // And redo brings all of it again, once: no second track nodes.
        useHistoryStore.getState().redo();
        await binding.idle();
        await until('the song back', () => (song().nodes.has('vox-take') ? true : undefined));
        expect(kinds(song()).filter((k) => k === 'track')).toHaveLength(2);
        expect([...patch().nodes.values()].filter((n) => n.kind === 'timeline.track')).toHaveLength(2);
        expect(patch().nodes.get('transport')?.kind).toBe('ctl.transport');
    }, 300_000);
});

describe.skipIf(SKIP)('an import while the engine keeps its sounds', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const read = (file: string): CoreDoc => docFromLines(existsSync(file) ? readFileSync(file, 'utf8').split('\n') : []);

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-import-song-keep-'));
        patchFile = join(dir, 'set.oj');
        writeFileSync(patchFile, 'node osc audio.sine freq=220\nnode out audio.out\nwire osc.audio -> out.audio\n');
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore', env: engineEnv({}) });
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        }, 120_000);
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        useHistoryStore.getState().clear();
        await session.connect();
        await binding.idle();
    }, 180_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    /** Take the import back, so the next test starts from the patch as it was. */
    const undoAll = async () => {
        while (useHistoryStore.getState().entries.length && useHistoryStore.getState().canUndo()) {
            useHistoryStore.getState().undo();
            await binding.idle();
        }
        useHistoryStore.getState().clear();
    };

    it('a node being added while the sounds are kept, not answered yet, keeps the id it claimed', async () => {
        const keep = session.keepBlob.bind(session);
        const edit = session.edit.bind(session);
        let release = () => {};
        const gate = new Promise<void>((resolve) => {
            release = resolve;
        });
        let held = false;
        // The engine's answer to the person's add is held back until the import is in the queue behind it.
        session.edit = (async (lines: readonly string[], ...rest: unknown[]) => {
            if (!held && lines.some((line) => /^node \S+ audio\.filter\b/.test(line))) {
                held = true;
                await gate;
            }
            return (edit as (...args: unknown[]) => unknown)(lines, ...rest);
        }) as typeof session.edit;
        let claimed = '';
        let once = true;
        session.keepBlob = async (hash, bytes, progress) => {
            if (once) {
                once = false;
                // The person adds a filter: its id is claimed now, its node made when the engine answers.
                const before = new Set(binding.claimed());
                void binding.addKind('audio.filter', { x: 0, y: 0 });
                claimed = [...binding.claimed()].find((id) => !before.has(id)) ?? '';
            }
            return keep(hash, bytes, progress);
        };
        try {
            const importing = importIntoCore(binding, FILE, async () => null, sound);
            // Once the import has claimed its own ids too, the person's add is answered.
            await until('the import in the queue', () => (binding.claimed().size > 1 ? true : undefined));
            release();
            const report = await importing;
            await binding.idle();
            // The import's old song has a filter too, planned under the same id.
            expect(claimed).toBe('filter');
            expect(report.refused).toEqual([]);
            // The person's filter is theirs, as they added it: the import's is another, and nothing of it is wired to theirs.
            const patch = read(patchFile);
            expect(patch.nodes.get('filter')).toEqual({ kind: 'audio.filter', sets: new Map() });
            expect([...patch.wires].filter(([target, source]) => target.startsWith('filter.') || source.startsWith('filter.'))).toEqual([]);
            expect([...patch.nodes.values()].filter((n) => n.kind === 'audio.filter')).toHaveLength(2);
        } finally {
            release();
            session.keepBlob = keep;
            session.edit = edit;
            await undoAll();
        }
    }, 300_000);

    it('a sound whose bytes the engine refuses is left out with its clips, and the rest comes', async () => {
        const keep = session.keepBlob.bind(session);
        session.keepBlob = async () => ({ ok: false, lines: [], reasons: ['the store is full'] });
        try {
            const made = await planImport(binding, FILE, async () => null, sound);
            const report = await applyImport(binding, made);
            await binding.idle();
            expect(report.refused).toEqual([{ line: 'the bytes of take-1.wav', why: 'the store is full' }]);
            expect(report.lost).toEqual(expect.arrayContaining([{ where: 'song: clip Take 1', what: expect.stringMatching(/bytes were refused/) }]));
            expect(report.song).toMatchObject({ clips: 2, sounds: 0 });
            const written = await until('the song file with the import', () => (read(`${patchFile}.song`).nodes.has('keys-a') ? read(`${patchFile}.song`) : undefined));
            expect(written.nodes.has('vox-take')).toBe(false);
            expect([...written.nodes.values()].filter((n) => n.kind === 'audio')).toEqual([]);
            expect(written.nodes.get('keys-b')?.kind).toBe('clip');
        } finally {
            session.keepBlob = keep;
            await undoAll();
        }
    }, 300_000);

    it('a node put on the canvas while the sounds are kept does not take an id the import then moves or wires', async () => {
        const keep = session.keepBlob.bind(session);
        let once = true;
        session.keepBlob = async (hash, bytes, progress) => {
            if (once) {
                once = false;
                // The person adds a node under the id the import planned for its first track.
                await binding.applyEdit(() => ['node keys audio.sine freq=330'], 'Add a sine');
            }
            return keep(hash, bytes, progress);
        };
        try {
            const report = await importIntoCore(binding, FILE, async () => null, sound);
            await binding.idle();
            expect(report.refused).toEqual([]);
            // Their node is as they made it: no wire of the import into it.
            const patch = read(patchFile);
            expect(patch.nodes.get('keys')).toEqual({ kind: 'audio.sine', sets: new Map([['freq', '330']]) });
            expect([...patch.wires.keys()].filter((target) => target.startsWith('keys.'))).toEqual([]);
            // The import's track is there under another id.
            expect(report.song?.tracks.map((t) => t.id)).not.toContain('keys');
            expect(report.song?.tracks).toHaveLength(2);
        } finally {
            session.keepBlob = keep;
        }
    }, 300_000);

    it('a note of the import changed in the song file stops its undo, read or not', async () => {
        // The import of the test before is the last step in the history.
        const at = useHistoryStore.getState().cursor;
        expect(useHistoryStore.getState().entries[at - 1]?.label).toMatch(/^Import /);
        const file = `${patchFile}.song`;
        // The engine's own writes of the import are over.
        await binding.idle();
        await until('the song file settled', () => (/ note .*\bkey=72\b/.test(readFileSync(file, 'utf8')) ? true : undefined));
        await wait(1500);
        const text = readFileSync(file, 'utf8');
        // The file is a log of ops: the note as it stands is its last line.
        const line = [...text.split('\n')].reverse().find((l) => / note .*\bkey=72\b/.test(l));
        expect(line).toBeDefined();
        const reloaded = new Promise<void>((resolve) => {
            const off = session.on('songReloaded', () => {
                off();
                resolve();
            });
        });
        // Someone edits the file: the note a key down.
        const cut = text.lastIndexOf(line!);
        writeFileSync(file, `${text.slice(0, cut)}${line!.replace(/\bkey=72\b/, 'key=71')}${text.slice(cut + line!.length)}`);
        await reloaded;
        // At once, before anything here reads the song again.
        useHistoryStore.getState().undo();
        await binding.idle();
        await wait(500);
        await binding.idle();
        // Refused: the history stays, and their note is as they left it.
        expect(useHistoryStore.getState().cursor).toBe(at);
        const name = /^node (\S+)/.exec(line!)![1]!;
        expect((await session.loadSong())?.nodes.get(name)?.sets.get('key')).toBe('71');
    }, 300_000);
});
