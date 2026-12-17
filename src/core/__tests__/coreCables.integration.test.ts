/**
 * Bundled cables on a real engine (`docs/bundled-cables.md`): page A with the
 * graph store attached as the app has it, page B a second session as another
 * window would be. A keyboard's rows dropped from its bundle handle on three
 * instruments and on a group, the group's three wires shown as one cable,
 * deleted, moved and undone, each as ONE step; a step B changed since is
 * refused, as any step is; and an old project whose keyboard rows went into a
 * container shows them as one cable once imported. The patch file on disk is
 * what is checked, as the engine writes it.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { cablesOf } from '../cables';
import { dropBundle, ropeInHand } from '../coreCables';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { applyImport, planImport } from '../coreImport';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines, type CoreDoc } from '../protocol';
import { NodeSocket } from './nodeSocket';
import { OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';

const SKIP = skipWithoutOj();
const ROWS = ['row1', 'row2', 'row3'];

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, done: () => boolean, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    while (!done()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(25);
    }
}

describe.skipIf(SKIP)('bundled cables on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let a: CoreSession;
    let b: CoreSession;
    let binding: CoreGraphBinding;
    const notices: CoreNotice[] = [];

    const patch = (): CoreDoc => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const store = () => useGraphStore.getState();
    const history = () => useHistoryStore.getState();
    const settle = async () => {
        await binding.idle();
        await wait(50);
        await binding.idle();
    };
    /** The wires into a node, as the file has them: `input <- output`. */
    const into = (node: string) => [...patch().wires].filter(([to]) => to.startsWith(`${node}.`)).map(([to, from]) => `${to.slice(node.length + 1)} <- ${from}`).sort();
    /** The cables of the top level as the canvas draws them. */
    const ropes = () => cablesOf([...store().connections.values()].filter((wire) => !wire.id.includes('/'))).ropes;
    const groupInputs = (node: string) => a.kinds.get(a.patch.nodes.get(node)!.kind)!.in.map((port) => port.name);

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-cables-'));
        patchFile = join(dir, 'cables.oj');
        writeFileSync(
            patchFile,
            [
                'node solo keys.in', 'node lead audio.voice', 'node mid audio.voice', 'node low audio.voice',
                'node keys keys.in', 'node v1 audio.voice', 'node v2 audio.voice', 'node v3 audio.voice', 'node mix audio.mix', 'node out audio.out',
                'wire keys.row1 -> v1.notes', 'wire keys.row2 -> v2.notes', 'wire keys.row3 -> v3.notes',
                'wire v1.audio -> mix.a', 'wire v2.audio -> mix.b', 'wire mix.audio -> out.audio', '',
            ].join('\n'),
        );
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0', '--device', 'null'], { cwd: dir, stdio: 'ignore' });
        let door = '';
        await until('the WebSocket door file', () => {
            door = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return door.includes(' ');
        }, 90_000);
        const [url, word] = door.split(/\s+/) as [string, string];
        const open = () => new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        a = open();
        b = open();
        binding = attachCoreGraph(a);
        binding.onNotice((n) => notices.push(n));
        useHistoryStore.getState().clear();
        await Promise.all([a.connect(), b.connect()]);
        await settle();
        // The other page makes the three voices a group: the rows into them now cross its edge.
        expect((await b.edit(['group group.1 g v1 v2 v3'])).ok).toBe(true);
        await until('A has the group and its kind', () => Boolean(a.patch.nodes.get('g') && a.kinds.get(a.patch.nodes.get('g')!.kind)));
        await settle();
    }, 120_000);

    afterAll(async () => {
        if (a?.status === 'live') await a.request('stop');
        a?.close();
        b?.close();
        binding?.detach();
        engine?.kill();
        useHistoryStore.getState().clear();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('rows dropped on three instruments, one after another, give each its own row', async () => {
        for (const target of ['lead', 'mid', 'low']) expect(await dropBundle(binding, { source: 'solo', outputs: ROWS, wires: [], from: [] }, target)).toBe(true);
        await settle();
        expect(into('lead')).toEqual(['notes <- solo.row1']);
        expect(into('mid')).toEqual(['notes <- solo.row2']);
        expect(into('low')).toEqual(['notes <- solo.row3']);
        expect(history().entries.map((e) => e.label)).toEqual(['Connect', 'Connect', 'Connect']);
        // One wire a pair: three plain cables, no rope.
        expect(ropes().filter((rope) => rope.sourceNodeId === 'solo')).toEqual([]);
        // A fourth drop finds every row out already and the notes taken: nothing is asked.
        expect(await dropBundle(binding, { source: 'solo', outputs: ROWS, wires: [], from: [] }, 'lead')).toBe(false);
        expect(history().entries).toHaveLength(3);
    });

    it('shows the three rows into the group as one cable, and deletes it as one step', async () => {
        const [rope] = ropes().filter((r) => r.sourceNodeId === 'keys');
        expect(rope?.targetNodeId).toBe('g');
        expect(rope!.wires.map((w) => w.sourcePortId)).toEqual(ROWS);
        const ids = rope!.wires.map((w) => w.id);
        useGraphStore.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set(ids) });
        store().deleteSelected();
        await settle();
        expect(into('g')).toEqual([]);
        expect(history().entries.at(-1)?.label).toBe('Delete');
        await until('B hears the rows go', () => ![...b.patch.wires.keys()].some((to) => to.startsWith('g.')));
        history().undo();
        await settle();
        expect(into('g')).toHaveLength(3);
        expect(ropes().find((r) => r.sourceNodeId === 'keys')?.wires).toHaveLength(3);
        // Undone whole; a redo deletes it whole again.
        history().redo();
        await settle();
        expect(into('g')).toEqual([]);
    });

    it('wires the rows to the group from the handle in one step, in order to its inputs', async () => {
        const before = history().entries.length;
        expect(await dropBundle(binding, { source: 'keys', outputs: ROWS, wires: [], from: [] }, 'g')).toBe(true);
        await settle();
        const inputs = groupInputs('g');
        expect(into('g')).toEqual(inputs.map((input, at) => `${input} <- keys.row${at + 1}`).sort());
        expect(history().entries).toHaveLength(before + 1);
        history().undo();
        await settle();
        expect(into('g')).toEqual([]);
        history().redo();
        await settle();
        expect(into('g')).toHaveLength(3);
    });

    it('moves the cable to another node of the group as one step, and back with one undo', async () => {
        expect((await b.edit(['node h group.1'])).ok).toBe(true);
        await until('A has h', () => a.patch.nodes.has('h'));
        await settle();
        // Picked up as the canvas does: the rope's wires, and what each comes from now.
        const rope = ropes().find((r) => r.sourceNodeId === 'keys' && r.targetNodeId === 'g')!;
        const picked = ropeInHand('keys', rope.wires);
        const before = into('g');
        expect(before).toHaveLength(3);
        expect(await dropBundle(binding, picked, 'h')).toBe(true);
        await settle();
        expect(into('g')).toEqual([]);
        // The same kind: each row to the input of its name, from the output it came from before the move.
        expect(into('h')).toEqual(before);
        expect(history().entries.at(-1)?.label).toBe('Move cable');
        history().undo();
        await settle();
        expect(into('h')).toEqual([]);
        expect(into('g')).toHaveLength(3);
    });

    it('refuses to undo the move when the other page changed one of its wires since', async () => {
        history().redo();
        await settle();
        const moved = [...patch().wires.keys()].filter((to) => to.startsWith('h.'));
        expect(moved).toHaveLength(3);
        expect((await b.edit([`unwire ${moved[1]}`])).ok).toBe(true);
        await until('A hears B', () => !a.patch.wires.has(moved[1]!));
        const refusals = notices.length;
        history().undo();
        await settle();
        expect(notices.slice(refusals).map((n) => n.text).join('\n')).toContain('Not undone');
        // Nothing of the step was taken back: B's change and the two other wires stay.
        expect(into('h')).toHaveLength(2);
        expect(into('g')).toEqual([]);
    });

    it('refuses a move whose wires another page rewired from elsewhere while it was in hand', async () => {
        // After the refused undo, two of the rows still go into h: one cable.
        const rope = ropes().find((r) => r.sourceNodeId === 'keys' && r.targetNodeId === 'h')!;
        expect(rope.wires).toHaveLength(2);
        const picked = ropeInHand('keys', rope.wires);
        // While it is in hand, B wires both of those inputs from another keyboard instead.
        const lines = ['node k2 keys.in'];
        for (const wire of rope.wires) lines.push(`unwire h.${wire.targetPortId}`, `wire k2.${wire.sourcePortId} -> h.${wire.targetPortId}`);
        expect((await b.edit(lines)).ok).toBe(true);
        await until('A hears B', () => rope.wires.every((wire) => a.patch.wires.get(`h.${wire.targetPortId}`)?.startsWith('k2.')));
        await settle();
        const steps = history().entries.length;
        const now = into('h');
        expect(await dropBundle(binding, picked, 'g')).toBe(false);
        await settle();
        // Nothing moved: B's wires stay where B put them, and no step was taken.
        expect(into('h')).toEqual(now);
        expect(into('g')).toEqual([]);
        expect(history().entries).toHaveLength(steps);
    });

    it('shows an old keyboard\'s rows into a container as one cable once imported', async () => {
        const made = await planImport(binding, readFileSync(join(__dirname, 'fixtures/old/rows-into-a-box.project.openjammer'), 'utf8'));
        const report = await applyImport(binding, made);
        await settle();
        expect(report.refused).toEqual([]);
        expect(report.groups).toHaveLength(1);
        const group = report.groups[0]!.id;
        const keys = report.carried.find((c) => c.type === 'keyboard')!.id;
        const rope = ropes().find((r) => r.sourceNodeId === keys && r.targetNodeId === group);
        expect(rope?.wires.map((w) => w.sourcePortId)).toEqual(ROWS);
        expect(into(group)).toHaveLength(3);
    });
});
