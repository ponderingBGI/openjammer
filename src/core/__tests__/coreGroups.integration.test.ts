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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { NodeSocket } from './nodeSocket';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines, type CoreDoc } from '../protocol';

const CORE = join(process.cwd(), 'core');
const OJ = ['target/release/oj', 'target/debug/oj'].map((path) => join(CORE, path)).find((path) => existsSync(path));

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

describe.skipIf(!OJ)('groups on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const notices: CoreNotice[] = [];

    const read = (file: string): CoreDoc => (existsSync(file) ? docFromLines(readFileSync(file, 'utf8').split('\n')) : docFromLines([]));
    const patch = () => read(patchFile);
    const layout = () => read(`${patchFile}.layout`);
    const kindFile = (name: string) => join(dir, 'kinds', 'group.1', name);
    const manifest = () => (existsSync(kindFile('kind.oj')) ? readFileSync(kindFile('kind.oj'), 'utf8') : '');
    const inner = () => read(kindFile('patch.oj'));
    const store = () => useGraphStore.getState();
    const settle = async () => {
        await binding.idle();
        // An `inside` or `kinds changed` read may follow the answer.
        await wait(150);
        await binding.idle();
    };

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-groups-'));
        patchFile = join(dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), patchFile);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        useCanvasNavigationStore.setState({ currentViewNodeId: null });
        await session.connect();
        await settle();
    }, 90_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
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
        expect(readFileSync(join(dir, 'kinds', 'group.2', 'kind.oj'), 'utf8')).toContain('out audio stream audio <- saw.audio');
        expect(store().nodes.get('group')?.ports.map((p) => p.id)).toEqual(['audio']);
        expect(notices.filter((n) => n.level === 'refused')).toEqual([]);
    });
});
