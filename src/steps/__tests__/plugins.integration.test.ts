/**
 * What is done in a plugin's own window, among the steps: on a real engine and
 * a real plugin host, as the page has it.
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
import { NodeSocket } from '../../core/__tests__/nodeSocket';
import { engineEnv, OJ, skipWithoutOj } from '../../core/__tests__/ojBinary';
import '../../core/__tests__/kindsRun';
import { focusEditor } from '../../core/corePlugins';
import { attachCoreGraph, type CoreGraphBinding } from '../../core/coreGraph';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CoreSession } from '../../core/CoreSession';
import { usePluginSounds } from '../../core/pluginSounds';
import { buildMenuCtx, buildPaletteCtx } from '../../store/actionContext';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore, type HistoryEntry } from '../../store/historyStore';
import type { StepKeeper } from '../keeper';
import { differs, stateNow } from '../state';
import { useSteps } from '../view';

const HOST = OJ && join(dirname(OJ), 'oj-plughost');
const PLUGINS = OJ && join(dirname(OJ), 'liboj_plugtest.so');
// The plugins are hosted on Linux only here; elsewhere this file does not apply.
const SKIP =
    process.platform !== 'linux' ||
    skipWithoutOj(
        Boolean(OJ && HOST && PLUGINS && existsSync(HOST) && existsSync(PLUGINS)),
        '`oj`, `oj-plughost` and the test plugins beside each other: `cd core && cargo build -p oj -p oj-plughost -p oj-plugtest`',
    );

/** Its window picks its preset as it opens. */
const PRESET = 'clap.org.openjammer.test.preset';
/** Its window turns its knob as it opens. */
const GAIN = 'clap.org.openjammer.test.gain';
/** Many knobs. */
const MANY = 'clap.org.openjammer.test.many';

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(what: string, read: () => T | undefined | false | null, ms = 60_000): Promise<T> {
    const end = Date.now() + ms;
    for (;;) {
        const value = read();
        if (value) return value;
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(20);
    }
}

describe.skipIf(SKIP)('the steps of what is done in a plugin', () => {
    let dir = '';
    let file = '';
    let engine: ChildProcess;
    let page: CoreSession;
    let binding: CoreGraphBinding;
    let door: { url: string; word: string };

    const keeper = (): StepKeeper => useSteps.getState().keeper!;
    const shown = () => keeper().recipe.steps.filter((step) => !step.quiet);
    const sets = (node: string) => Object.fromEntries(page.patch.nodes.get(node)?.sets ?? []);
    const undos = () => useHistoryStore.getState().cursor;
    const history = async (move: 'undo' | 'redo') => {
        useHistoryStore.getState()[move]();
        await keeper().idle();
    };
    const exact = async () => {
        await wait(900);
        await keeper().idle();
        expect(differs(keeper().recipe.now(), stateNow(page), true)).toEqual([]);
    };

    const serve = async () => {
        rmSync(`${file}.ws`, { force: true });
        const env = engineEnv({ HOME: join(dir, 'home'), OJ_PLUGIN_HOMES: join(dir, 'homes'), OJ_PLUGINS: join(dir, 'index'), OJ_CLAP_DIRS: join(dir, 'clap'), OJ_PLUGHOST: HOST!, OJ_ADDONS: join(dir, 'addons'), OJ_STORE: '', OJ_BLOBS: '' });
        delete env.DISPLAY;
        delete env.OJ_TRUST;
        engine = spawn(OJ!, ['serve', file, '--ws', '127.0.0.1:0', '--device', 'null', '--latency', '40', '--muted'], { cwd: dir, env, stdio: 'ignore' });
        const [url, word] = await until('the door', () => {
            const text = existsSync(`${file}.ws`) ? readFileSync(`${file}.ws`, 'utf8').trim() : '';
            return text.includes(' ') && (text.split(/\s+/) as [string, string]);
        });
        door = { url, word };
        page = new CoreSession({ ...door, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(page);
        useCoreRuntime.setState({ binding, status: 'live' });
        await page.connect();
        await until('the steps', () => useSteps.getState().keeper);
        await keeper().idle();
    };
    const leave = async () => {
        useCoreRuntime.setState({ binding: null, status: 'idle' });
        binding.detach();
        engine.kill('SIGKILL');
        await new Promise((resolve) => engine.once('exit', resolve));
        useHistoryStore.getState().clear();
    };

    beforeAll(async () => {
        // A page with an engine of its own hosts no plugins.
        window.history.replaceState(null, '', '/?core=1');
        dir = mkdtempSync(join(tmpdir(), 'oj-plugin-steps-'));
        for (const folder of ['clap', 'home', 'homes/oj-test/sounds/Basses']) mkdirSync(join(dir, folder), { recursive: true });
        writeFileSync(join(dir, 'homes/oj-test/sounds/Basses/Deep "one".sound'), '');
        copyFileSync(PLUGINS!, join(dir, 'clap/oj-test.clap'));
        file = join(dir, 'song.oj');
        writeFileSync(file, 'node osc audio.sine freq=440\nnode out audio.out\nwire osc.audio -> out.audio\n');
        await serve();
        expect((await page.request('addon add clap')).ok).toBe(true);
        await until('the plugins', () => [PRESET, GAIN, MANY].every((kind) => page.kinds.has(kind)));
    }, 90_000);
    afterAll(async () => {
        window.history.replaceState(null, '', '/');
        await leave();
        rmSync(dir, { recursive: true, force: true });
    });

    /** What the steps from `from` on are, once all a plugin says of itself has come. */
    const since = async (from: number) => {
        await wait(4000);
        await exact();
        return shown().slice(from).map((step) => [step.says, ...step.lines.map((line) => line.split(' ', 2).join(' '))]);
    };
    const reopened = async () => {
        await leave();
        await serve();
    };

    it('has a knob turned in a window as one step, with what the plugin holds then, also after the project is opened again', async () => {
        const node = (await binding.addWanted(GAIN))!;
        await binding.setInput(node, 'gain', '0.5');
        await keeper().idle();
        const from = shown().length;
        await focusEditor(node);
        await until('the step', () => undos() === 3);
        expect(await since(from)).toEqual([['Change the plugin', `set ${node}.gain`, `set ${node}.state`]]);
        const turned = sets(node);
        await reopened();
        expect(undos()).toBe(3);
        await history('undo');
        expect(sets(node).gain).toBe('0.5');
        await exact();
        expect(shown().at(-1)!.off).toBe(true);
        await history('redo');
        expect(sets(node)).toEqual(turned);
        await exact();
    }, 60_000);

    it('has a preset picked in a window as one step, though its values come before it', async () => {
        const from = shown().length;
        const node = (await binding.addWanted(PRESET))!;
        const at = undos();
        await focusEditor(node);
        await until('the step', () => undos() > at);
        expect(await since(from + 1)).toEqual([['Change the plugin', `set ${node}.gain`, `set ${node}.state`]]);
        // Going back to before it leaves the card as it was, and coming back brings the preset.
        const picked = sets(node);
        await keeper().go(shown().at(-2)!.id);
        expect(sets(node).gain).toBeUndefined();
        await keeper().go(null);
        expect(sets(node).gain).toBe(picked.gain);
        await wait(3000);
        await exact();
        expect(shown()).toHaveLength(from + 2);
        const steps = undos();
        await reopened();
        await history('undo');
        expect(sets(node).gain).toBeUndefined();
        expect(page.patch.nodes.has(node)).toBe(true);
        await exact();
        // The plugin itself is as it was, not only what the project says of it.
        const state = await until('what it holds', () => sets(node).state);
        expect(readFileSync(`${file}.blobs/${state.split(':')[1]}`, 'utf8')).toMatch(/^ojtest1 value=1 shape=0/);
        expect(steps).toBeGreaterThan(at);
    }, 60_000);

    it('has a sound that is loaded in the step that asked for it', async () => {
        await until('the sounds', () => usePluginSounds.getState().sounds.length > 0);
        const from = shown().length;
        const cards = new Set(page.patch.nodes.keys());
        fittingCommands('a warm pad', buildMenuCtx({ point: { x: 0, y: 0 } }))[0]!.action.run(buildMenuCtx({ point: { x: 0, y: 0 } }));
        const node = await until('its card', () => [...page.patch.nodes.keys()].find((id) => !cards.has(id)));
        await until('what it holds', () => sets(node).gain === '0.25' && sets(node).state);
        const added = await since(from);
        expect(added).toHaveLength(1);
        expect(added[0]).toEqual(expect.arrayContaining([`set ${node}.gain`, `set ${node}.state`]));
        // Another one over it.
        const at = undos();
        useGraphStore.getState().selectNodes([node]);
        fittingCommands('deep bass', buildPaletteCtx())[0]!.action.run(buildPaletteCtx());
        await until('the step', () => undos() > at);
        expect(await since(from + 1)).toHaveLength(1);
        const [said] = (await since(from + 1))[0]!;
        expect(said).toContain('Deep');
    }, 60_000);

    it('has a step that a fuller one takes the place of once, with what both did', async () => {
        const node = (await binding.addWanted(GAIN))!;
        await binding.applyEdit(() => [`set ${node}.gain 0.5`, 'set osc.freq 440'], 'Edit patch');
        await keeper().idle();
        const [from, at] = [shown().length, undos()];
        // As the engine does it for a hand in a window: the value, and a moment later the step.
        const hand = new CoreSession({ ...door, socket: (to) => new NodeSocket(to), reconnect: false });
        await hand.connect();
        const turn = async (line: string, undo: string, onto?: HistoryEntry) => {
            expect((await hand.request(line)).ok).toBe(true);
            await wait(700);
            return binding.recordPluginStep({ lines: [line], undo: [undo], bare: [], owes: false }, onto);
        };
        const first = await turn(`set ${node}.gain 0.6`, `set ${node}.gain 0.5`);
        await turn('set osc.freq 550', 'set osc.freq 440', first);
        expect(undos()).toBe(at + 1);
        expect((await since(from)).map(([, ...lines]) => lines.sort())).toEqual([[`set ${node}.gain`, 'set osc.freq']]);
        hand.close();
        await reopened();
        await history('undo');
        expect([sets(node).gain, sets('osc').freq]).toEqual(['0.5', '440']);
        await exact();
    }, 60_000);

    it('leaves the steps before it as they are, also inside a group', async () => {
        const node = (await binding.addWanted(MANY))!;
        await until('its node', () => page.patch.nodes.has(node));
        useGraphStore.getState().selectNodes([node, (await binding.addWanted(GAIN))!]);
        const group = (await binding.groupSelected())!;
        const kind = await until('the group', () => page.patch.nodes.get(group)?.kind);
        const inner = await until('its inside', () => [...page.insides.get(kind)?.patch.nodes ?? []].find(([, { kind: of }]) => of === MANY)?.[0]);
        const line = (port: string, value: string) => `inside ${kind} set ${inner}.${port} ${value}`;
        await keeper().idle();
        const from = shown().length;
        await binding.applyEdit(() => [line('level_1', '0.3')], 'Edit patch');
        await binding.applyEdit(() => [line('level_2', '0.6')], 'Edit patch');
        const hand = new CoreSession({ ...door, socket: (to) => new NodeSocket(to), reconnect: false });
        await hand.connect();
        expect((await hand.request(line('level_1', '0.5'))).ok).toBe(true);
        await wait(700);
        await binding.recordPluginStep({ lines: [line('level_1', '0.5')], undo: [line('level_1', '0.3')], bare: [], owes: false });
        await exact();
        expect(shown().slice(from).map((step) => step.lines)).toEqual([[line('level_1', '0.3')], [line('level_2', '0.6')], [line('level_1', '0.5')]]);
        await history('undo');
        expect(page.insides.get(kind)!.patch.nodes.get(inner)!.sets.get('level_1')).toBe('0.3');
        await exact();
        hand.close();
    }, 60_000);

    it('leaves what another client set a moment before a step of its own', async () => {
        const node = (await binding.addWanted(GAIN))!;
        await keeper().idle();
        const [from, at] = [shown().length, undos()];
        const other = new CoreSession({ ...door, socket: (to) => new NodeSocket(to), reconnect: false });
        await other.connect();
        expect((await other.request(`set ${node}.gain 0.8`)).ok).toBe(true);
        await until('theirs', () => sets(node).gain === '0.8');
        await wait(1000);
        await focusEditor(node);
        await until('the step', () => undos() > at);
        expect((await since(from)).map(([, ...lines]) => lines[0])).toEqual([`set ${node}.gain`, `set ${node}.gain`]);
        await history('undo');
        expect(sets(node).gain).toBe('0.8');
        await exact();
        other.close();
    }, 60_000);
});
