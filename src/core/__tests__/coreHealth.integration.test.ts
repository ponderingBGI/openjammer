/**
 * The diagnostic panels against a real engine (O3, O4, O7, G5, F4): what they
 * read of `audio`, `plugins`, `notes`, `devices` and `kinds` is the shape
 * `oj serve` gives, and an engine started in Safe Mode (`--safe`) holds its
 * plugin back and says so.
 *
 * Needs `oj`, `oj-plughost` and the test plugins:
 * `cd core && cargo build -p oj -p oj-plughost -p oj-plugtest`. Skips without them.
 */

import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreSession } from '../CoreSession';
import { coreHealthView, readCoreFacts } from '../coreHealth';
import { gatherReportFacts, readEngineHeard } from '../../utils/reportGather';
import { reportParts } from '../../utils/reportParts';
import { coreAudioCheck, coreExternalDevices, coreLatencyInfo } from '../coreGuideChecks';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const HOST = OJ && join(dirname(OJ), 'oj-plughost');
const PLUGINS = OJ && join(dirname(OJ), process.platform === 'darwin' ? 'liboj_plugtest.dylib' : 'liboj_plugtest.so');
const SKIP =
    process.platform !== 'linux' ||
    skipWithoutOj(
        Boolean(OJ && HOST && PLUGINS && existsSync(HOST) && existsSync(PLUGINS)),
        '`oj`, `oj-plughost` and the test plugins beside each other: `cd core && cargo build -p oj -p oj-plughost -p oj-plugtest`',
    );

const GAIN = 'clap.org.openjammer.test.gain';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false | null | Promise<T | undefined | false | null>, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = await read();
        if (value !== undefined && value !== false && value !== null) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(25);
    }
}

describe.skipIf(SKIP)('the diagnostic panels on a real engine in Safe Mode', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-health-'));
        mkdirSync(join(dir, 'clap'));
        mkdirSync(join(dir, 'home'));
        copyFileSync(PLUGINS!, join(dir, 'clap/oj-test.clap'));
        const env = engineEnv({ HOME: join(dir, 'home'), OJ_PLUGINS: join(dir, 'index'), OJ_CLAP_DIRS: join(dir, 'clap'), OJ_PLUGHOST: HOST!, OJ_STORE: '', OJ_BLOBS: '' });
        delete env.DISPLAY;
        delete env.OJ_TRUST;
        const scanned = spawnSync(OJ!, ['plugins', 'scan'], { cwd: dir, env, encoding: 'utf8' });
        expect(scanned.status, scanned.stderr).toBe(0);
        const patch = join(dir, 'song.oj');
        writeFileSync(patch, `node osc audio.sine freq=440\nnode g ${GAIN} gain=0.5\nnode out audio.out\nwire osc.audio -> g.audio\nwire g.audio -> out.audio\n`);
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--safe'], { cwd: dir, env, stdio: 'ignore' });
        const doorFile = `${patch}.ws`;
        const [url, word] = await until('the door', () => {
            const text = existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        }, 120_000);
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await session.connect();
        await session.loadKinds();
    }, 180_000);

    afterAll(() => {
        session?.close();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('reads the engine’s answers as the panels show them', async () => {
        const facts = await until('the card has played', async () => {
            const read = await readCoreFacts(session);
            return read.audio && read.audio.played > 0 ? read : null;
        });
        expect(facts.audio).toMatchObject({ device: 'null', latencyMs: 40, muted: false });
        expect(facts.audio!.rate).toBeGreaterThan(0);
        expect(facts.notes).toMatchObject({ taken: 0, late: 0, midiInputs: 0 });
        // Safe Mode: the plugin node is a stub, and no host was started.
        expect(facts.plugins).toEqual([expect.objectContaining({ node: 'g', kind: GAIN, state: 'held', said: 'Held back in Safe Mode: Test Gain (Openjammer)' })]);
        expect(facts.kinds?.plugins).toBeGreaterThan(0);
        expect(facts.kinds?.shipped).toBeGreaterThan(10);

        const view = coreHealthView(facts, 'test');
        expect(view.rows.find((r) => r.label === 'Plugins')).toMatchObject({ value: '1 held back', status: 'warn' });
        // The report names the plugin and its state, and no path of the computer's.
        const heard = await readEngineHeard(session);
        if (heard === 'silent') throw new Error('the engine did not answer');
        expect(heard?.plugins).toEqual([expect.objectContaining({ state: 'held', name: 'Test Gain', format: 'clap' })]);
        const facts2 = gatherReportFacts({ session, core: true, status: 'live', heard, native: null, logs: [] });
        const report = reportParts(facts2).flatMap((p) => p.lines).join('\n');
        expect(report).toContain('“Test Gain” (clap): held');
        expect(report).not.toContain(dir);
    });

    it('answers the low-latency guide’s checks', async () => {
        // The null device plays nothing: the guide says to choose an output,
        // and measures no latency on it.
        await expect(coreLatencyInfo(session)).rejects.toThrow('no sound card');
        expect(await coreAudioCheck(session)).toMatchObject({ success: false });
        expect(Array.isArray(await coreExternalDevices(session))).toBe(true);
    });

    it('refuses what would start a plugin host', async () => {
        const restart = await session.request('restart g');
        expect(restart.ok).toBe(false);
        expect(restart.reasons.join(' ')).toContain('held back in Safe Mode');
        const scan = await session.scan();
        expect(scan.ok).toBe(false);
    });
});
