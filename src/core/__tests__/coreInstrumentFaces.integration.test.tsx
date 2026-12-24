/**
 * The Sampler, the picker, Recorder and Microphone cards against a real
 * engine: `oj serve` on a patch where a step line plays an `audio.sampler`
 * and an `audio.voice`, and an `audio.in` (hearing a noise file through
 * `--input-file`) feeds an `audio.recorder`, on the null device. Each card is
 * rendered as the canvas renders it and used as a person would: a WAV chosen
 * on the Sampler's slot makes the sampler sound, an instrument picked in the
 * picker lands in the patch file, Record and Stop leave a take beside the
 * patch and on the card, and the Microphone's meter reads what the input
 * hears. What is heard is read by a second client from `audio.envelope`
 * levels; what is kept, from the patch file.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { CoreLivePanel } from '../../components/Nodes/CoreLiveFaces';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { useCoreLibraryPanel } from '../coreLibraryPanel';
import { attachCoreLive, useCoreLive } from '../coreLiveStore';
import { useCoreRuntime } from '../coreRuntime';
import { writeWav } from '../coreSamples';
import { CoreSession } from '../CoreSession';
import { CoreValueHub } from '../coreValues';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();

const PATCH = [
    'node beat ctl.pulse rate=8',
    'node steps note.steps s1=60 s2=64 s3=67 s4=72 velocity=0.9',
    'node smp audio.sampler attack=0 decay=0 sustain=1 release=0.05 level=1',
    'node v audio.voice family=9 release=0.03 level=0.6',
    'node senv audio.envelope release=0.02',
    'node mic audio.in',
    'node rec audio.recorder',
    'node out audio.out',
    'wire beat.tick -> steps.step',
    'wire steps.notes -> smp.notes',
    'wire steps.notes -> v.notes',
    'wire smp.audio -> senv.audio',
    'wire smp.audio -> out.audio',
    'wire mic.audio -> rec.audio',
    '',
].join('\n');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | null | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== null && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await act(() => wait(20));
    }
}

/** One second of a sine at 220 Hz, as the bytes of a WAV file. */
function sineWav(): Uint8Array {
    const samples = new Float32Array(48_000);
    for (let i = 0; i < samples.length; i++) samples[i] = 0.5 * Math.sin((2 * Math.PI * 220 * i) / 48_000);
    return writeWav([samples], 48_000);
}

/**
 * Two minutes of noise, which the engine's input plays in place of a card,
 * once: long enough to last however slowly a loaded machine comes to the tests.
 */
function noiseWav(): Uint8Array {
    const samples = new Float32Array(48_000 * 120);
    for (let i = 0; i < samples.length; i++) samples[i] = (Math.random() * 2 - 1) * 0.5;
    return writeWav([samples], 48_000);
}

describe.skipIf(SKIP)('the instrument cards on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let other: CoreSession;
    let binding: CoreGraphBinding;
    let detachLive: () => void = () => {};

    const setIn = (id: string, port: string) => docFromLines(readFileSync(patchFile, 'utf8').split('\n')).nodes.get(id)?.sets.get(port);
    const node = (id: string) => useGraphStore.getState().nodes.get(id)!;

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-faces-'));
        patchFile = join(dir, 'faces.oj');
        writeFileSync(patchFile, PATCH);
        const input = join(dir, 'in.wav');
        writeFileSync(input, noiseWav());
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted', '--input-file', input], { cwd: dir, stdio: 'ignore', env: engineEnv({ OJ_BLOBS: '', HOME: join(dir, 'home') }) });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        }, 60_000);
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        detachLive = attachCoreLive(page);
        useHistoryStore.getState().clear();
        await page.connect();
        await binding.idle();
        useCoreRuntime.setState({ binding, hub: new CoreValueHub(page, (flush) => flush()), status: 'live' });
        other = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        for (const ref of ['senv.level', 'mic.peak']) await other.watch(ref);
    }, 120_000);

    afterEach(() => cleanup());

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        useCoreRuntime.setState({ hub: null, binding: null, status: 'idle' });
        detachLive();
        other?.close();
        page?.close();
        binding?.detach();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('makes the sampler sound when a WAV is chosen on its slot, and keeps it in the patch', async () => {
        const level = () => Number(other.values.get('senv.level') ?? NaN);
        await wait(400);
        expect(level()).toBeLessThan(0.001);
        render(<CoreLivePanel kind="audio.sampler" node={node('smp')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Choose a sound for this pad' }));
        const file = new File([sineWav() as BlobPart], 'sine.wav', { type: 'audio/wav' });
        const library = useCoreLibraryPanel.getState;
        // Nothing was heard that the pad could keep, so it asks the library.
        await until('the library waits', () => library().waits);
        act(() => library().waits!.take({ name: 'a.wav', file: async () => file }));
        const constant = await until('zone1 in the patch', () => setIn('smp', 'zone1'));
        expect(constant).toMatch(/^blob:[0-9a-f]{64}:sine\.wav$/);
        const hash = constant.split(':')[1]!;
        // The input is set first, then the bytes the engine lacks are sent.
        await until('the bytes beside the patch', () => existsSync(join(`${patchFile}.blobs`, hash)), 10_000);
        await until('the sampler is heard', () => level() > 0.05, 10_000);
        await act(binding.idle);
    }, 60_000);

    it('makes the voice the recording that is picked, its cable kept, as one undo step', async () => {
        render(<CoreLivePanel kind="audio.voice" node={node('v')} />);
        fireEvent.click(screen.getByRole('button', { name: /^v plays / }));
        fireEvent.click(screen.getByRole('option', { name: 'Glockenspiel' }));
        // As the engine tells it to every page.
        const voice = () => other.patch.nodes.get('v')!;
        await until('the recording in the patch', () => voice().kind === 'instrument.glockenspiel' && voice().sets.has('transpose'));
        // Seconds of release are no part of a recording's, and its octaves come with it.
        expect([...voice().sets]).toEqual([['level', '0.6'], ['transpose', '24']]);
        expect(other.patch.wires.get('v.notes')).toBe('steps.notes');
        await act(binding.idle);
        await act(async () => useHistoryStore.getState().undo());
        await act(binding.idle);
        await until('undone', () => voice().kind === 'audio.voice' && voice().sets.size === 3);
        expect(Object.fromEntries(voice().sets)).toEqual({ family: '9', release: '0.03', level: '0.6' });
    }, 60_000);

    it('reads the input on the Microphone card', async () => {
        await until('the input is heard', () => Number(other.values.get('mic.peak') ?? 0) > 0.05, 15_000);
        render(<CoreLivePanel kind="audio.in" node={node('mic')} />);
        const string = document.querySelector('.input-string.is-open path')!;
        await until('the string swings', () => new Set(string.getAttribute('d')!.match(/ [\d.]+/g)).size > 5, 10_000);
    }, 60_000);

    it('records a take with Record and Stop, lists it on the card and keeps it beside the patch', async () => {
        await until('the input is heard', () => Number(other.values.get('mic.peak') ?? 0) > 0.05, 15_000);
        const entries = useHistoryStore.getState().entries.length;
        render(<CoreLivePanel kind="audio.recorder" node={node('rec')} />);
        fireEvent.click(screen.getByRole('button', { name: 'Record' }));
        await until('recording', () => screen.queryByRole('button', { name: 'Stop' }), 10_000);
        await act(() => wait(500));
        fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
        await until('the take on the card', () => screen.queryByText('Take 1'), 10_000);
        const take = screen.getByRole('list', { name: 'rec takes' });
        expect(take.textContent).toMatch(/0:0\d/);
        const [kept] = useCoreLive.getState().takes.rec ?? [];
        const hash = kept!.constant.split(':')[1]!;
        expect(existsSync(join(`${patchFile}.blobs`, hash))).toBe(true);
        expect(kept!.seconds).toBeGreaterThan(0.2);
        const files = readFileSync(patchFile, 'utf8');
        // A performer's gesture: nothing went into undo or the patch.
        expect(useHistoryStore.getState().entries).toHaveLength(entries);
        expect(files).not.toMatch(/rec\.(start|stop|gate)/);
    }, 60_000);
});
