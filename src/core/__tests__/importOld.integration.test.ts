/**
 * Old projects on a real engine.
 *
 * 1. What the importer makes of each old fixture is written out as a core
 *    project (`<name>.oj`, `.layout`, `.blobs/`) and checked by `oj check`; the
 *    jam rig, with its keyboard swapped for a step sequencer, is rendered and
 *    makes sound.
 * 2. An import through the app's own path: a served patch, the graph store
 *    attached, `importIntoCore`. The patch and layout FILES hold the import, a
 *    sample's bytes reach the blob folder, an export of the served patch is a
 *    project `oj check` takes, and one `Ctrl+Z` takes it all back.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import kindsJson from './fixtures/kinds.json';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { collectProject } from '../coreExport';
import { applyImport, planImport } from '../coreImport';
import { addFirstRig, installRigOnCore, liveBinding, patchIsEmpty } from '../coreOnboarding';
import { readWav, writeWav } from '../coreSamples';
import { sha256Hex } from '../coreLive';
import { fileFor, relinkBlob } from '../coreRelink';
import { _resetCoreModeForTests } from '../coreSwitch';
import { importOldProject, type CoreImport } from '../importOld';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

if (!OJ) {
    console.warn('[import integration] skipped: no oj binary. Build it with `cd core && cargo build -p oj`.');
}

const KINDS = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures/old', name), 'utf8');
const FIXTURES = ['jam-pro.workflow.json', 'beat-some.workflow.json', 'sound-some.project.openjammer', 'everything.workflow.json', 'everything.project.openjammer'];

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

/** Write an import as a core project folder; returns the patch file. */
function writeProject(dir: string, name: string, made: CoreImport): string {
    const patch = join(dir, `${name}.oj`);
    writeFileSync(patch, `${made.patch.join('\n')}\n`);
    writeFileSync(`${patch}.layout`, `${made.layout.join('\n')}\n`);
    if (made.blobs.length) {
        mkdirSync(`${patch}.blobs`, { recursive: true });
        for (const blob of made.blobs) writeFileSync(join(`${patch}.blobs`, blob.hash), blob.bytes);
    }
    return patch;
}

const oj = (args: string[], cwd: string) => execFileSync(OJ!, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 300_000 });

/** A short WAV a sampler can play: a decaying 220 Hz tone. */
function toneWav(): Uint8Array {
    const frames = 4800;
    const samples = new Float32Array(frames);
    for (let i = 0; i < frames; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / 48_000) * (1 - i / frames);
    return writeWav([samples], 48_000);
}

describe.skipIf(!OJ)('old projects as core projects', () => {
    let dir = '';
    beforeAll(() => {
        dir = mkdtempSync(join(tmpdir(), 'oj-import-'));
    });
    afterAll(() => {
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it.each(FIXTURES)('%s makes a patch that oj check takes', async (name) => {
        const made = await importOldProject(fixture(name), KINDS, { sample: async () => ({ name: 'kick.wav', bytes: toneWav() }) });
        const patch = writeProject(dir, name.replace(/[^a-z0-9]+/gi, '-'), made);
        // `oj check` exits non-zero on any problem in the patch or its layout.
        const said = oj(['check', patch], dir);
        expect(said).not.toMatch(/problem|error/i);
        expect(made.report.carried.length).toBe(docFromLines(made.patch).nodes.size - made.report.added.length);
    }, 300_000);

    it('the jam rig makes sound once notes reach it', async () => {
        const made = await importOldProject(fixture('jam-pro.workflow.json'), KINDS);
        const patch = writeProject(dir, 'jam', made);
        // No hands in a render: a step sequencer plays where the keyboard would.
        oj(['op', patch, 'node', 'beat', 'ctl.pulse', 'rate=4'], dir);
        oj(['op', patch, 'node', 'steps', 'note.steps', 's1=60', 's2=64', 's3=67', 'length=3'], dir);
        oj(['op', patch, 'wire', 'beat.tick', '->', 'steps.step'], dir);
        oj(['op', patch, 'unwire', 'epiano.notes'], dir);
        oj(['op', patch, 'wire', 'steps.notes', '->', 'epiano.notes'], dir);
        const wav = join(dir, 'jam.wav');
        oj(['render', patch, '--seconds', '2', '--out', wav], dir);
        const read = readWav(new Uint8Array(readFileSync(wav)));
        if (typeof read === 'string') throw new Error(read);
        let peak = 0;
        for (let frame = 0; frame < read.frames; frame++) peak = Math.max(peak, Math.abs(read.at(frame)));
        expect(read.channels).toBe(2);
        expect(peak).toBeGreaterThan(0.05);
    }, 300_000);
});

describe.skipIf(!OJ)('importing into a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const patch = (): CoreDoc => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const layout = (): CoreDoc => (existsSync(`${patchFile}.layout`) ? docFromLines(readFileSync(`${patchFile}.layout`, 'utf8').split('\n')) : docFromLines([]));

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-import-served-'));
        patchFile = join(dir, 'set.oj');
        // A patch with something in it already: the import lands beside it.
        writeFileSync(patchFile, 'node osc audio.sine freq=220\nnode out audio.out\nwire osc.audio -> out.audio\n');
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: 'ignore' });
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

    it('imports everything the old app had as one step of undo, with the sample', async () => {
        const made = await planImport(binding, fixture('everything.project.openjammer'), async () => ({ name: 'kick.wav', bytes: toneWav() }));
        // The ids the patch had are not taken again: its `out` stays, the import's is `out2`.
        expect(made.report.carried.find((c) => c.type === 'speaker')?.id).toBe('out2');
        const report = await applyImport(binding, made);
        await binding.idle();
        expect(report.refused).toEqual([]);
        const now = patch();
        for (const carried of report.carried.filter((c) => !c.group)) expect(now.nodes.get(carried.id)?.kind, carried.id).toBe(carried.kind);
        // The old container is a group: its node in the patch, what it held inside its kind beside the patch.
        expect(report.groups).toHaveLength(1);
        const group = report.groups[0]!;
        expect(now.nodes.get(group.id)?.kind).toBe(group.kind);
        const inside = docFromLines(readFileSync(join(dir, 'kinds', group.kind, 'patch.oj'), 'utf8').split('\n'));
        for (const carried of report.carried.filter((c) => c.group)) {
            expect(now.nodes.has(carried.id), carried.id).toBe(false);
            expect(inside.nodes.get(carried.id)?.kind, carried.id).toBe(carried.kind);
        }
        expect(now.nodes.get('osc')?.kind).toBe('audio.sine');
        expect(now.wires.get('out2.audio')).toBe('sampler.audio');
        // Places beside what was there, to its right.
        const placed = layout();
        for (const carried of report.carried.filter((c) => !c.group)) expect(placed.nodes.get(carried.id)?.kind, carried.id).toBe('place');
        expect(placed.nodes.get(group.id)?.kind).toBe('place');
        expect(Number(placed.nodes.get('keys')!.sets.get('x'))).toBeGreaterThan(0);
        // The sample's bytes are kept beside the patch, under their hash.
        const zone = now.nodes.get('sampler')!.sets.get('zone1')!;
        const hash = /^blob:([0-9a-f]{64}):kick\.wav$/.exec(zone)?.[1];
        expect(hash).toBeDefined();
        await until('the sample in the blob folder', () => (existsSync(join(`${patchFile}.blobs`, hash!)) ? true : undefined));
        expect(readdirSync(`${patchFile}.blobs`)).toContain(hash);
        expect(await session.missingBlobs()).toEqual([]);

        // Export Patch Folder: what the engine gives back is a project `oj check` takes, with the sample.
        const exported = await collectProject(session, 'exported');
        expect(exported.missing).toEqual([]);
        expect(exported.files.map((f) => f.path)).toEqual(['exported.oj', 'exported.oj.layout', `kinds/${group.kind}/kind.oj`, `kinds/${group.kind}/patch.oj`, `kinds/${group.kind}/README.md`, `kinds/${group.kind}/patch.oj.layout`, `exported.oj.blobs/${hash}`]);
        const out = join(dir, 'exported');
        for (const file of exported.files) {
            mkdirSync(join(out, file.path, '..'), { recursive: true });
            writeFileSync(join(out, file.path), file.bytes);
        }
        expect(oj(['check', join(out, 'exported.oj')], out)).not.toMatch(/problem|error/i);
        expect(docFromLines(readFileSync(join(out, 'exported.oj'), 'utf8').split('\n')).nodes.get('sampler')?.sets.get('zone1')).toBe(zone);

        // One undo takes the import back; the patch is as it was.
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        await binding.idle();
        expect([...patch().nodes.keys()].sort()).toEqual(['osc', 'out']);
        expect([...layout().nodes.keys()]).toEqual([]);
    }, 300_000);

    it('a missing sample is found again: the same bytes are supplied, others take its place', async () => {
        const wavAt = (freq: number) => {
            const samples = new Float32Array(2400);
            for (let i = 0; i < samples.length; i++) samples[i] = 0.4 * Math.sin((2 * Math.PI * freq * i) / 48_000);
            return writeWav([samples], 48_000);
        };
        const same = wavAt(330);
        const other = wavAt(440);
        const hash = await sha256Hex(same);
        const gone = await sha256Hex(wavAt(550));
        expect(await binding.applyEach([`node hit audio.sample sample=blob:${hash}:hit.wav`, `node lost audio.sample sample=blob:${gone}:lost.wav`], 'Two samples')).toEqual([]);
        await binding.idle();
        const missing = await session.missingBlobs();
        expect(missing?.map((m) => m.name).sort()).toEqual(['hit.wav', 'lost.wav']);
        const byName = (name: string) => missing!.find((m) => m.name === name)!;
        const files = [new File([same as BlobPart], 'hit.wav'), new File([other as BlobPart], 'lost.wav'), new File([other as BlobPart], 'unrelated.wav')];
        expect(fileFor(byName('hit.wav'), files)?.name).toBe('hit.wav');

        const supplied = await relinkBlob(binding, byName('hit.wav'), fileFor(byName('hit.wav'), files)!);
        expect(supplied.how).toBe('supplied');
        expect(patch().nodes.get('hit')?.sets.get('sample')).toBe(`blob:${hash}:hit.wav`);
        expect(existsSync(join(`${patchFile}.blobs`, hash))).toBe(true);

        const replaced = await relinkBlob(binding, byName('lost.wav'), fileFor(byName('lost.wav'), files)!);
        await binding.idle();
        expect(replaced.how).toBe('replaced');
        expect(patch().nodes.get('lost')?.sets.get('sample')).toBe(`blob:${await sha256Hex(other)}:lost.wav`);
        expect(await session.missingBlobs()).toEqual([]);
        // The replacement is a step of undo; supplying the same bytes was none.
        useHistoryStore.getState().undo();
        await binding.idle();
        expect(patch().nodes.get('lost')?.sets.get('sample')).toBe(`blob:${gone}:lost.wav`);
        useHistoryStore.getState().undo();
        await binding.idle();
        expect([...patch().nodes.keys()].sort()).toEqual(['osc', 'out']);
    }, 300_000);

    it('the first run adds its rig the same way, and says the song did not come', async () => {
        const binding = await liveBinding(5_000);
        expect(binding).not.toBeNull();
        expect(patchIsEmpty(binding!)).toBe(false);
        expect(session.hasSnapshot).toBe(true);
        // A retry adds the rig only to a patch that is still empty.
        expect(await addFirstRig('jam', 'pro', true)).toEqual({ notEmpty: true });
        const report = await installRigOnCore('beat', 'some');
        await binding!.idle();
        expect(report?.refused).toEqual([]);
        expect(report?.dropped.map((d) => d.type)).toEqual(['song']);
        expect(patch().nodes.get('percussion')?.kind).toBe('audio.voice');
        expect(patch().nodes.get('osc')?.kind).toBe('audio.sine');
        // One undo takes the whole rig back.
        useHistoryStore.getState().undo();
        await binding!.idle();
        expect([...patch().nodes.keys()].sort()).toEqual(['osc', 'out']);
    }, 300_000);
});
