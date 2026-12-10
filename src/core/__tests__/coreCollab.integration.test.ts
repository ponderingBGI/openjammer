/**
 * Two pages on one real engine: `oj serve <copy of an example> --ws`, page A
 * with the graph store attached as the React app has it, page B a second
 * session as another window would be. Edits made on either show on the other
 * without a reload, A's undo takes back only A's edits and refuses when B has
 * changed the same thing since, and each sees the other's presence come and go.
 * The patch file on disk is what is checked, as the engine writes it.
 *
 * Needs the `oj` binary: `cd core && cargo build -p oj`. Without it this file
 * skips, and says so.
 */

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { attachCorePresence } from '../corePresence';
import { createCorePresenceStore, type CorePresenceStore } from '../corePresenceStore';
import { _resetCoreModeForTests } from '../coreSwitch';
import { docFromLines, type CoreDoc } from '../protocol';
import { NodeSocket } from './nodeSocket';

const CORE = join(process.cwd(), 'core');
// The newest build: a release binary left from before must not stand in for the one just built.
const OJ = ['target/debug/oj', 'target/release/oj']
    .map((path) => join(CORE, path))
    .filter((path) => existsSync(path))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

if (!OJ) {
    console.warn('[core integration] skipped: no oj binary. Build it with `cd core && cargo build -p oj`.');
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, done: () => boolean, ms = 20_000): Promise<void> {
    const end = Date.now() + ms;
    while (!done()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(25);
    }
}

describe.skipIf(!OJ)('two pages on one served patch', () => {
    let dir = '';
    let patchFile = '';
    let engine: ChildProcess | null = null;
    let a: CoreSession;
    let b: CoreSession;
    let binding: CoreGraphBinding;
    let presenceA: CorePresenceStore;
    let presenceB: CorePresenceStore;
    const leave: Array<() => void> = [];
    const notices: CoreNotice[] = [];

    const patch = (): CoreDoc => docFromLines(readFileSync(patchFile, 'utf8').split('\n'));
    const store = () => useGraphStore.getState();
    const history = () => useHistoryStore.getState();
    const settle = async () => {
        await binding.idle();
        await wait(50);
        await binding.idle();
    };
    const freq = () => patch().nodes.get('osc')?.sets.get('freq');

    beforeAll(async () => {
        _resetCoreModeForTests(true);
        dir = mkdtempSync(join(tmpdir(), 'oj-collab-'));
        patchFile = join(dir, 'wobble.oj');
        copyFileSync(join(CORE, 'examples/wobble.oj'), patchFile);
        engine = spawn(OJ!, ['serve', patchFile, '--ws', '127.0.0.1:0'], { cwd: dir, stdio: ['ignore', 'pipe', 'pipe'] });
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
        presenceA = createCorePresenceStore();
        presenceB = createCorePresenceStore();
        leave.push(attachCorePresence(a, { store: presenceA, storage: null }), attachCorePresence(b, { store: presenceB, storage: null }));
        useHistoryStore.getState().clear();
        await Promise.all([a.connect(), b.connect()]);
        await settle();
    }, 120_000);

    afterAll(async () => {
        for (const off of leave) off();
        if (a?.status === 'live') await a.request('stop');
        a?.close();
        b?.close();
        binding?.detach();
        engine?.kill();
        useHistoryStore.getState().clear();
        _resetCoreModeForTests(undefined);
        if (dir) rmSync(dir, { recursive: true, force: true });
    });

    it('shows each page the other\'s edits without a reload', async () => {
        expect(await binding.setInput('osc', 'freq', '220', 'Set freq')).toBe(true);
        await until('B hears A\'s set', () => b.patch.nodes.get('osc')?.sets.get('freq') === '220');
        expect(freq()).toBe('220');

        expect((await b.edit(['set osc.level 0.3', 'layout node osc place x=500 y=40'])).ok).toBe(true);
        await until('A\'s store shows B\'s edits', () => store().nodes.get('osc')?.position.x === 500);
        expect(store().nodes.get('osc')!.data).toMatchObject({ level: 0.3 });

        expect((await b.edit(['node extra ctl.lfo rate=3', 'wire extra.value -> sweep.value'])).ok).toBe(false);
        // Refused as one edit (sweep.value is wired already): nothing of it is anywhere.
        await settle();
        expect(store().nodes.has('extra')).toBe(false);
        expect(patch().nodes.has('extra')).toBe(false);
    });

    it('takes back only A\'s own edit when A undoes', async () => {
        expect(history().entries.map((e) => e.label)).toEqual(['Set freq']);
        history().undo();
        await settle();
        expect(freq()).toBe('110');
        expect(patch().nodes.get('osc')!.sets.get('level')).toBe('0.3');
        await until('B sees the undo', () => b.patch.nodes.get('osc')?.sets.get('freq') === '110');
    });

    it('refuses to undo what B changed since, and leaves B\'s change in the file', async () => {
        history().redo();
        await settle();
        expect(freq()).toBe('220');
        expect((await b.edit(['set osc.freq 440'])).ok).toBe(true);
        await until('A hears B', () => a.patch.nodes.get('osc')?.sets.get('freq') === '440');
        history().undo();
        await settle();
        expect(freq()).toBe('440');
        expect(history().cursor).toBe(1);
        expect(notices.at(-1)?.text).toContain('Not undone: osc.freq was changed elsewhere');
    });

    it('shows a group made on one page, and taken apart on the other, on both', async () => {
        useGraphStore.setState({ selectedNodeIds: new Set(['osc']), selectedConnectionIds: new Set() });
        const id = await binding.groupSelected();
        expect(id).toBeTruthy();
        const kind = a.patch.nodes.get(id!)!.kind;
        await until('B has the group and its kind', () => b.patch.nodes.get(id!)?.kind === kind && b.kinds.has(kind));
        expect(b.patch.nodes.has('osc')).toBe(false);

        expect((await b.edit([`ungroup ${id}`])).ok).toBe(true);
        await until('A\'s store shows osc again', () => store().nodes.has('osc') && !store().nodes.has(id!));
        expect(patch().nodes.has('osc')).toBe(true);
        // The group A made was taken apart by B: A's undo of it is refused, not replayed over B's.
        history().undo();
        await settle();
        expect(notices.at(-1)?.text).toContain('Not undone');
        expect(patch().nodes.has('osc')).toBe(true);
    });

    it('refuses to undo a group while the other page has changed what is inside it', async () => {
        useGraphStore.setState({ selectedNodeIds: new Set(['osc', 'lp']), selectedConnectionIds: new Set() });
        const id = await binding.groupSelected();
        expect(id).toBeTruthy();
        const kind = a.patch.nodes.get(id!)!.kind;
        await until('A reads the inside of its group', () => a.insides.has(kind));
        const was = a.insides.get(kind)!.patch.nodes.get('osc')!.sets.get('freq')!;
        expect((await b.edit([`inside ${kind} set osc.freq 330`])).ok).toBe(true);
        await until('A hears B inside the group', () => a.insides.get(kind)?.patch.nodes.get('osc')?.sets.get('freq') === '330');
        history().undo();
        await settle();
        expect(notices.at(-1)?.text).toContain(`Not undone: what is inside ${kind} was changed elsewhere`);
        expect(patch().nodes.has(id!)).toBe(true);
        expect(patch().nodes.has('osc')).toBe(false);

        // Put back as A left it, the group is A's to take back.
        expect((await b.edit([`inside ${kind} set osc.freq ${was}`])).ok).toBe(true);
        await until('A hears it put back', () => a.insides.get(kind)?.patch.nodes.get('osc')?.sets.get('freq') === was);
        const refusals = notices.length;
        history().undo();
        await settle();
        expect(notices.slice(refusals)).toEqual([]);
        expect(patch().nodes.has(id!)).toBe(false);
        expect(patch().nodes.get('osc')?.sets.get('freq')).toBe(was);
        history().redo();
        await settle();
        expect(notices.slice(refusals)).toEqual([]);
        expect(patch().nodes.get(id!)?.kind).toBe(kind);
    });

    it('refuses to undo a port of a group while the other page has changed that port', async () => {
        let id = [...a.patch.nodes].find(([, node]) => node.kind.startsWith('group'))?.[0] ?? null;
        if (!id) {
            useGraphStore.setState({ selectedNodeIds: new Set(['osc', 'lp']), selectedConnectionIds: new Set() });
            id = await binding.groupSelected();
        }
        const kind = a.patch.nodes.get(id!)!.kind;
        const manifest = () => readFileSync(join(dir, 'kinds', kind, 'kind.oj'), 'utf8');
        const lead = await binding.applyEdit(() => [`inside ${kind} out audio2 stream audio <- osc.audio`], 'Lead out');
        expect(lead.ok).toBe(true);
        expect((await b.edit([`inside ${kind} out audio2 stream audio <- lp.audio`])).ok).toBe(true);
        await until('A reads the port as B left it', () => a.kinds.get(kind)?.out.find((p) => p.name === 'audio2')?.inside?.[0] === 'lp.audio');
        history().undo();
        await settle();
        expect(notices.at(-1)?.text).toContain(`Not undone: the output audio2 of ${kind} was changed elsewhere`);
        expect(manifest()).toMatch(/^out audio2 stream audio <- lp\.audio$/m);
    });

    it('undoes a group made and edited inside in one edit, with nobody else touching it', async () => {
        expect((await b.edit(['node n1 audio.saw freq=110'])).ok).toBe(true);
        await until('A has n1', () => a.patch.nodes.has('n1'));
        const refusals = notices.length;
        const made = await binding.applyEdit(() => ['group group.77 g1 n1', 'inside group.77 set n1.freq 330'], 'Group and tune');
        expect(made.ok).toBe(true);
        await until('A reads the inside of the group', () => a.insides.get('group.77')?.patch.nodes.get('n1')?.sets.get('freq') === '330');
        await settle();
        history().undo();
        await settle();
        expect(notices.slice(refusals)).toEqual([]);
        expect(patch().nodes.has('g1')).toBe(false);
        expect(patch().nodes.get('n1')?.sets.get('freq')).toBe('110');
    });

    it('refuses to undo a group whose inside cannot be read again, and keeps the history', async () => {
        expect((await b.edit(['node n2 audio.saw freq=110'])).ok).toBe(true);
        await until('A has n2', () => a.patch.nodes.has('n2'));
        expect((await binding.applyEdit(() => ['group group.78 g2 n2'], 'Group')).ok).toBe(true);
        await until('A reads the inside of the group', () => a.insides.has('group.78'));
        await settle();
        const cursor = history().cursor;
        // The engine came back and the inside is not read any more, nor can it be.
        a.insides.delete('group.78');
        const stubbed = a as unknown as { readInside: (kind: string) => Promise<null> };
        stubbed.readInside = async () => null;
        try {
            history().undo();
            await settle();
            expect(notices.at(-1)?.text).toContain('Not undone: what is inside group.78 could not be read');
            expect(history().cursor).toBe(cursor);
            expect(patch().nodes.has('g2')).toBe(true);
        } finally {
            delete (a as unknown as { readInside?: unknown }).readInside;
        }
        // Read again, nothing changed: the undo goes.
        const refusals = notices.length;
        history().undo();
        await settle();
        expect(notices.slice(refusals)).toEqual([]);
        expect(patch().nodes.has('g2')).toBe(false);
        expect(patch().nodes.has('n2')).toBe(true);
    });

    it('undoes two ports of one kind added in one edit, read only after both', async () => {
        const id = [...a.patch.nodes].find(([, node]) => node.kind.startsWith('group.'))![0];
        const kind = a.patch.nodes.get(id)!.kind;
        const manifest = () => readFileSync(join(dir, 'kinds', kind, 'kind.oj'), 'utf8');
        const inside = a.insides.get(kind) ?? (await a.readInside(kind));
        const outs = [...inside!.patch.nodes].filter(([, node]) => node.kind.startsWith('audio.')).map(([name]) => name);
        expect(outs.length).toBeGreaterThan(0);
        // A slow reading of the kinds: none comes between the two ports.
        const stubbed = a as unknown as { loadKinds: () => Promise<null> };
        stubbed.loadKinds = async () => null;
        let lead;
        try {
            lead = await binding.applyEdit(() => [`inside ${kind} out p1 stream audio <- ${outs[0]}.audio`, `inside ${kind} out p2 stream audio <- ${outs.at(-1)}.audio`], 'Two outs');
        } finally {
            delete (a as unknown as { loadKinds?: unknown }).loadKinds;
        }
        expect(lead.ok).toBe(true);
        await a.loadKinds();
        await settle();
        expect(manifest()).toMatch(/^out p2 /m);
        const refusals = notices.length;
        history().undo();
        await settle();
        expect(notices.slice(refusals)).toEqual([]);
        expect(manifest()).not.toMatch(/^out p[12] /m);
    });

    it('refuses to undo a port when the kinds cannot be read again after someone else changed them', async () => {
        let id = [...a.patch.nodes].find(([, node]) => node.kind.startsWith('group.'))?.[0] ?? null;
        if (!id) {
            useGraphStore.setState({ selectedNodeIds: new Set(['osc', 'lp']), selectedConnectionIds: new Set() });
            id = await binding.groupSelected();
        }
        const kind = a.patch.nodes.get(id!)!.kind;
        const inside = a.insides.get(kind) ?? (await a.readInside(kind));
        const out = [...inside!.patch.nodes].find(([, node]) => node.kind.startsWith('audio.'))![0];
        expect((await binding.applyEdit(() => [`inside ${kind} out p3 stream audio <- ${out}.audio`], 'Out')).ok).toBe(true);
        await until('A reads the new port', () => a.kinds.get(kind)?.out.some((p) => p.name === 'p3') === true);
        await settle();
        const cursor = history().cursor;
        const stubbed = a as unknown as { loadKinds: () => Promise<null> };
        stubbed.loadKinds = async () => null;
        try {
            expect((await b.edit([`inside ${kind} remove out p3`])).ok).toBe(true);
            await wait(100);
            history().undo();
            await settle();
            expect(notices.at(-1)?.text).toContain(`Not undone: the output p3 of ${kind} could not be read`);
            expect(history().cursor).toBe(cursor);
        } finally {
            delete (a as unknown as { loadKinds?: unknown }).loadKinds;
        }
        // Read again: B took the port away, so it stays away.
        history().undo();
        await settle();
        expect(notices.at(-1)?.text).toContain(`Not undone: the output p3 of ${kind} was changed elsewhere`);
        expect(history().cursor).toBe(cursor);
    });

    it('deletes on one page and shows it gone on the other', async () => {
        expect((await b.edit(['del lfo'])).ok).toBe(true);
        await until('A\'s store lets lfo and its wire go', () => !store().nodes.has('lfo') && !store().connections.has('sweep.value'));
    });

    it('shows each page who else is here, and lets them go', async () => {
        presenceA.getState().setName('Ann');
        presenceA.getState().setCursor({ x: 10, y: 20 });
        presenceB.getState().setName('Bob');
        await until('each sees the other', () =>
            presenceB.getState().peers.some((p) => p.name === 'Ann' && p.cursor?.y === 20) && presenceA.getState().peers.some((p) => p.name === 'Bob'));
        expect(existsSync(`${patchFile}.log`)).toBe(false);
        expect(readFileSync(patchFile, 'utf8')).not.toContain('Ann');
        b.close();
        await until('Bob is gone for A', () => presenceA.getState().peers.length === 0);
    });
});
