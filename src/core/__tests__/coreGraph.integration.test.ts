/**
 * The adapter against a real engine: `oj serve <copy of an example> --ws`, the
 * graph store attached to it, and the player's intents driven through the
 * store's own actions. Every assertion reads the patch and layout FILES on disk,
 * because the engine writes them and that is what the switch promises.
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
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { NodeSocket } from './nodeSocket';
import { CORE, OJ, skipWithoutOj } from './ojBinary';
import './kindsRun';
import { docFromLines, type CoreDoc } from '../protocol';
import { getCommand, type ActionCtx } from '../../store/commandRegistry';
import { kindActionId } from '../kindActions';
import { beginConnectionFrom, completeConnectionAt } from '../../components/Nodes/connectionVerbs';

const SKIP = skipWithoutOj();

// The tests run from the repository root (`bun run test`).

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

describe.skipIf(SKIP)('the graph store on a served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let session: CoreSession;
    let binding: CoreGraphBinding;
    const notices: CoreNotice[] = [];
    let engineLog = '';

    const patch = (): CoreDoc => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const layout = (): CoreDoc => (existsSync(`${patchFile}.layout`) ? docFromLines(readFileSync(`${patchFile}.layout`, 'utf8').split('\n')) : docFromLines([]));
    const store = () => useGraphStore.getState();
    const settle = () => binding.idle();

    beforeAll(async () => {
        dir = mkdtempSync(join(tmpdir(), 'oj-adapter-'));
        patchFile = join(dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), patchFile);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
        engine.stdout!.on('data', (chunk) => (engineLog += String(chunk)));
        engine.stderr!.on('data', (chunk) => (engineLog += String(chunk)));
        const door = await until('the WebSocket door file', () => {
            const text = existsSync(`${patchFile}.ws`) ? readFileSync(`${patchFile}.ws`, 'utf8').trim() : '';
            return text.includes(' ') ? text : undefined;
        });
        const [url, word] = door.split(/\s+/) as [string, string];
        session = new CoreSession({ url, word, socket: (at) => new NodeSocket(at), reconnect: false });
        binding = attachCoreGraph(session);
        binding.onNotice((notice) => notices.push(notice));
        useHistoryStore.getState().clear();
        await session.connect();
        await settle();
    }, 90_000);

    afterAll(async () => {
        if (session?.status === 'live') await session.request('stop');
        session?.close();
        binding?.detach();
        engine?.kill();
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('shows the example patch with its nodes, wires and faces', () => {
        expect(engineLog).toContain('serving');
        const nodes = store().nodes;
        expect([...nodes.keys()]).toEqual(['lfo', 'sweep', 'osc', 'lp', 'out']);
        expect(nodes.get('out')!.type).toBe('speaker');
        expect(nodes.get('lp')!.pluginId).toBe('core:audio.lowpass');
        expect(nodes.get('osc')!.data).toMatchObject({ freq: 110, level: 0.4 });
        expect([...store().connections.keys()].sort()).toEqual(['lp.audio', 'lp.cutoff', 'out.audio', 'sweep.value']);
        expect(store().connectionsByNode.get('lp')!.size).toBe(3);
    });

    it('puts a deleted node back where it was seen, in a patch with no places written yet', async () => {
        const seen = () => Object.fromEntries([...store().nodes].map(([id, node]) => [id, node.position]));
        const before = seen();
        expect(layout().nodes.size).toBe(0);
        store().selectNodes(['lp']);
        store().deleteSelected();
        await settle();
        // The others are written where they stand: the page lays out by the wires, and two of those went too.
        expect([...layout().nodes.keys()].sort()).toEqual(['lfo', 'osc', 'out', 'sweep']);
        const { lp: _gone, ...others } = before;
        expect(seen()).toEqual(others);
        useHistoryStore.getState().undo();
        await settle();
        expect(seen()).toEqual(before);
        expect(patch().wires.get('out.audio')).toBe('lp.audio');
        useHistoryStore.getState().clear();
    });

    it('adds a node, connects it and sets a value, each written to the patch file', async () => {
        const id = await binding.addKind('audio.filter', { x: 600, y: 80 });
        expect(id).toBe('filter');
        await settle();
        expect(patch().nodes.get('filter')!.kind).toBe('audio.filter');
        expect(layout().nodes.get('filter')).toEqual({ kind: 'place', sets: new Map([['x', '600'], ['y', '80']]) });
        // The first place written keeps the paper as it is seen: every node the
        // page laid out gets its place in the same edit.
        for (const id of ['lfo', 'sweep', 'osc', 'lp', 'out']) expect(layout().nodes.get(id)?.kind, id).toBe('place');
        expect(store().nodes.get('filter')!.type).toBe('effect');

        expect(store().addConnection('osc', 'audio', 'filter', 'audio')).toBe('filter.audio');
        await settle();
        expect(patch().wires.get('filter.audio')).toBe('osc.audio');
        expect(store().connections.get('filter.audio')!.type).toBe('audio');

        store().updateNodeData('filter', { cutoff: 800 });
        await settle();
        expect(patch().nodes.get('filter')!.sets.get('cutoff')).toBe('800');
        expect(store().nodes.get('filter')!.data).toMatchObject({ cutoff: 800 });
        expect(useHistoryStore.getState().entries).toHaveLength(3);
    });

    it('turns a knob as one gesture: many sets, one undo step', async () => {
        store().beginGesture();
        for (const value of [0.5, 1, 2, 3]) store().updateNodeData('osc', { level: value / 4 });
        store().endGesture();
        await settle();
        expect(patch().nodes.get('osc')!.sets.get('level')).toBe('0.75');
        const entries = useHistoryStore.getState().entries;
        expect(entries).toHaveLength(4);
        useHistoryStore.getState().undo();
        await settle();
        expect(patch().nodes.get('osc')!.sets.get('level')).toBe('0.4');
        useHistoryStore.getState().redo();
        await settle();
        expect(patch().nodes.get('osc')!.sets.get('level')).toBe('0.75');
    });

    it('moves a node: the place goes to the layout file', async () => {
        const was = layout().nodes.get('lp')!.sets.get('x');
        // The first step of a gesture is sent at once, and the engine is a
        // process of its own: left running, it may write that step before
        // the check below. Held still, it has surely not answered.
        engine!.kill('SIGSTOP');
        try {
            store().beginGesture();
            for (const x of [100, 150, 200]) store().moveNodes(new Map([['lp', { x, y: 333 }]]));
            store().endGesture();
            // Under the hand at once (the next microtask), before the engine has answered.
            await Promise.resolve();
            expect(store().nodes.get('lp')!.position).toEqual({ x: 200, y: 333 });
            expect(layout().nodes.get('lp')!.sets.get('x')).toBe(was);
        } finally {
            engine!.kill('SIGCONT');
        }
        await settle();
        const places = layout();
        expect(places.nodes.get('lp')!.sets.get('x')).toBe('200');
        expect(places.nodes.get('lp')!.sets.get('y')).toBe('333');
        for (const id of ['lfo', 'sweep', 'osc', 'out', 'filter']) expect(places.nodes.get(id)?.kind, id).toBe('place');
        expect(store().nodes.get('lp')!.position).toEqual({ x: 200, y: 333 });
    });

    it('undoes with the engine\'s own undo lines, last edit first', async () => {
        const history = useHistoryStore.getState();
        const moved = layout().nodes.get('lp')!.sets.get('x');
        // Held still, the engine has surely not answered: the card is back all the same.
        engine!.kill('SIGSTOP');
        try {
            history.undo(); // the move
            for (let turn = 0; turn < 20 && store().nodes.get('lp')!.position.x === 200; turn++) await Promise.resolve();
            expect(store().nodes.get('lp')!.position.x).not.toBe(200);
            expect(layout().nodes.get('lp')!.sets.get('x')).toBe('200');
        } finally {
            engine!.kill('SIGCONT');
        }
        await settle();
        expect(moved).toBe('200');
        expect(layout().nodes.get('lp')!.sets.get('x')).not.toBe('200');
        history.undo(); // the knob turn
        history.undo(); // the set
        await settle();
        expect(patch().nodes.get('osc')!.sets.get('level')).toBe('0.4');
        expect(patch().nodes.get('filter')!.sets.has('cutoff')).toBe(false);
        history.undo(); // the wire
        await settle();
        expect(patch().wires.has('filter.audio')).toBe(false);
        expect(store().connections.has('filter.audio')).toBe(false);
        history.redo();
        history.redo();
        await settle();
        expect(patch().wires.get('filter.audio')).toBe('osc.audio');
        expect(patch().nodes.get('filter')!.sets.get('cutoff')).toBe('800');
    });

    it('says why the engine refused, and leaves the file as it was', async () => {
        const before = readFileSync(patchFile, 'utf8');
        const entries = useHistoryStore.getState().entries.length;
        // A number into a sound input: the engine refuses the wire. Connecting
        // first unwires what fed lp.audio, and that is taken back too.
        store().addConnection('lfo', 'value', 'lp', 'audio');
        await settle();
        expect(notices.at(-1)).toMatchObject({ level: 'refused', node: 'lp' });
        expect(notices.at(-1)!.text).toMatch(/lfo\.value/);
        expect(patch().wires.get('lp.audio')).toBe('osc.audio');
        expect(store().connections.get('lp.audio')!.sourceNodeId).toBe('osc');
        expect(useHistoryStore.getState().entries.length).toBe(entries);
        // The unwire and the wire that were taken back are lines in the file;
        // what the file BUILDS is unchanged.
        expect(docFromLines(readFileSync(patchFile, 'utf8').split('\n'))).toEqual(docFromLines(before.split('\n')));

    });

    it('deletes what is chosen, place and all, and follows an edit made by someone else', async () => {
        useGraphStore.setState({ selectedNodeIds: new Set(['filter']), selectedConnectionIds: new Set() });
        store().deleteSelected();
        await settle();
        expect(patch().nodes.has('filter')).toBe(false);
        expect(layout().nodes.has('filter')).toBe(false);

        const other = new CoreSession({ url: session.url, word: (session as unknown as { word: string }).word, socket: (at) => new NodeSocket(at), reconnect: false, autoLoad: false });
        await other.connect();
        await other.edit(['set sweep.high 3000']);
        other.close();
        await until('the edit from the other client', () => (store().nodes.get('sweep')!.data.high === 3000 ? true : undefined), 5000);
        expect(patch().nodes.get('sweep')!.sets.get('high')).toBe('3000');
    });

    it('duplicates and pastes as one edit each, one undo step each, with the copies chosen', async () => {
        const entries = useHistoryStore.getState().entries.length;
        useGraphStore.setState({ selectedNodeIds: new Set(['osc', 'lp']), selectedConnectionIds: new Set() });
        store().duplicateSelected();
        await settle();
        expect(patch().nodes.get('osc2')).toMatchObject({ kind: 'audio.saw' });
        expect(patch().wires.get('lp2.audio')).toBe('osc2.audio');
        expect(patch().wires.get('lp2.cutoff')).toBe('sweep.value');
        // Clear of the originals, as far from each other as they are, written down as a place.
        const place = (id: string) => store().nodes.get(id)!.position;
        expect(layout().nodes.get('lp2')!.sets.get('x')).toBe(String(place('lp2').x));
        expect(place('lp2').x - place('osc2').x).toBeCloseTo(place('lp').x - place('osc').x, 0);
        expect(place('lp2').y - place('osc2').y).toBeCloseTo(place('lp').y - place('osc').y, 0);
        expect(Math.min(place('lp2').y, place('osc2').y)).toBeGreaterThan(Math.max(place('lp').y, place('osc').y) + 40);
        expect([...store().selectedNodeIds].sort()).toEqual(['lp2', 'osc2']);
        expect(useHistoryStore.getState().entries.length).toBe(entries + 1);

        store().copySelected();
        store().pasteClipboard({ x: 900, y: 900 });
        await settle();
        expect(patch().wires.get('lp3.audio')).toBe('osc3.audio');
        expect([...store().selectedNodeIds].sort()).toEqual(['lp3', 'osc3']);
        expect(useHistoryStore.getState().entries.length).toBe(entries + 2);

        useHistoryStore.getState().undo();
        useHistoryStore.getState().undo();
        await settle();
        for (const id of ['osc2', 'lp2', 'osc3', 'lp3']) {
            expect(patch().nodes.has(id), id).toBe(false);
            expect(layout().nodes.has(id), id).toBe(false);
        }
        expect(patch().wires.get('lp.audio')).toBe('osc.audio');
    });

    it('writes text and colour inputs, and marks inputs a wire drives', async () => {
        const join = (await binding.addKind('text.join', { x: 0, y: 900 }))!;
        const plasma = (await binding.addKind('picture.plasma', { x: 300, y: 900 }))!;
        store().updateNodeData(join, { a: 'say "hi"' });
        store().updateNodeData(plasma, { low: [1, 0.5, 0, 1] });
        await settle();
        expect(patch().nodes.get(join)!.sets.get('a')).toBe('"say \\"hi\\""');
        // Written as the engine writes it: an opaque colour has three parts.
        expect(patch().nodes.get(plasma)!.sets.get('low')).toBe('1,0.5,0');
        expect(store().nodes.get(join)!.data).toMatchObject({ a: 'say "hi"' });
        expect(store().nodes.get('lp')!.data.coreDriven).toMatchObject({ cutoff: 'sweep.value' });
    });

    it('offers every kind the engine has by its name, and picking one adds and chooses it', async () => {
        const add = getCommand(kindActionId('ctl.lfo'))!;
        expect(add).toMatchObject({ title: 'Add LFO', group: 'Control' });
        add.run({ point: { x: 9000, y: 700 }, selectedIds: [] as string[] } as unknown as ActionCtx);
        await until('the lfo that was picked', () => (store().nodes.has('lfo2') ? true : undefined), 5000);
        await settle();
        expect(patch().nodes.get('lfo2')!.kind).toBe('ctl.lfo');
        expect(layout().nodes.get('lfo2')!.sets.get('y')).toBe('700');
        // Picking chooses the node when its own add answers, which is a few
        // ticks after the binding goes idle (both wait on the same idle, the add
        // first, then its caller): wait for the choice itself, not for idle.
        await until('the lfo chosen', () => (store().selectedNodeIds.has('lfo2') ? true : undefined), 5000);
        expect([...store().selectedNodeIds]).toEqual(['lfo2']);
    });

    it('makes instruments, the input, the recorder and the looper, asked for at once, and writes what a face sets', async () => {
        const kinds = ['audio.voice', 'audio.sampler', 'audio.in', 'audio.recorder', 'audio.looper', 'audio.width'];
        const made = await Promise.all(kinds.map((kind, n) => binding.addKind(kind, { x: 40 + 260 * n, y: 1200 }, n === 0 ? new Map([['family', 8], ['transpose', -12]]) : undefined)));
        await settle();
        expect(made.map((id) => patch().nodes.get(id!)?.kind)).toEqual(kinds);
        expect(Object.fromEntries(patch().nodes.get(made[0]!)!.sets)).toEqual({ family: '8', transpose: '-12' });
        // The width face reads and writes the kind's input.
        store().updateNodeData(made[5]!, { width: 1.5 });
        await settle();
        expect(patch().nodes.get(made[5]!)!.sets.get('width')).toBe('1.5');
        // The speaker's mute is the audio.out input, written to the patch.
        store().updateNodeData('out', { isMuted: true });
        await settle();
        expect(patch().nodes.get('out')!.sets.get('mute')).toBe('1');
        expect(store().nodes.get('out')!.data).toMatchObject({ isMuted: true });
    });

    it('drags an effect\'s output to the speaker: the effect feeds it, and its own input cable stays', async () => {
        // audio.filter hears `audio` and makes `audio`, and already has a cable in.
        const fx = (await binding.addKind('audio.filter', { x: 600, y: 1500 }))!;
        await settle();
        store().addConnection('osc', 'audio', fx, 'audio');
        await settle();
        expect(patch().wires.get(`${fx}.audio`)).toBe('osc.audio');

        // The player's gesture: press on the effect's output socket, release on the speaker's input.
        const effect = store().nodes.get(fx)!;
        const output = effect.ports.find((p) => p.direction === 'output' && p.type === 'audio')!;
        beginConnectionFrom(effect, output.id);
        expect(completeConnectionAt(store().nodes.get('out')!, 'audio').ok).toBe(true);
        await settle();

        // It adds to what else the speaker plays, and what it hears itself is not played beside it.
        const played = [...store().connections.values()].filter((wire) => wire.targetNodeId === 'out' && wire.targetPortId === 'audio');
        expect(played.at(-1)).toMatchObject({ sourceNodeId: fx, sourcePortId: output.id });
        expect(played.map((wire) => wire.sourceNodeId)).not.toContain('osc');
        expect(patch().wires.get(`${fx}.audio`)).toBe('osc.audio');
    });

    it('gives two keyboards added before the engine answers two numbers', async () => {
        const [a, b] = (await Promise.all([binding.addKind('keys.in', { x: 0, y: 1800 }), binding.addKind('keys.in', { x: 300, y: 1800 })])) as [string, string];
        await settle();
        const keyOf = (id: string) => layout().nodes.get(id)?.sets.get('key');
        expect(patch().nodes.get(a)?.kind).toBe('keys.in');
        expect(patch().nodes.get(b)?.kind).toBe('keys.in');
        expect(keyOf(a)).toBeDefined();
        expect(keyOf(b)).toBeDefined();
        expect(keyOf(a)).not.toBe(keyOf(b));
    });

    it('puts two effects inserted on one wire at once one after the other, both in the sound', async () => {
        const from = patch().wires.get('out.audio');
        expect(from).toBeTruthy();
        const [first, second] = await Promise.all([binding.insertKind('audio.lowpass', 'out.audio'), binding.insertKind('audio.lowpass', 'out.audio')]);
        expect(first && second).toBeTruthy();
        expect(patch().wires.get(`${first}.audio`)).toBe(from);
        expect(patch().wires.get(`${second}.audio`)).toBe(`${first}.audio`);
        expect(patch().wires.get('out.audio')).toBe(`${second}.audio`);
        // Each stands between the two it joins, which make room for it.
        const x = (id: string) => store().nodes.get(id)!.position.x;
        const inOrder = (...ids: string[]) => {
            const order = ids.map(x);
            expect(order).toEqual([...order].sort((a, b) => a - b));
            expect(new Set(order).size).toBe(ids.length);
        };
        inOrder(first!, second!, 'out');
        // What comes first is several sounds that add up: one of their cables takes an effect as well.
        const cable = [...store().connections.values()].find((wire) => wire.targetNodeId === first && wire.type === 'audio')!;
        expect(patch().wires.get(`${first}.audio`)).not.toMatch(new RegExp(`^${cable.sourceNodeId}\\.`));
        const third = await binding.insertKind('audio.lowpass', cable.id);
        expect(patch().wires.get(cable.id)).toBe(`${third}.audio`);
        inOrder(cable.sourceNodeId, third!, first!, second!, 'out');
    });

    it('adds an effect in sight while a lead of a group\'s panel is chosen, which has no wire to go on', async () => {
        const [id] = patch().wires.get('out.audio')!.split('.');
        useGraphStore.setState({ selectedNodeIds: new Set([id!]) });
        const group = await binding.groupSelected();
        const lead = await until('a lead that carries sound', () => [...store().connections.values()].find((wire) => wire.type === 'audio' && wire.id.startsWith(`${group}/:`))?.id, 5000);
        useGraphStore.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set([lead]) });
        const before = new Set(patch().nodes.keys());
        void getCommand(kindActionId('audio.lowpass'))!.run({ targetKinds: ['global'], selectedIds: [] } satisfies ActionCtx);
        const added = await until('the effect', () => [...patch().nodes].find(([node]) => !before.has(node)), 5000);
        expect(added[1].kind).toBe('audio.lowpass');
    });

    it('keeps movement whole through a copy, a change of kind and a move to another dial, and undoes each', async () => {
        const text = () => [...[...patch().nodes].map(([id, { kind, sets }]) => `${id} ${kind} ${[...sets].sort().join(' ')}`), ...[...patch().wires].map(([to, from]) => `${from} -> ${to}`)].sort();
        const sways = () => [...patch().nodes].filter(([, { kind }]) => kind === 'ctl.sway').map(([id]) => id);
        const undone = async (was: string[]) => {
            useHistoryStore.getState().undo();
            await settle();
            expect(text()).toEqual(was);
        };
        const at = { x: 0, y: 3000 };
        const [lfo, lp, osc] = await Promise.all(['ctl.lfo', 'audio.lowpass', 'audio.saw'].map((kind, i) => binding.addKind(kind, { ...at, x: i * 400 })));
        await settle();
        const out = [...patch().nodes].find(([, { kind }]) => kind === 'audio.out')![0];
        store().addConnection(osc!, 'audio', lp!, 'audio');
        store().addConnection(lp!, 'audio', out, 'audio');
        await settle();
        const start = text();
        store().addConnection(lfo!, 'value', lp!, 'cutoff');
        await settle();
        const [sway] = sways();
        expect(patch().wires.get(`${lp}.cutoff`)).toBe(`${sway}.move`);
        const moved = text();

        // A copy of the effect has movement of its own, and neither is a card.
        store().selectNodes([lp!]);
        store().duplicateSelected();
        await settle();
        expect(sways()).toHaveLength(2);
        expect([...store().nodes.values()].filter((node) => node.pluginId === 'core:ctl.sway')).toEqual([]);
        await undone(moved);

        // A kind without that dial leaves no movement behind.
        await binding.swapKind(lp!, 'audio.reverb');
        await settle();
        expect(sways()).toEqual([]);
        await undone(moved);

        // The other dial swings as far as this one did.
        await session.request(`set ${sway}.depth 0.7`);
        await settle();
        const deeper = text();
        store().reconnectConnection(`${sway}.by`, lfo!, 'value', osc!, 'level');
        await settle();
        expect(sways().map((id) => patch().nodes.get(id)!.sets.get('depth'))).toEqual(['0.7']);
        expect(patch().wires.get(`${osc}.level`)).toBe(`${sways()[0]}.move`);
        await undone(deeper);

        await session.request(`set ${sway}.depth 0.3`);
        await undone(start);
    });
});
