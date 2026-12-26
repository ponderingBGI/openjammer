/**
 * What is sung into a real engine: `oj serve` with a file as its microphone.
 * What is sung while the song stands is put aside; fetched, it is ink, a press
 * writes it into the song, and what is in the song is the voice sample by
 * sample, heard through the track.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Skips without it.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { keepPhrase, useInk } from '../../song/ink';
import { recordNow } from '../../song/recordNow';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { readWav, writeWav } from '../coreSamples';
import { CoreSession } from '../CoreSession';
import { docFromLines } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const RATE = 48_000;
/** Each time the voice comes, it sings this long. */
const SUNG = 1.2;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | null | false, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== null && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

/** Two minutes of a voice that comes every eight seconds, and never sings the same sample twice. */
function voice(): Float32Array {
    const samples = new Float32Array(RATE * 120);
    for (let from = RATE * 2; from < samples.length; from += RATE * 8) {
        for (let i = 0; i < SUNG * RATE; i++) samples[from + i] = 0.4 * Math.sin(i / 25) * (0.6 + 0.4 * ((from + i) / samples.length));
    }
    return samples;
}

describe.skipIf(skipWithoutOj())('a voice on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let page: CoreSession;
    let binding: CoreGraphBinding;
    const sung = voice();
    const patchNow = () => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));

    beforeAll(async () => {
        useArrangementStore.getState().setArrangement(null);
        useInk.getState().clear();
        dir = mkdtempSync(join(tmpdir(), 'oj-voice-'));
        patchFile = join(dir, 'voice.oj');
        writeFileSync(patchFile, 'node mic audio.in\nnode out audio.out\nwire mic.audio -> out.audio\n');
        const input = join(dir, 'in.wav');
        writeFileSync(input, writeWav([sung], RATE));
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted', '--input-file', input], { cwd: dir, stdio: 'ignore', env: engineEnv({ OJ_BLOBS: '', HOME: join(dir, 'home') }) });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        }, 60_000);
        page = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        await page.connect();
        await binding.idle();
        useHistoryStore.getState().clear();
    }, 90_000);

    afterAll(async () => {
        if (page?.status === 'live') await page.request('stop');
        page?.close();
        binding?.detach();
        engine?.kill();
        useInk.getState().clear();
        useArrangementStore.getState().setArrangement(null);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('is in the song as it was sung, once it is kept, and still heard', async () => {
        // The song stands: what is sung waits aside, and is fetched.
        const aside = await until('the voice', () => useInk.getState().aside.find((item) => item.take?.over));
        expect(useInk.getState().phrases.filter((item) => item.take)).toEqual([]);
        useInk.getState().fetch(0);
        const phrase = useInk.getState().phrases.find((item) => item.take === aside.take)!;
        expect(phrase.id).toBe(aside.id);
        void keepPhrase(phrase, { keys: 'mic', instrument: 'mic', also: [], name: 'Mic' });
        const clip = await until('its clip', () => useArrangementStore.getState().arrangement?.tracks.find((item) => item.ref === 'mic')?.clips[0]);
        await binding.idle();

        const source = useArrangementStore.getState().arrangement!.sources![clip.sourceId!]!;
        expect(source).toMatchObject({ kind: 'audio', name: 'Mic', sampleRate: RATE, channels: 1 });
        const { assetId } = source as { assetId: string };
        await until('the song file', () => existsSync(`${patchFile}.song`) && readFileSync(`${patchFile}.song`, 'utf8').includes(assetId));
        const file = readdirSync(dir, { recursive: true, encoding: 'utf8' }).find((name) => name.includes(assetId))!;
        const kept = readWav(new Uint8Array(readFileSync(join(dir, file))));
        if (typeof kept === 'string') throw new Error(kept);
        // The clip begins a moment before the first sound, and everything after it is the voice to the sample.
        const heard = Float32Array.from({ length: kept.frames - (clip.sourceStart ?? 0) }, (_, i) => kept.at((clip.sourceStart ?? 0) + i));
        const first = heard.findIndex((sample) => sample !== 0);
        expect(first).toBeLessThan(RATE * 0.01);
        const from = [2, 10, 18, 26, 34].map((second) => second * RATE).find((at) => Math.abs(sung[at + 100]! - heard[first - 1 + 100]!) < 1e-6)!;
        expect(from).toBeDefined();
        const length = Math.round(SUNG * RATE);
        expect(heard.length).toBeGreaterThan(length);
        let most = 0;
        for (let i = 0; i < length; i++) most = Math.max(most, Math.abs(heard[first - 1 + i]! - sung[from + i]!));
        expect(most).toBeLessThan(1e-6);

        // The microphone goes through its track now, and from there to where it was heard.
        await until('the way through the track', () => patchNow().wires.has('out.audio') && patchNow().wires.get('out.audio') !== 'mic.audio');
        const wires = patchNow().wires;
        const track = [...patchNow().nodes].find(([, node]) => node.kind === 'timeline.track')![0];
        expect(wires.get(`${track}.sound`)).toBe('mic.audio');
        expect(wires.get('out.audio')).not.toBe('mic.audio');
        expect(patchNow().nodes.get(track)!.sets.get('monitor')).toBeUndefined();

        useHistoryStore.getState().undo();
        // It is ink again, and the track that came with it is gone.
        expect(useInk.getState().phrases.find((item) => item.id === phrase.id)).toMatchObject({ kept: false });
        expect(useArrangementStore.getState().arrangement!.tracks).toEqual([]);
    }, 60_000);

    it('is recorded into a track of its own with nothing but Record', async () => {
        const store = () => useArrangementStore.getState();
        recordNow();
        await until('the take to run', () => store().isRecording && store().transportPending === null);
        const track = store().arrangement!.tracks.find((item) => item.ref === 'mic')!;
        expect(store().armedTrackIds).toEqual([track.id]);
        // Until the voice has come once more.
        const begun = store().currentTick();
        await until('nine seconds of it', () => store().currentTick() - begun > 9 * 2 * 960);
        recordNow();
        const clip = await until('the take', () => store().arrangement!.tracks.find((item) => item.id === track.id)?.clips[0]);
        expect(store().arrangement!.sources![clip.sourceId]).toMatchObject({ kind: 'audio', sampleRate: RATE });
        // The engine's own recorder made it, so it is not in the ink a second time.
        expect(useInk.getState().phrases.filter((phrase) => phrase.along && !phrase.wiped)).toEqual([]);
    }, 60_000);
});
