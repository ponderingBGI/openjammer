/**
 * Hosted plugins from the page, against a real engine on the null device and
 * the test plugins of `core/oj-plugtest`: a scan the page asks for, the
 * Browser's list from it, a plugin node's parameters made ports and given
 * back, learning a control in its editor and taking a learn back, saving its
 * state before a project save, and a plugin that crashes on the Bench and restarted.
 *
 * Needs `oj`, `oj-plughost` and the test plugins built beside each other:
 * `cd core && cargo build -p oj -p oj-plughost -p oj-plugtest`. Skips without them.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CoreSession } from '../CoreSession';
import type { CoreGraphBinding } from '../coreGraph';
import { attachCoreLive, useCoreLive } from '../coreLiveStore';
import { attachCorePlugins, exposeParam, focusEditor, hideParam, learnControl, readParams, restartPlugin, savePluginStates, scanPlugins, stopLearning, toggleEditor, useCorePlugins } from '../corePlugins';
import { useCoreRuntime } from '../coreRuntime';
import { coreBrowserItems } from '../../components/Plugins/coreBrowser';
import { coreBenchCards } from '../../components/Bench/coreBench';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const HOST = OJ && join(dirname(OJ), 'oj-plughost');
const PLUGINS = OJ && join(dirname(OJ), process.platform === 'darwin' ? 'liboj_plugtest.dylib' : 'liboj_plugtest.so');
// The plugins are hosted on Linux only here; elsewhere this file does not apply.
const SKIP =
    process.platform !== 'linux' ||
    skipWithoutOj(
        Boolean(OJ && HOST && PLUGINS && existsSync(HOST) && existsSync(PLUGINS)),
        '`oj`, `oj-plughost` and the test plugins beside each other: `cd core && cargo build -p oj -p oj-plughost -p oj-plugtest`',
    );

const MANY = 'clap.org.openjammer.test.many';
const CRASH = 'clap.org.openjammer.test.crash';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false | null, ms = 30_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false && value !== null) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(25);
    }
}

describe.skipIf(SKIP)('hosted plugins from the page, on a real engine', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    const offs: Array<() => void> = [];

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-plugin-ui-'));
        mkdirSync(join(dir, 'clap'));
        mkdirSync(join(dir, 'home'));
        copyFileSync(PLUGINS!, join(dir, 'clap/oj-test.clap'));
        const patch = join(dir, 'song.oj');
        writeFileSync(patch, 'node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n');
        // Only its own folder is scanned (`OJ_CLAP_DIRS`), never the plugins installed on this computer.
        const env = engineEnv({ HOME: join(dir, 'home'), OJ_PLUGINS: join(dir, 'index'), OJ_CLAP_DIRS: join(dir, 'clap'), OJ_PLUGHOST: HOST!, OJ_ADDONS: join(dir, 'addons'), OJ_STORE: '', OJ_BLOBS: '' });
        delete env.DISPLAY;
        delete env.OJ_TRUST;
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, env, stdio: 'ignore' });
        const doorFile = `${patch}.ws`;
        const [url, word] = await until('the door', () => {
            const text = existsSync(doorFile) ? readFileSync(doorFile, 'utf8').trim() : '';
            return text.includes(' ') ? (text.split(/\s+/) as [string, string]) : undefined;
        });
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        await session.connect();
        useCoreRuntime.setState({ binding: { session } as unknown as CoreGraphBinding, status: 'live' });
        offs.push(attachCoreLive(session), attachCorePlugins(session));
    }, 60_000);

    afterAll(async () => {
        for (const off of offs) off();
        useCoreRuntime.setState({ binding: null, status: 'idle' });
        session?.close();
        // As it ends it keeps what the plugins hold, beside the patch.
        if (engine && engine.exitCode === null && engine.signalCode === null) {
            const ended = new Promise((resolve) => engine!.once('exit', resolve));
            engine.kill();
            await ended;
        }
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('scans when the Browser asks, and lists the plugins found with their families', async () => {
        expect([...session.kinds.keys()].some((id) => id.startsWith('clap.'))).toBe(false);
        // The format is an add-on: nothing is looked for until it is on.
        expect(await scanPlugins()).toBe(false);
        expect((await session.request('addon add clap')).ok).toBe(true);
        expect(await scanPlugins()).toBe(true);
        const result = await until('the scan', () => !useCorePlugins.getState().scan.running && useCorePlugins.getState().scan.result, 60_000);
        expect(result).toMatchObject({ ok: true, kinds: 9, probed: 1, known: 0, leftOut: [] });
        // The kinds were read again before the page heard the scan was done.
        const items = coreBrowserItems(session.kinds.values(), 'browse');
        const tone = items.find((item) => item.coreKind === 'clap.org.openjammer.test.tone');
        expect(tone).toMatchObject({ name: 'Test Tone', vendor: 'Openjammer', family: 'Synth', source: 'installed', format: 'CLAP' });
        expect(items.find((item) => item.coreKind === 'audio.filter')).toMatchObject({ source: 'built-in', family: 'Filter' });
        expect(coreBrowserItems(session.kinds.values(), 'insert').some((item) => item.coreKind === 'clap.org.openjammer.test.tone')).toBe(false);
    }, 90_000);

    it('takes a learn back: the next control touched goes into more, and no port is made', async () => {
        expect((await session.edit([`node n ${MANY}`])).ok).toBe(true);
        await until('the plugin runs', () => useCoreLive.getState().plugins.n?.state === 'running');
        const more = () => session.patch.nodes.get('n')?.sets.get('more') ?? '';
        // The test plugin's editor (a stub without a display) turns `Level 150` each time it is shown.
        expect(await focusEditor('n')).toBe(true);
        await until('the editor is open', () => useCoreLive.getState().plugins.n?.editor);
        await until('the control went into more', () => more().includes('level_150=0.75'));
        // Somewhere else, so that the next touch changes it again.
        expect((await session.edit(['set n.more "level_150=0.25"'])).ok).toBe(true);

        // Not learning: the engine says so, and nothing shows.
        expect(await stopLearning('n')).toBe(true);
        expect(useCorePlugins.getState().learning.n).toBeUndefined();
        // Learning with the editor open, then taken back from here.
        expect(await learnControl('n')).toBe(true);
        expect(useCorePlugins.getState().learning.n).toBe(true);
        expect(await stopLearning('n')).toBe(true);
        expect(useCorePlugins.getState().learning.n).toBeUndefined();
        // Taken back by another client: everyone hears `unlearned`.
        expect(await learnControl('n')).toBe(true);
        expect((await session.request('unlearn n')).ok).toBe(true);
        await until('the page stops showing it', () => !useCorePlugins.getState().learning.n);

        expect(await toggleEditor('n')).toBe(true);
        await until('the editor is closed', () => useCoreLive.getState().plugins.n?.editor === false);
        expect(await focusEditor('n')).toBe(true);
        await until('the control went into more again', () => more().includes('level_150=0.75'));
        expect(session.kinds.get(MANY)?.in.some((port) => port.name === 'level_150')).toBe(false);
        expect((await readParams('n'))?.find((param) => param.name === 'level_150')).toMatchObject({ port: false });
        expect((await session.edit(['del n'])).ok).toBe(true);
    }, 90_000);

    it('makes a parameter a port and gives it back, and learns a control touched in the editor', async () => {
        expect((await session.edit([`node m ${MANY}`])).ok).toBe(true);
        await until('the plugin runs', () => useCoreLive.getState().plugins.m?.state === 'running');
        const params = await readParams('m');
        expect(params).toHaveLength(200);
        expect(params!.filter((param) => param.port)).toHaveLength(128);
        expect(params!.find((param) => param.name === 'level_140')).toMatchObject({ port: false });

        expect(await exposeParam('m', 140 - 1)).toBe(true);
        await until('the port is on the kind', () => session.kinds.get(MANY)?.in.some((port) => port.name === 'level_140'));
        expect(useCorePlugins.getState().params.m?.find((param) => param.name === 'level_140')?.port).toBe(true);
        expect(await hideParam('m', 'level_140')).toBe(true);
        await until('and is not', () => !session.kinds.get(MANY)?.in.some((port) => port.name === 'level_140'));

        // The test plugin's editor (a stub without a display) turns `Level 150`, which has no port.
        expect(await learnControl('m')).toBe(true);
        expect(useCorePlugins.getState().learning.m).toBe(true);
        await until('the control is learned', () => !useCorePlugins.getState().learning.m, 20_000);
        await until('it has a port', () => session.kinds.get(MANY)?.in.some((port) => port.name === 'level_150'));
        await until('the editor is open', () => useCoreLive.getState().plugins.m?.editor);
    }, 90_000);

    it('has what a plugin holds in the patch without anyone asking', async () => {
        await until('the state is kept', () => /^blob:[0-9a-f]{64}:m\.state$/.test(session.patch.nodes.get('m')?.sets.get('state') ?? ''));
    });

    it('saves what each plugin holds before an export', async () => {
        const { saved, failed } = await savePluginStates();
        expect(failed).toEqual([]);
        expect(saved).toEqual(['m']);
        expect(session.patch.nodes.get('m')?.sets.get('state')).toMatch(/^blob:[0-9a-f]{64}:m\.state$/);
    });

    it('puts a plugin that crashed on the Bench, and restart brings it back', async () => {
        expect((await session.edit([`node c ${CRASH} after=20`, 'wire osc.audio -> c.audio'])).ok).toBe(true);
        await until('it stops', () => useCoreLive.getState().plugins.c?.state === 'stopped', 30_000);
        const cards = coreBenchCards(useCoreLive.getState().plugins, (_node, kind) => {
            const plugin = session.kinds.get(kind)?.plugin;
            return plugin ? { name: plugin.name, instrument: plugin.instrument } : undefined;
        });
        // The test plugins share one file, so one host: every node of it stops, and each has a card.
        expect(cards).toEqual(expect.arrayContaining([
            expect.objectContaining({ node: 'c', pluginName: 'Test Crash', instrument: false }),
            expect.objectContaining({ node: 'm', pluginName: 'Test Many', instrument: false }),
        ]));
        expect(cards).toHaveLength(2);
        // Far later this time, then a restart.
        expect((await session.edit(['set c.after 100000'])).ok).toBe(true);
        expect(await restartPlugin('c')).toBe(true);
        // The page reads how the plugins run every two seconds.
        await until('they run again', () => useCoreLive.getState().plugins.c?.state === 'running' && useCoreLive.getState().plugins.m?.state === 'running', 30_000);
    }, 90_000);
});
