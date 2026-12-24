/**
 * Sounds of plugins from the field to a playing node, on a real engine and a
 * real plugin host: found by what they are, loaded, kept, and taken back. And
 * what is done in a plugin's own window, taken back.
 *
 * Needs `oj`, `oj-plughost` and the test plugins: `cd core && cargo build -p oj
 * -p oj-plughost -p oj-plugtest`. Without them this file skips, and says so.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { fittingCommands } from '../../components/Ask/commands';
import { buildMenuCtx, buildPaletteCtx } from '../../store/actionContext';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { focusEditor } from '../corePlugins';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { useCoreRuntime } from '../coreRuntime';
import { CoreSession } from '../CoreSession';
import { usePluginSounds } from '../pluginSounds';
import { NodeSocket } from './nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const HOST = OJ && join(dirname(OJ), 'oj-plughost');
const PLUGINS = OJ && join(dirname(OJ), 'liboj_plugtest.so');
// The plugins are hosted on Linux only here; elsewhere this file does not apply.
const SKIP =
    process.platform !== 'linux' ||
    skipWithoutOj(
        Boolean(OJ && HOST && PLUGINS && existsSync(HOST) && existsSync(PLUGINS)),
        '`oj`, `oj-plughost` and the test plugins beside each other: `cd core && cargo build -p oj -p oj-plughost -p oj-plugtest`',
    );

const PRESET = 'clap.org.openjammer.test.preset';
const GAIN = 'clap.org.openjammer.test.gain';
/** Its window turns a control that is no input of the node. */
const MANY = 'clap.org.openjammer.test.many';

async function until<T>(what: string, read: () => T | undefined | false, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value !== undefined && value !== false) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
    }
}

describe.skipIf(SKIP)('the sounds of plugins, in the field', () => {
    let dir = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const notices: CoreNotice[] = [];
    const history = () => useHistoryStore.getState();
    const presets = () => [...session.patch.nodes].filter(([, { kind }]) => kind === PRESET);
    const called = (node: string) => useGraphStore.getState().nodes.get(node)?.name;
    const sets = (node: string) => Object.fromEntries(session.patch.nodes.get(node)?.sets ?? []);
    /** How many steps there are to take back. */
    const steps = () => history().cursor;

    beforeAll(async () => {
        // A page with an engine of its own hosts no plugins.
        window.history.replaceState(null, '', '/?core=1');
        dir = mkdtempSync(join(tmpdir(), 'oj-sounds-'));
        const homes = join(dir, 'homes');
        for (const folder of ['clap', 'home', 'homes/oj-test/sounds/Basses']) mkdirSync(join(dir, folder), { recursive: true });
        copyFileSync(PLUGINS!, join(dir, 'clap/oj-test.clap'));
        writeFileSync(join(homes, 'oj-test/sounds/Basses/Deep "one".sound'), '');
        const patch = join(dir, 'song.oj');
        writeFileSync(patch, 'node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n');
        const env = engineEnv({ HOME: join(dir, 'home'), OJ_PLUGIN_HOMES: homes, OJ_PLUGINS: join(dir, 'index'), OJ_CLAP_DIRS: join(dir, 'clap'), OJ_PLUGHOST: HOST!, OJ_ADDONS: join(dir, 'addons'), OJ_STORE: '', OJ_BLOBS: '' });
        delete env.DISPLAY;
        delete env.OJ_TRUST;
        engine = spawn(OJ!, ['serve', patch, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, env, stdio: 'ignore' });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${patch}.ws`) ? readFileSync(`${patch}.ws`, 'utf8').trim() : '';
            return text.includes(' ') && (text.split(/\s+/) as [string, string]);
        });
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        binding.onNotice((notice) => notices.push(notice));
        useCoreRuntime.setState({ binding, status: 'live' });
        await session.connect();
        await binding.idle();
        expect((await session.request('addon add clap')).ok).toBe(true);
        await until('the sounds', () => usePluginSounds.getState().sounds.length > 0);
        history().clear();
    }, 90_000);

    afterAll(async () => {
        window.history.replaceState(null, '', '/');
        useCoreRuntime.setState({ binding: null, status: 'idle' });
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('are found by what they are, and one that is picked is there in its plugin, as one step', async () => {
        const [warm, ...others] = fittingCommands('a warm pad', buildMenuCtx({ point: { x: 0, y: 0 } }));
        expect(others).toEqual([]);
        expect(warm).toMatchObject({ named: true, action: { title: 'Add Warm Pad', from: 'Test Preset' } });
        warm!.action.run(buildMenuCtx({ point: { x: 0, y: 0 } }));
        const [node] = await until('its node', () => presets()[0]);
        await until('what it holds', () => sets(node).gain === '0.25' && sets(node).state);
        // What it says later of itself is part of it too.
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect(steps()).toBe(1);
        expect(called(node)).toBe('Warm Pad');
        const held = sets(node);
        history().undo();
        await until('the node to go', () => !presets().length);
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
        history().redo();
        await until('the node to come back', () => presets().length === 1);
        expect(sets(node)).toEqual(held);
        await until('its name', () => called(node) === 'Warm Pad');
    }, 90_000);

    it('go into the card of their plugin they are asked for over, and Ctrl+Z brings the one before back', async () => {
        const [node] = presets()[0]!;
        useGraphStore.getState().selectNodes([node]);
        await binding.setInput(node, 'gain', '1.5');
        const before = sets(node);
        const at = steps();
        const [bass] = fittingCommands('deep bass', buildPaletteCtx());
        expect(bass).toMatchObject({ action: { title: 'Add Deep "one"' } });
        bass!.action.run(buildPaletteCtx());
        await until('the step', () => steps() === at + 1);
        expect(presets()).toHaveLength(1);
        expect(sets(node).gain).toBe('0.25');
        expect(called(node)).toBe('Deep "one"');
        history().undo();
        await until('the value before', () => sets(node).gain === '1.5');
        await binding.idle();
        expect(sets(node)).toEqual(before);
        await until('the name before', () => called(node) === 'Warm Pad');
        // And the steps before it are still there to take back.
        history().undo();
        await until('the sound of the one before', () => sets(node).gain === '0.25');
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);

    it('leave a card the name its person gave it', async () => {
        const [node] = presets()[0]!;
        await binding.rename(node, 'My lead', false);
        useGraphStore.getState().selectNodes([node]);
        const at = steps();
        fittingCommands('deep bass', buildPaletteCtx())[0]!.action.run(buildPaletteCtx());
        await until('the step', () => steps() !== at);
        expect(called(node)).toBe('My lead');
    }, 90_000);

    // Without a display the windows of the test plugins are stubs, and a hand is at work in them once they open.
    it('a knob turned in the window of a plugin is one step', async () => {
        const node = (await binding.addWanted(GAIN))!;
        await until('its value', () => session.patch.nodes.has(node));
        await binding.setInput(node, 'gain', '0.5');
        const at = steps();
        await focusEditor(node);
        await until('the step', () => steps() > at);
        expect(steps()).toBe(at + 1);
        expect(sets(node).gain).toBe('0.25');
        await until('what the plugin holds', () => sets(node).state);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(steps()).toBe(at + 1);
        history().undo();
        await until('the value before', () => sets(node).gain === '0.5');
        // Nothing the plugin says after that is a step, and the one taken back can come again.
        await new Promise((resolve) => setTimeout(resolve, 2500));
        expect(steps()).toBe(at);
        history().redo();
        await until('the value again', () => sets(node).gain === '0.25');
        for (let left = steps(); left > at - 2; left--) history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);

    it('a knob the patch gave nothing goes back too, and so does the node after it', async () => {
        const node = (await binding.addWanted(MANY))!;
        await until('its node', () => session.patch.nodes.has(node));
        const at = steps();
        const before = sets(node).more;
        await focusEditor(node);
        await until('the step', () => steps() > at);
        await until('what the plugin holds', () => sets(node).state);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(before).toBeUndefined();
        history().undo();
        // Said, not left out: the state named meanwhile has the turned value in it.
        await until('the value before', () => sets(node).more === '"level_150=1"');
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);

    it('a preset picked in the window of a plugin is one step, all it changed', async () => {
        const node = (await binding.addWanted(PRESET))!;
        await until('its node', () => session.patch.nodes.has(node));
        const at = steps();
        await focusEditor(node);
        await until('what it left the plugin in', () => sets(node).state);
        const picked = sets(node);
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(steps()).toBe(at + 1);
        history().undo();
        await until('the state before', () => sets(node).state !== picked.state && !sets(node).gain);
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect(steps()).toBe(at);
        history().redo();
        await until('the preset again', () => sets(node).state === picked.state && sets(node).gain === picked.gain);
        history().undo();
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);
});
