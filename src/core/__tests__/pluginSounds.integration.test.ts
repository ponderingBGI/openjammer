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
import { goToSound, nextSound } from '../nextSound';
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
    let door: { url: string; word: string };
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
        door = { url, word };
        session = new CoreSession({ ...door, socket: (at) => new NodeSocket(at), reconnect: false });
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
        // What it moves follows once it is still, in that same step.
        await until('the value', () => sets(node).gain === '0.25');
        expect(steps()).toBe(at + 1);
        await until('its name', () => called(node) === 'Deep "one"');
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

    const say = (sound: string) => fittingCommands(sound, buildPaletteCtx())[0]!.action.run(buildPaletteCtx());

    it('go back the moment they are there', async () => {
        const node = (await binding.addWanted(PRESET))!;
        await binding.setInput(node, 'gain', '1.5');
        useGraphStore.getState().selectNodes([node]);
        const name = called(node);
        const at = steps();
        say('deep bass');
        await until('its name', () => called(node) === 'Deep "one"');
        await until('the step', () => steps() === at + 1, 300);
        history().undo();
        await until('the value before', () => sets(node).gain === '1.5');
        await until('the name before', () => called(node) === name);
        // What the plugin says after that is no step, and leaves nothing of the sound.
        await new Promise((resolve) => setTimeout(resolve, 4000));
        expect([steps(), sets(node).gain]).toEqual([at, '1.5']);
        history().undo();
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);

    it('leave nothing behind when they are taken back just as the values they moved come', async () => {
        const node = (await binding.addWanted(PRESET))!;
        useGraphStore.getState().selectNodes([node]);
        const at = steps();
        let came = false;
        const off = session.on('op', (op) => {
            if (op.op !== 'set' || op.ref !== `${node}.gain`) return;
            off();
            came = true;
            // Its step is not told yet.
            history().undo();
        });
        say('deep bass');
        await until('the value', () => came);
        await until('no value', () => !sets(node).gain);
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect([steps(), sets(node).gain]).toEqual([at, undefined]);
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);

    it('tried right after one another leave the last one, by its name, and go back to the one before them', async () => {
        const node = (await binding.addWanted(PRESET))!;
        await binding.setInput(node, 'gain', '1.5');
        useGraphStore.getState().selectNodes([node]);
        const name = called(node);
        const at = steps();
        for (const sound of ['deep bass', 'warm pad', 'deep bass', 'warm pad']) say(sound);
        await until('the last', () => called(node) === 'Warm Pad' && sets(node).gain === '0.25');
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect(called(node)).toBe('Warm Pad');
        for (let left = steps(); left > at; left--) history().undo();
        await until('the value before', () => sets(node).gain === '1.5');
        await until('the name before', () => called(node) === name);
        history().undo();
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
    }, 90_000);

    it('come one after another, however fast they are asked for', async () => {
        const [node] = presets()[0]!;
        const was = called(node);
        const at = steps();
        for (let i = 0; i < 3; i++) void goToSound(nextSound(node, 1), true);
        await until('the other one', () => called(node) !== was);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        expect(new Set([was, called(node)])).toEqual(new Set(['Warm Pad', 'Deep "one"']));
        for (let left = steps(); left > at; left--) history().undo();
        await until('the one before', () => called(node) === was);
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

    it('a knob turned and a sound tried on a card inside a group go back one by one', async () => {
        const made: string[] = [];
        for (const kind of [GAIN, PRESET]) made.push((await binding.addWanted(kind))!);
        await until('their nodes', () => made.every((node) => session.patch.nodes.has(node)));
        useGraphStore.getState().selectNodes(made);
        const group = (await binding.groupSelected())!;
        const kind = await until('the group', () => session.patch.nodes.get(group)?.kind);
        await until('its inside', () => session.insides.has(kind));
        const [gain, preset] = await until('the cards', () => {
            const ids = [GAIN, PRESET].map((of) => [...session.insides.get(kind)!.patch.nodes].find(([, node]) => node.kind === of)?.[0]);
            return ids.every(Boolean) && (ids as [string, string]);
        });
        const inner = (node: string) => Object.fromEntries(session.insides.get(kind)!.patch.nodes.get(node)?.sets ?? []);
        // The group has both knobs on its front: what is turned in there is turned here.
        const gainOf = (node: string) => sets(group)[node];
        const at = steps();

        await focusEditor(`${group}/${gain}`);
        await until('the step of the knob', () => steps() === at + 1);
        expect(gainOf(gain)).toBe('0.25');
        await until('what the plugin holds', () => inner(gain).state);

        useGraphStore.getState().selectNodes([`${group}/${preset}`]);
        const name = called(`${group}/${preset}`);
        const nodes = session.patch.nodes.size;
        say('deep bass');
        await until('the step of the sound', () => steps() === at + 2);
        // It went into that card, which is called after it, and into no new one.
        expect(session.patch.nodes.size).toBe(nodes);
        await until('its name', () => called(`${group}/${preset}`) === 'Deep "one"');
        await until('its value', () => gainOf(preset) === '0.25');
        await until('what it holds', () => inner(preset).state);
        await new Promise((resolve) => setTimeout(resolve, 2500));
        expect(steps()).toBe(at + 2);
        const held = inner(preset);

        history().undo();
        await until('no value', () => !gainOf(preset) && inner(preset).state !== held.state);
        await until('the name before', () => called(`${group}/${preset}`) === name);
        expect(gainOf(gain)).toBe('0.25');
        history().redo();
        await until('the sound again', () => gainOf(preset) === '0.25' && inner(preset).state === held.state);
        history().undo();
        await until('no value again', () => !gainOf(preset));
        history().undo();
        await until('the knob before', () => gainOf(gain) !== '0.25');
        await new Promise((resolve) => setTimeout(resolve, 2500));
        expect(steps()).toBe(at);
        expect(notices.filter(({ level }) => level === 'conflict')).toEqual([]);
        for (let left = 3; left > 0; left--) history().undo();
        await until('the nodes to go', () => !session.patch.nodes.has(group) && made.every((node) => !session.patch.nodes.has(node)));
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

    /** The test preset's window picks its preset as it opens. */
    const pick = async (node: string) => {
        await focusEditor(node);
        await until('the values it moved', () => sets(node).gain === '0.25');
    };
    /** The first of the bytes a `blob:<hash>:<name>` names. */
    const stateOf = (blob: string) => readFileSync(join(dir, 'song.oj.blobs', blob.split(':')[1]!), 'utf8').slice(0, 60);
    const conflicts = () => notices.filter(({ level }) => level === 'conflict');

    it('a preset taken back before its state is in the song leaves nothing of it there', async () => {
        const node = (await binding.addWanted(PRESET))!;
        const at = steps();
        await pick(node);
        await until('the step', () => steps() > at);
        expect(sets(node).state).toBeUndefined();
        history().undo();
        const before = await until('the state before', () => !sets(node).gain && sets(node).state);
        await new Promise((resolve) => setTimeout(resolve, 4000));
        expect(steps()).toBe(at);
        // What it says of what it was given may be named again, never what was picked.
        expect(stateOf(before).startsWith('ojtest1 value=1 shape=0')).toBe(true);
        expect(stateOf(sets(node).state!).startsWith('ojtest1 value=1 shape=0')).toBe(true);
        // The half of it that is known is no step to do again.
        expect(history().canRedo()).toBe(false);
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(conflicts()).toEqual([]);
    }, 90_000);

    it('the next preset, picked right after one was taken back, is a step too', async () => {
        const node = (await binding.addWanted(PRESET))!;
        const at = steps();
        await pick(node);
        await until('its state', () => sets(node).state);
        await until('the step', () => steps() === at + 1);
        history().undo();
        await until('the value before', () => !sets(node).gain);
        // The plugin takes 600 ms to take a state, and what it says for two seconds after may be about that one.
        await new Promise((resolve) => setTimeout(resolve, 4000));
        await pick(node);
        await until('the step', () => steps() === at + 1);
        history().undo();
        await until('the value before', () => !sets(node).gain);
        expect(session.patch.nodes.has(node)).toBe(true);
        expect(conflicts()).toEqual([]);
        await until('no more than that', () => steps() === at);
    }, 90_000);

    it('a dial set back to what it was is no trouble for the steps before', async () => {
        const node = (await binding.addWanted(MANY))!;
        const at = steps();
        await focusEditor(node);
        await until('the step', () => steps() > at);
        await until('what the plugin holds', () => sets(node).state);
        await binding.setInput(node, 'more', '"level_150=1"');
        for (let left = steps(); left > at - 1; left--) history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(conflicts()).toEqual([]);
    }, 90_000);

    it('a sound asked for while the window is open is one step', async () => {
        const node = (await binding.addWanted(PRESET))!;
        const at = steps();
        await pick(node);
        await until('its state', () => sets(node).state);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        history().undo();
        await until('the state before', () => !sets(node).gain);
        await new Promise((resolve) => setTimeout(resolve, 3000));
        useGraphStore.getState().selectNodes([node]);
        fittingCommands('deep bass', buildPaletteCtx())[0]!.action.run(buildPaletteCtx());
        await until('the step', () => steps() > at);
        await new Promise((resolve) => setTimeout(resolve, 3000));
        expect(steps()).toBe(at + 1);
        history().undo();
        await until('the value before', () => !sets(node).gain);
        // The name goes back a line after the values.
        await until('the name before', () => called(node) !== 'Deep "one"');
        expect(conflicts()).toEqual([]);
    }, 90_000);

    it('a preset taken back at once leaves the plugin too, where the song names the state before it', async () => {
        const node = (await binding.addWanted(PRESET))!;
        const at = steps();
        await pick(node);
        const picked = await until('its state', () => sets(node).state);
        await until('the step', () => steps() === at + 1);
        history().undo();
        const before = await until('the one before', () => sets(node).state !== picked && sets(node).state);
        await new Promise((resolve) => setTimeout(resolve, 4000));
        await pick(node);
        await until('the step', () => steps() === at + 1);
        // The song still names the state from before: to it, nothing changes.
        expect(sets(node).state).toBe(before);
        history().undo();
        await until('the value before', () => !sets(node).gain);
        // What the plugin holds would be named by now.
        await new Promise((resolve) => setTimeout(resolve, 4000));
        expect(stateOf(sets(node).state!).startsWith('ojtest1 value=1 shape=0')).toBe(true);
        expect(steps()).toBe(at);
        expect(conflicts()).toEqual([]);
    }, 90_000);

    it('one preset after another goes back one after the other', async () => {
        const node = (await binding.addWanted(PRESET))!;
        const at = steps();
        await pick(node);
        const picked = await until('its state', () => sets(node).state);
        await until('the step', () => steps() === at + 1);
        // The one it began with, given by the page, then the picked one again.
        history().undo();
        const other = await until('the one before', () => sets(node).state !== picked && sets(node).state);
        history().redo();
        await until('the picked one', () => sets(node).state === picked);
        await new Promise((resolve) => setTimeout(resolve, 2000));
        await binding.setInput(node, 'state', other);
        await until('the other', () => sets(node).state === other && steps() === at + 2);
        await new Promise((resolve) => setTimeout(resolve, 4000));
        await focusEditor(node);
        await until('the step after it', () => steps() === at + 3);
        await until('its state again', () => sets(node).state !== other);
        await new Promise((resolve) => setTimeout(resolve, 500));
        history().undo();
        await until('the other again', () => sets(node).state === other);
        history().undo();
        await until('the first again', () => sets(node).state === picked);
        history().undo();
        history().undo();
        await until('the node to go', () => !session.patch.nodes.has(node));
        expect(conflicts()).toEqual([]);
    }, 90_000);

    it('another client keeps the preset it gave the plugin', async () => {
        const node = (await binding.addWanted(PRESET))!;
        await pick(node);
        await until('its state', () => sets(node).state);
        await new Promise((resolve) => setTimeout(resolve, 1500));
        // As an agent does, or a page elsewhere.
        const theirs = [...session.patch.nodes].map(([, { sets: held }]) => held.get('state')).find((state) => state && state !== sets(node).state)!;
        const other = new CoreSession({ ...door, socket: (at) => new NodeSocket(at), reconnect: false });
        await other.connect();
        expect((await other.request(`set ${node}.state ${theirs}`)).ok).toBe(true);
        await until('their preset', () => sets(node).state === theirs);
        await new Promise((resolve) => setTimeout(resolve, 500));
        history().undo();
        await until('the word on it', () => conflicts().length);
        expect(sets(node).state).toBe(theirs);
        other.close();
    }, 90_000);
});
