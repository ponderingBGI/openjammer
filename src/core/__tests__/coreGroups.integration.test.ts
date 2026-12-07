/**
 * Groups against a real engine: `oj serve <copy of wobble.oj> --ws`, the
 * graph store attached, nodes grouped, gone into, edited inside and taken
 * back, all through the store's own actions. Every assertion about the
 * project reads the FILES on disk: the patch, its layout, and the kind the
 * group made in the kinds folder beside the patch.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { NodeSocket } from './nodeSocket';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines, type CoreDoc } from '../protocol';
import { dropOnCanvas, sampleInputOf } from '../coreLibrary';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/debug/oj', 'target/release/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

if (!OJ) {
    console.warn('[core integration] skipped: no oj binary. Build it with `cd core && cargo build -p oj`.');
}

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

/** A served copy of wobble.oj with the graph store attached, started before and stopped after a describe. */
function served() {
    const at = { dir: '', patchFile: '', engine: null as ChildProcess | null, session: null as unknown as CoreSession, binding: null as unknown as CoreGraphBinding };
    const notices: CoreNotice[] = [];
    const read = (file: string): CoreDoc => (existsSync(file) ? docFromLines(readFileSync(file, 'utf8').split('\n')) : docFromLines([]));
    const kindFile = (kind: string, name: string) => join(at.dir, 'kinds', kind, name);
    const settle = async () => {
        await at.binding.idle();
        // An `inside` or `kinds changed` read may follow the answer.
        await wait(150);
        await at.binding.idle();
    };

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        at.dir = mkdtempSync(join(tmpdir(), 'oj-groups-'));
        at.patchFile = join(at.dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), at.patchFile);
        at.engine = spawn(OJ!, ['serve', at.patchFile, '--ws', '127.0.0.1:0'], { cwd: at.dir, stdio: ['ignore', 'pipe', 'pipe'] });
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${at.patchFile}.ws`) ? readFileSync(`${at.patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        at.session = new CoreSession({ url, word, socket: (to) => new NodeSocket(to), reconnect: false });
        at.binding = attachCoreGraph(at.session);
        at.binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        await at.session.connect();
        await settle();
    }, 90_000);

    afterAll(async () => {
        if (at.session?.status === 'live') await at.session.request('stop');
        at.session?.close();
        at.binding?.detach();
        at.engine?.kill();
        _resetCoreModeForTests(undefined);
        if (at.dir) rmSync(at.dir, { recursive: true, force: true });
    });

    return {
        at,
        notices,
        read,
        settle,
        patch: () => read(at.patchFile),
        layout: () => read(`${at.patchFile}.layout`),
        manifest: (kind: string) => (existsSync(kindFile(kind, 'kind.oj')) ? readFileSync(kindFile(kind, 'kind.oj'), 'utf8') : ''),
        inner: (kind: string) => read(kindFile(kind, 'patch.oj')),
        kindFile,
    };
}

const store = () => useGraphStore.getState();

describe.skipIf(!OJ)('groups on a served patch', () => {
    const served1 = served();
    const { notices, read, settle, patch, layout } = served1;
    const manifest = () => served1.manifest('group.1');
    const inner = () => served1.inner('group.1');
    const kindFile = (name: string) => served1.kindFile('group.1', name);
    const dir = () => served1.at.dir;
    let binding: CoreGraphBinding;
    beforeAll(() => {
        binding = served1.at.binding;
    });

    it('groups chosen nodes into a kind of the project, shown as a container card', async () => {
        store().selectNodes(['osc', 'lp']);
        const id = await binding.groupSelected();
        await settle();
        expect(id).toBe('group');
        expect(patch().nodes.get('group')?.kind).toBe('group.1');
        expect(patch().nodes.has('osc')).toBe(false);
        expect(patch().wires.get('group.cutoff')).toBe('sweep.value');
        expect(patch().wires.get('out.audio')).toBe('group.audio');
        expect(manifest()).toContain('in cutoff value number');
        expect(manifest()).toContain('-> lp.cutoff');
        expect(manifest()).toContain('out audio stream audio <- lp.audio');
        expect(layout().nodes.get('group')?.kind).toBe('place');

        const card = await until('the group card', () => (store().nodes.get('group')?.childIds.includes('group/osc') ? store().nodes.get('group') : undefined));
        expect(card.type).toBe('container');
        expect(card.ports.map((port) => `${port.direction}:${port.id}`)).toEqual(['input:cutoff', 'output:audio']);
        expect(card.childIds).toEqual(expect.arrayContaining(['group/:inputs', 'group/:outputs', 'group/osc', 'group/lp']));
        expect(card.specialNodes).toEqual(['group/:inputs', 'group/:outputs']);
        expect(store().nodes.get('group/osc')).toMatchObject({ parentId: 'group', data: { freq: 110, level: 0.4 } });
        expect(store().connections.get('group/lp.audio')).toMatchObject({ sourceNodeId: 'group/osc', targetNodeId: 'group/lp' });
        expect(store().connections.get('group/:inputs.cutoff>lp.cutoff')).toMatchObject({ sourceNodeId: 'group/:inputs', sourcePortId: 'cutoff', targetNodeId: 'group/lp', targetPortId: 'cutoff' });
        expect(store().connections.get('group/:outputs.audio')).toMatchObject({ sourceNodeId: 'group/lp', targetNodeId: 'group/:outputs', targetPortId: 'audio' });
        // Its own connections at the top: a cable in, a cable out.
        expect(store().connections.get('group.cutoff')).toMatchObject({ sourceNodeId: 'sweep', targetNodeId: 'group' });
    });

    it('is renamed by the text of its place, and the breadcrumb reads it', async () => {
        store().updateNodeData('group', { displayName: 'Wobbly' });
        await settle();
        expect(layout().nodes.get('group')?.sets.get('text')).toBe('"Wobbly"');
        expect(store().nodes.get('group')?.data.displayName).toBe('Wobbly');
    });

    it('goes inside, and edits there change the kind', async () => {
        useCanvasNavigationStore.getState().enterNode('group');
        expect(useCanvasNavigationStore.getState().currentViewNodeId).toBe('group');
        expect(useCanvasNavigationStore.getState().getCurrentPath().map((node) => node.data.displayName)).toEqual(['Wobbly']);

        store().updateNodeData('group/osc', { level: 0.2 });
        await settle();
        expect(inner().nodes.get('osc')?.sets.get('level')).toBe('0.2');
        expect(store().nodes.get('group/osc')?.data).toMatchObject({ level: 0.2 });

        const added = await binding.addKind('ctl.lfo', { x: 40, y: 400 });
        await settle();
        expect(added).toBe('group/lfo');
        expect(inner().nodes.get('lfo')?.kind).toBe('ctl.lfo');
        expect(read(kindFile('patch.oj.layout')).nodes.get('lfo')?.sets.get('y')).toBe('400');
        expect(patch().nodes.has('lfo')).toBe(true); // the one at the top is another node

        // A sample from the library dropped here is made here too, not at the top.
        const sample = await dropOnCanvas(binding, `blob:${'e'.repeat(64)}:pad.wav`, { x: 80, y: 500 });
        await settle();
        expect(sample).toBe('group/sample');
        expect(inner().nodes.get('sample')?.kind).toBe('audio.sample');
        expect(patch().nodes.has('sample')).toBe(false);
        expect(sampleInputOf(binding, 'group/sample')).toBe('sample');

        store().moveNodes(new Map([['group/lfo', { x: 60, y: 420 }]]));
        await settle();
        expect(read(kindFile('patch.oj.layout')).nodes.get('lfo')?.sets.get('x')).toBe('60');
    });

    it('makes a port from a cable to the Inputs panel\'s empty slot, renames it, and lets it go', async () => {
        store().addConnection('group/:inputs', 'empty-in', 'group/osc', 'freq');
        await settle();
        expect(manifest()).toMatch(/in freq value number default=110 .*-> osc\.freq/);
        expect(store().nodes.get('group')?.ports.some((port) => port.id === 'freq')).toBe(true);
        expect(store().connections.has('group/:inputs.freq>osc.freq')).toBe(true);

        // Something at the top holds it: the rename keeps that.
        store().addConnection('sweep', 'value', 'group', 'freq');
        await settle();
        expect(patch().wires.get('group.freq')).toBe('sweep.value');

        store().renamePort('group/:inputs', 'freq', 'pitch');
        await settle();
        expect(manifest()).toMatch(/in pitch value number .*-> osc\.freq/);
        expect(manifest()).not.toMatch(/in freq /);
        expect(patch().wires.get('group.pitch')).toBe('sweep.value');

        store().removeConnection('group/:inputs.pitch>osc.freq');
        await settle();
        expect(manifest()).not.toMatch(/in pitch /);
        expect(patch().wires.has('group.pitch')).toBe(false);
    });

    it('renames a port with the value set on it just before, not the one it had', async () => {
        store().addConnection('group/:inputs', 'empty-in', 'group/osc', 'freq');
        await settle();
        await binding.setInput('group', 'freq', '200');
        expect(patch().nodes.get('group')?.sets.get('freq')).toBe('200');

        // The rename is asked before the engine has answered the set.
        const set = binding.setInput('group', 'freq', '300');
        store().renamePort('group/:inputs', 'freq', 'tone');
        expect(await set).toBe(true);
        await settle();
        expect(manifest()).toMatch(/in tone value number .*-> osc\.freq/);
        expect(patch().nodes.get('group')?.sets.get('tone')).toBe('300');

        store().removeConnection('group/:inputs.tone>osc.freq');
        await settle();
        expect(manifest()).not.toMatch(/in tone /);
    });

    it('takes an output from the inside to the Outputs panel\'s empty slot', async () => {
        store().addConnection('group/lfo', 'value', 'group/:outputs', 'empty-out');
        await settle();
        expect(manifest()).toContain('out value value number <- lfo.value');
        expect(store().connections.get('group/:outputs.value')).toMatchObject({ sourceNodeId: 'group/lfo' });
    });

    it('deletes a node inside with the ports that led to it', async () => {
        store().selectNodes(['group/lfo']);
        store().deleteSelected();
        await settle();
        expect(inner().nodes.has('lfo')).toBe(false);
        expect(manifest()).not.toContain('out value ');
        expect(notices.filter((n) => n.level === 'refused')).toEqual([]);
    });

    it('refuses to take a panel away', () => {
        const before = notices.length;
        store().removeNode('group/:inputs');
        expect(notices.slice(before).map((n) => n.text)).toEqual(['This inputs panel cannot be removed.']);
        notices.length = before;
    });

    it('undoes it all, step by step, back to the patch before the group', async () => {
        const history = useHistoryStore.getState();
        const steps = history.entries.length;
        expect(steps).toBeGreaterThanOrEqual(9);
        for (let i = 0; i < steps; i++) useHistoryStore.getState().undo();
        await settle();
        await until('the patch as it was', () => (patch().nodes.has('osc') && !patch().nodes.has('group') ? true : undefined));
        expect([...patch().nodes.keys()].sort()).toEqual(['lfo', 'lp', 'osc', 'out', 'sweep']);
        expect(patch().wires.get('lp.audio')).toBe('osc.audio');
        expect(patch().wires.get('lp.cutoff')).toBe('sweep.value');
        expect(patch().nodes.get('osc')?.sets.get('level')).toBe('0.4');
        // Nothing to look inside any more: the canvas is back at the top.
        expect(useCanvasNavigationStore.getState().currentViewNodeId).toBe(null);
        expect(notices.filter((n) => n.level === 'refused')).toEqual([]);

        // The group again: its kind is found as it was left.
        useHistoryStore.getState().redo();
        await settle();
        expect(patch().nodes.get('group')?.kind).toBe('group.1');
    });

    it('ungroups a group into the nodes inside it', async () => {
        store().selectNodes(['group']);
        expect(await binding.ungroupSelected()).toBe(true);
        await settle();
        expect(patch().nodes.has('group')).toBe(false);
        expect(patch().nodes.get('osc')?.kind).toBe('audio.saw');
        expect(patch().wires.get('lp.cutoff')).toBe('sweep.value');
        expect(patch().wires.get('out.audio')).toBe('lp.audio');
    });

    it('adds an empty group, the old Empty Node', async () => {
        const id = store().addNode('container', { x: 700, y: 300 }, null, {});
        await settle();
        expect(id).toBe('group');
        expect(patch().nodes.get('group')?.kind).toBe('group.2');
        expect(store().nodes.get('group')).toMatchObject({ type: 'container', position: { x: 700, y: 300 } });
        expect(store().nodes.get('group')?.ports).toEqual([]);
        // Gone into, a node added there, a port made from it.
        useCanvasNavigationStore.getState().enterNode('group');
        const made = await binding.addKind('audio.saw', { x: 100, y: 100 });
        await settle();
        expect(made).toBe('group/saw');
        store().addConnection('group/saw', 'audio', 'group/:outputs', 'empty-out');
        await settle();
        expect(readFileSync(join(dir(), 'kinds', 'group.2', 'kind.oj'), 'utf8')).toContain('out audio stream audio <- saw.audio');
        // The kinds read again after the port is made may come after the edit's answer.
        expect(await until('the new port on the card', () => (store().nodes.get('group')?.ports.length ? store().nodes.get('group')!.ports.map((p) => p.id) : undefined))).toEqual(['audio']);
        expect(notices.filter((n) => n.level === 'refused')).toEqual([]);
    });
});

describe.skipIf(!OJ)('leads of groups, and groups inside groups', () => {
    const served2 = served();
    const { notices, settle, patch, manifest } = served2;
    const binding = () => served2.at.binding;
    const refused = () => notices.filter((n) => n.level === 'refused').map((n) => n.text);

    it('moves an input\'s lead from one input inside to another, keeping what holds the port outside', async () => {
        store().selectNodes(['osc', 'lp']);
        expect(await binding().groupSelected()).toBe('group');
        await settle();
        expect(patch().wires.get('group.cutoff')).toBe('sweep.value');

        store().reconnectConnection('group/:inputs.cutoff>lp.cutoff', 'group/:inputs', 'cutoff', 'group/osc', 'freq');
        await settle();
        expect(manifest('group.1')).toMatch(/^in cutoff value number .*-> osc\.freq$/m);
        expect(manifest('group.1')).not.toContain('lp.cutoff');
        expect(patch().wires.get('group.cutoff')).toBe('sweep.value');
        expect(store().connections.has('group/:inputs.cutoff>osc.freq')).toBe(true);
        expect(store().connections.has('group/:inputs.cutoff>lp.cutoff')).toBe(false);

        store().reconnectConnection('group/:inputs.cutoff>osc.freq', 'group/:inputs', 'cutoff', 'group/lp', 'cutoff');
        await settle();
        expect(manifest('group.1')).toMatch(/^in cutoff value number .*-> lp\.cutoff$/m);
        expect(patch().wires.get('group.cutoff')).toBe('sweep.value');
        expect(refused()).toEqual([]);
    });

    it('moves an output\'s lead to another output inside, keeping the wires from it outside', async () => {
        store().reconnectConnection('group/:outputs.audio', 'group/osc', 'audio', 'group/:outputs', 'audio');
        await settle();
        expect(manifest('group.1')).toMatch(/^out audio stream audio <- osc\.audio$/m);
        expect(patch().wires.get('out.audio')).toBe('group.audio');

        store().reconnectConnection('group/:outputs.audio', 'group/lp', 'audio', 'group/:outputs', 'audio');
        await settle();
        expect(manifest('group.1')).toMatch(/^out audio stream audio <- lp\.audio$/m);
        expect(patch().wires.get('out.audio')).toBe('group.audio');
        expect(refused()).toEqual([]);
    });

    it('moves a wire inside onto the Outputs panel, the wire going', async () => {
        store().reconnectConnection('group/lp.audio', 'group/osc', 'audio', 'group/:outputs', 'empty-out');
        await settle();
        expect(manifest('group.1')).toMatch(/^out audio2 stream audio <- osc\.audio$/m);
        expect(served2.inner('group.1').wires.has('lp.audio')).toBe(false);
        expect(refused()).toEqual([]);
        useHistoryStore.getState().undo();
        await settle();
        expect(manifest('group.1')).not.toMatch(/^out audio2 /m);
        expect(served2.inner('group.1').wires.get('lp.audio')).toBe('osc.audio');
    });

    it('inserts a kind on a wire inside a group', async () => {
        const id = await binding().insertKind('audio.gain', 'group/lp.audio');
        await settle();
        expect(id?.startsWith('group/')).toBe(true);
        const local = id!.slice('group/'.length);
        expect(served2.inner('group.1').wires.get(`${local}.audio`)).toBe('osc.audio');
        expect(served2.inner('group.1').wires.get('lp.audio')).toBe(`${local}.audio`);
        expect(patch().nodes.has(local)).toBe(false);
        useHistoryStore.getState().undo();
        await settle();
        expect(served2.inner('group.1').wires.get('lp.audio')).toBe('osc.audio');
        expect(refused()).toEqual([]);
    });

    it('renames the ports of a group inside a group, the enclosing group\'s ports leading to the new names', async () => {
        store().selectNodes(['group']);
        const outer = await binding().groupSelected();
        await settle();
        expect(outer).toBeTruthy();
        expect(patch().nodes.get(outer!)?.kind).toBe('group.2');
        expect(manifest('group.2')).toMatch(/^in cutoff .*-> group\.cutoff$/m);
        expect(manifest('group.2')).toMatch(/^out audio stream audio <- group\.audio$/m);
        await until('the panels of the group inside', () => store().nodes.get(`${outer}/group/:inputs`)?.ports.some((p) => p.id === 'cutoff') || undefined);

        store().renamePort(`${outer}/group/:inputs`, 'cutoff', 'cut');
        await settle();
        expect(manifest('group.1')).toMatch(/^in cut value number .*-> lp\.cutoff$/m);
        expect(manifest('group.2')).toMatch(/^in cutoff .*-> group\.cut$/m);
        expect(patch().wires.get(`${outer}.cutoff`)).toBe('sweep.value');

        store().renamePort(`${outer}/group/:outputs`, 'audio', 'sound');
        await settle();
        expect(manifest('group.1')).toMatch(/^out sound stream audio <- lp\.audio$/m);
        expect(manifest('group.2')).toMatch(/^out audio stream audio <- group\.sound$/m);
        expect(patch().wires.get('out.audio')).toBe(`${outer}.audio`);
        expect(refused()).toEqual([]);
    });

    it('takes away a port of a group inside a group, and the enclosing port that led only to it', async () => {
        const outer = [...patch().nodes].find(([, node]) => node.kind === 'group.2')![0];
        store().removeConnection(`${outer}/group/:inputs.cut>lp.cutoff`);
        await settle();
        expect(manifest('group.1')).not.toMatch(/^in cut /m);
        expect(manifest('group.2')).not.toMatch(/^in cutoff /m);
        expect(patch().wires.has(`${outer}.cutoff`)).toBe(false);
        expect(refused()).toEqual([]);
    });

    it('plays a keys.in inside a group with the keys of the computer', async () => {
        const outer = [...patch().nodes].find(([, node]) => node.kind === 'group.2')![0];
        useCanvasNavigationStore.getState().enterNode(outer);
        await settle();
        const keys = await binding().addKind('keys.in', { x: 0, y: 0 });
        await settle();
        expect(keys?.startsWith(`${outer}/`)).toBe(true);
        const sent: string[] = [];
        const note = served2.at.session.note.bind(served2.at.session);
        const spy = vi.spyOn(served2.at.session, 'note').mockImplementation((line: string) => {
            sent.push(line);
            return note(line);
        });
        try {
            store().selectNodes([keys!]);
            window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyZ', bubbles: true, cancelable: true }));
            window.dispatchEvent(new KeyboardEvent('keyup', { code: 'KeyZ', bubbles: true, cancelable: true }));
            expect(sent).toEqual([expect.stringMatching(new RegExp(`^note ${keys} on 48 `)), `note ${keys} off 48`]);
            const answers = await Promise.all(spy.mock.results.map((r) => r.value as ReturnType<CoreSession['note']>));
            expect(answers.map((a) => a.ok)).toEqual([true, true]);
        } finally {
            spy.mockRestore();
            useCanvasNavigationStore.setState({ currentViewNodeId: null });
        }
    });

    it('undoes it all, the nested renames too, back to the patch before the groups', async () => {
        const steps = useHistoryStore.getState().entries.length;
        for (let i = 0; i < steps; i++) useHistoryStore.getState().undo();
        await settle();
        await until('the patch as it was', () => (patch().nodes.has('osc') && !patch().nodes.has('group') ? true : undefined));
        expect([...patch().nodes.keys()].sort()).toEqual(['lfo', 'lp', 'osc', 'out', 'sweep']);
        expect(patch().wires.get('lp.cutoff')).toBe('sweep.value');
        expect(patch().wires.get('out.audio')).toBe('lp.audio');
        expect(refused()).toEqual([]);
    });
});
