/**
 * Several pages on one engine: each page is a `CoreSession`, all on one fake
 * engine that tells every client every op (`fakeEngine.ts`). One page has the
 * graph store attached, as the React app does; the other edits the way any
 * other page, an agent or `oj tell` would.
 *
 * What is checked: edits converge on every page without a reload; each page's
 * undo takes back only its own edits, and refuses (and says so) when what it
 * would take back was changed elsewhere since; presence comes and goes.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession } from '../CoreSession';
import { _resetCoreModeForTests } from '../coreSwitch';
import { attachCorePresence, pageLink, parsePresence, presenceFields, PRESENCE_BYTES } from '../corePresence';
import { createCorePresenceStore, readOwnSettings } from '../corePresenceStore';
import { docLines, FakeEngine } from './fakeEngine';

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(what: string, done: () => boolean, ms = 2000): Promise<void> {
    const end = Date.now() + ms;
    while (!done()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await wait(5);
    }
}

const open: CoreSession[] = [];
let binding: CoreGraphBinding | null = null;

async function page(engine: FakeEngine): Promise<CoreSession> {
    const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
    open.push(session);
    await session.connect();
    return session;
}

/** Page A with the graph store attached, and page B beside it. */
async function twoPages(engine = new FakeEngine()) {
    _resetCoreModeForTests(true);
    const a = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
    open.push(a);
    binding = attachCoreGraph(a);
    const notices: CoreNotice[] = [];
    binding.onNotice((n) => notices.push(n));
    useHistoryStore.getState().clear();
    await a.connect();
    await binding.idle();
    const b = await page(engine);
    return { engine, a, b, binding, notices };
}

/** Let every line in flight be heard and the store projected. */
async function settle() {
    for (let i = 0; i < 5; i++) await turn();
    await binding?.idle();
}

const rate = (engine: FakeEngine) => engine.patch.nodes.get('lfo')?.sets.get('rate');
const history = () => useHistoryStore.getState();
const undo = () => history().undo();
const redo = () => history().redo();

afterEach(() => {
    binding?.detach();
    binding = null;
    for (const session of open.splice(0)) session.close();
    useHistoryStore.getState().clear();
    _resetCoreModeForTests();
});

describe('two pages on one engine', () => {
    it('see each other\'s edits of the patch and the layout, and end up the same', async () => {
        const engine = new FakeEngine();
        const a = await page(engine);
        const b = await page(engine);
        const edits: Array<[CoreSession, string[]]> = [
            [a, ['node osc ctl.lfo rate=2']],
            [b, ['wire osc.value -> lfo.rate']],
            [a, ['set osc.rate 3', 'layout node osc place x=40 y=80']],
            [b, ['layout set osc.x 120', 'node extra ctl.lfo']],
            [a, ['unwire lfo.rate', 'del extra']],
            [b, ['del osc']],
        ];
        for (const [who, lines] of edits) {
            expect((await who.edit(lines)).ok).toBe(true);
            await settle();
            for (const session of [a, b]) {
                expect(docLines(session.patch)).toEqual(docLines(engine.patch));
                expect(docLines(session.layout)).toEqual(docLines(engine.layout));
            }
        }
        expect(docLines(engine.patch)).toEqual(['node lfo ctl.lfo rate=0.5']);
        // The layout is its own file: a node's place stays when the node goes.
        expect(docLines(engine.layout)).toEqual(['node osc place x=120 y=80']);
    });

    it('show the other page\'s edit in the graph store without a reload', async () => {
        const { b } = await twoPages();
        await b.edit(['node osc ctl.lfo rate=3', 'wire osc.value -> lfo.rate', 'layout node osc place x=300 y=120']);
        await settle();
        const store = useGraphStore.getState();
        expect(store.nodes.get('osc')?.position).toEqual({ x: 300, y: 120 });
        expect(store.connections.has('lfo.rate')).toBe(true);
        // Nothing of B's is in A's history.
        expect(history().entries).toEqual([]);

        await b.edit(['del osc']);
        await settle();
        expect(useGraphStore.getState().nodes.has('osc')).toBe(false);
        expect(useGraphStore.getState().connections.size).toBe(0);
    });

    it('undo on one page takes back only its own edit', async () => {
        const { engine, b, binding: ab } = await twoPages();
        await ab.setInput('lfo', 'rate', '2', 'Set rate');
        await b.edit(['node extra ctl.lfo']);
        await settle();
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(engine.patch.nodes.has('extra')).toBe(true);
        expect(history().cursor).toBe(0);
        // And redo puts it back.
        redo();
        await settle();
        expect(rate(engine)).toBe('2');
        expect(history().cursor).toBe(1);
    });

    it('refuses an undo when the other page changed the same input since, and says so', async () => {
        const { engine, b, binding: ab, notices } = await twoPages();
        await ab.setInput('lfo', 'rate', '2', 'Set rate');
        await b.edit(['set lfo.rate 7']);
        await settle();
        undo();
        await settle();
        expect(rate(engine)).toBe('7');
        expect(history().cursor).toBe(1);
        expect(notices.at(-1)).toMatchObject({ level: 'conflict' });
        expect(notices.at(-1)!.text).toContain('Not undone: lfo.rate was changed elsewhere');

        // Set back to what A left there, the undo is A's to make again.
        await b.edit(['set lfo.rate 2']);
        await settle();
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(history().cursor).toBe(0);
    });

    it('refuses to undo adding a node the other page has wired into since', async () => {
        const { engine, b, binding: ab, notices } = await twoPages();
        await ab.applyEdit(() => ['node x ctl.lfo'], 'Add x');
        await b.edit(['wire x.value -> lfo.rate']);
        await settle();
        undo();
        await settle();
        expect(engine.patch.nodes.has('x')).toBe(true);
        expect(engine.patch.wires.get('lfo.rate')).toBe('x.value');
        expect(notices.at(-1)!.text).toContain('Not undone: x was changed elsewhere');
        // An edit of A's own on another node is still A's to undo... after the refused one, nothing moves.
        expect(history().cursor).toBe(1);
    });

    it('lets an undo through when the other page edited something else', async () => {
        const { engine, b, binding: ab } = await twoPages(new FakeEngine(['node lfo ctl.lfo rate=0.5', 'node osc ctl.lfo rate=1']));
        await ab.setInput('lfo', 'rate', '2', 'Set rate');
        await b.edit(['set osc.rate 9', 'layout node lfo place x=10 y=10']);
        await settle();
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(engine.patch.nodes.get('osc')?.sets.get('rate')).toBe('9');
    });

    it('refuses a redo when the other page changed what the undo left', async () => {
        const { engine, b, binding: ab, notices } = await twoPages();
        await ab.setInput('lfo', 'rate', '2', 'Set rate');
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        await b.edit(['set lfo.rate 9']);
        await settle();
        redo();
        await settle();
        expect(rate(engine)).toBe('9');
        expect(history().cursor).toBe(0);
        expect(notices.at(-1)!.text).toContain('Not redone: lfo.rate');
    });

    it('leaves the history where it was when the engine refuses an undo', async () => {
        const { engine, binding: ab } = await twoPages();
        await ab.setInput('lfo', 'rate', '2', 'Set rate');
        engine.refuse = (line) => (line === 'set lfo.rate 0.5' ? 'the engine says no' : null);
        undo();
        await settle();
        expect(rate(engine)).toBe('2');
        expect(history().cursor).toBe(1);
        // Asked again, it is taken.
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(history().cursor).toBe(0);
    });

    it('takes two undos pressed at once one after the other, each checked against what the first left', async () => {
        const { engine, binding: ab } = await twoPages();
        await ab.setInput('lfo', 'rate', '2', 'First');
        await ab.setInput('lfo', 'rate', '3', 'Second');
        undo();
        undo();
        await settle();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(history().cursor).toBe(0);
    });

    it('undoes a move only while nobody moved the node since', async () => {
        const { engine, b, notices } = await twoPages();
        useGraphStore.getState().updateNodePosition('lfo', { x: 50, y: 60 });
        await settle();
        expect(engine.layout.nodes.get('lfo')?.sets.get('x')).toBe('50');
        await b.edit(['layout set lfo.x 400']);
        await settle();
        expect(useGraphStore.getState().nodes.get('lfo')?.position.x).toBe(400);
        undo();
        await settle();
        expect(engine.layout.nodes.get('lfo')?.sets.get('x')).toBe('400');
        expect(notices.at(-1)!.text).toContain('Not undone: where lfo is was changed elsewhere');
    });
});

describe('what an undo expects, noted as the engine answers', () => {
    it('refuses to undo a drag when the other page changed the input before it was let go', async () => {
        const { engine, b, binding: ab, notices } = await twoPages();
        useGraphStore.getState().beginGesture();
        expect(await ab.setInput('lfo', 'rate', '2', 'Turn')).toBe(true);
        // B sets it while A still holds the knob: A left 2 there, not 7.
        await b.edit(['set lfo.rate 7']);
        await settle();
        useGraphStore.getState().endGesture();
        await settle();
        expect(history().cursor).toBe(1);
        undo();
        await settle();
        expect(rate(engine)).toBe('7');
        expect(history().cursor).toBe(1);
        expect(notices.at(-1)!.text).toContain('Not undone: lfo.rate was changed elsewhere');

        // Set back to what A left, the drag is A's to undo.
        await b.edit(['set lfo.rate 2']);
        await settle();
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(history().cursor).toBe(0);
    });

    it('refuses to undo an edit when the other page changed a line of it before the next line was taken', async () => {
        const { engine, binding: ab, notices } = await twoPages();
        // B's set is taken between A's two lines, as the engine takes lines from all clients in turn.
        engine.before = (client, line) => {
            // Page A is the engine's client 1, B its client 2.
            if (client === 1 && line === 'node x ctl.lfo') {
                engine.before = null;
                engine.hearFrom(2, 'set lfo.rate 7');
            }
        };
        expect((await ab.applyEdit(() => ['set lfo.rate 2', 'node x ctl.lfo'], 'Two')).ok).toBe(true);
        await settle();
        expect(rate(engine)).toBe('7');
        undo();
        await settle();
        expect(rate(engine)).toBe('7');
        expect(engine.patch.nodes.has('x')).toBe(true);
        expect(notices.at(-1)!.text).toContain('Not undone: lfo.rate was changed elsewhere');
    });

    it('undoes an edit whose later lines change what its earlier ones made', async () => {
        const { engine, binding: ab, notices } = await twoPages();
        expect((await ab.applyEdit(() => ['node x ctl.lfo', 'wire x.value -> lfo.rate', 'set x.rate 4'], 'Three')).ok).toBe(true);
        useGraphStore.getState().beginGesture();
        await ab.setInput('x', 'rate', '5', 'Turn');
        await ab.setInput('x', 'rate', '6', 'Turn');
        useGraphStore.getState().endGesture();
        await settle();
        undo();
        await settle();
        expect(engine.patch.nodes.get('x')?.sets.get('rate')).toBe('4');
        undo();
        await settle();
        expect(engine.patch.nodes.has('x')).toBe(false);
        expect(engine.patch.wires.has('lfo.rate')).toBe(false);
        expect(history().cursor).toBe(0);
        expect(notices.filter((n) => n.level === 'conflict')).toEqual([]);
    });
});

describe('what an undo expects, part by part', () => {
    /** Have page B's line taken just before page A's line `before` (A is the engine's client 1, B its client 2). */
    const slipIn = (engine: FakeEngine, before: string, line: string) => {
        engine.before = (client, asked) => {
            if (client === 1 && asked === before) {
                engine.before = null;
                engine.hearFrom(2, line);
            }
        };
    };

    it('refuses to undo adding a node the other page wired out of between two lines of the edit', async () => {
        const { engine, binding: ab, notices } = await twoPages();
        slipIn(engine, 'set x.rate 2', 'wire x.value -> lfo.rate');
        expect((await ab.applyEdit(() => ['node x ctl.lfo', 'set x.rate 2'], 'Add x')).ok).toBe(true);
        await settle();
        expect(engine.patch.wires.get('lfo.rate')).toBe('x.value');
        undo();
        await settle();
        expect(engine.patch.nodes.has('x')).toBe(true);
        expect(engine.patch.wires.get('lfo.rate')).toBe('x.value');
        expect(history().cursor).toBe(1);
        expect(notices.at(-1)!.text).toContain('Not undone: x was changed elsewhere');
    });

    it('refuses to undo adding a node the other page set a value on between two lines of the edit', async () => {
        const { engine, binding: ab, notices } = await twoPages();
        slipIn(engine, 'wire x.value -> lfo.rate', 'set x.rate 9');
        expect((await ab.applyEdit(() => ['node x ctl.lfo', 'wire x.value -> lfo.rate'], 'Add x')).ok).toBe(true);
        await settle();
        undo();
        await settle();
        expect(engine.patch.nodes.get('x')?.sets.get('rate')).toBe('9');
        expect(history().cursor).toBe(1);
        expect(notices.at(-1)!.text).toContain('Not undone: x was changed elsewhere');
    });

    it('refuses a redo of a step of several edits when the other page changed what the first of them left', async () => {
        const { engine, b, binding: ab, notices } = await twoPages(new FakeEngine(['node lfo ctl.lfo rate=0.5', 'node osc ctl.lfo rate=1']));
        history().begin('Arrange');
        await ab.setInput('lfo', 'rate', '2');
        await ab.setInput('osc', 'rate', '3');
        history().commit();
        expect(history().entries).toHaveLength(1);
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(engine.patch.nodes.get('osc')?.sets.get('rate')).toBe('1');
        // Each of the step's edits is checked again on redo, not only the last answered.
        for (const [ref, value] of [['osc.rate', '9'], ['lfo.rate', '7']] as const) {
            await b.edit([`set ${ref} ${value}`]);
            await settle();
            redo();
            await settle();
            expect(history().cursor).toBe(0);
            expect(notices.at(-1)!.text).toContain(`Not redone: ${ref} was changed elsewhere`);
            await b.edit([`set ${ref} ${ref === 'osc.rate' ? '1' : '0.5'}`]);
            await settle();
        }
        redo();
        await settle();
        expect(history().cursor).toBe(1);
        expect(rate(engine)).toBe('2');
        expect(engine.patch.nodes.get('osc')?.sets.get('rate')).toBe('3');
    });

    it('undoes what is left of an edit taken back only in part, expecting nothing of what was taken back', async () => {
        const { engine, binding: ab, notices } = await twoPages(new FakeEngine(['node lfo ctl.lfo rate=0.5', 'node osc ctl.lfo rate=1']));
        // The third line is refused; taking the first back is refused too, so the first stays.
        engine.refuse = (line) => (line === 'node lfo ctl.lfo' ? 'taken' : null);
        engine.before = (_client, line) => {
            if (line === 'set lfo.rate 0.5') {
                engine.before = null;
                engine.refuse = (asked) => (asked === 'set lfo.rate 0.5' ? 'not now' : null);
            }
        };
        const result = await ab.applyEdit(() => ['set lfo.rate 2', 'set osc.rate 3', 'node lfo ctl.lfo'], 'Three');
        expect(result.ok).toBe(false);
        await settle();
        expect(rate(engine)).toBe('2');
        expect(engine.patch.nodes.get('osc')?.sets.get('rate')).toBe('1');
        expect(history().entries).toHaveLength(1);
        undo();
        await settle();
        expect(rate(engine)).toBe('0.5');
        expect(history().cursor).toBe(0);
        expect(notices.filter((n) => n.level === 'conflict')).toEqual([]);
    });
});

describe('presence on one engine', () => {
    it('shows each page the others, their names, pointers and choices, and lets them go', async () => {
        const engine = new FakeEngine();
        const a = await page(engine);
        const b = await page(engine);
        const sa = createCorePresenceStore();
        const sb = createCorePresenceStore();
        const offA = attachCorePresence(a, { store: sa, storage: null });
        const offB = attachCorePresence(b, { store: sb, storage: null });
        await until('both are active', () => sa.getState().active && sb.getState().active);

        sa.getState().setName('Ann');
        sa.getState().setCursor({ x: 12.34, y: -5 });
        sa.getState().setSelection(['lfo']);
        await until('B sees Ann', () => sb.getState().peers.some((p) => p.name === 'Ann' && p.cursor?.x === 12.3));
        const ann = sb.getState().peers.find((p) => p.name === 'Ann')!;
        expect(ann).toMatchObject({ cursor: { x: 12.3, y: -5 }, selection: ['lfo'], viewNodeId: null });
        expect(ann.color).toBe(sa.getState().self.color);
        await until('A sees B', () => sa.getState().peers.length === 1);

        // A third page that comes later is told both by `who`.
        const c = await page(engine);
        const sc = createCorePresenceStore();
        const offC = attachCorePresence(c, { store: sc, storage: null });
        await until('C sees both', () => sc.getState().peers.length === 2);
        expect(sc.getState().peers.map((p) => p.name)).toContain('Ann');

        // Nothing of it reached the patch or the layout.
        expect(docLines(engine.patch)).toEqual(['node lfo ctl.lfo rate=0.5']);
        expect(docLines(engine.layout)).toEqual([]);

        // A leaves: the others see it go.
        offA();
        a.close();
        await until('A is gone for B and C', () => sb.getState().peers.length === 1 && sc.getState().peers.length === 1);
        offB();
        offC();
        expect(sb.getState()).toMatchObject({ active: false, peers: [] });
    });

    it('says a pointer that moves all the time at most every 60 ms, and always its last place', async () => {
        const engine = new FakeEngine();
        const a = await page(engine);
        const sa = createCorePresenceStore();
        const off = attachCorePresence(a, { store: sa, storage: null });
        await until('active', () => sa.getState().active);
        const before = engine.heard.filter((h) => h.line.startsWith('here ')).length;
        const started = Date.now();
        for (let i = 0; i <= 30; i++) {
            sa.getState().setCursor({ x: i, y: 0 });
            await wait(5);
        }
        await wait(120);
        const said = engine.heard.filter((h) => h.line.startsWith('here ')).slice(before);
        const took = Date.now() - started;
        expect(said.length).toBeLessThanOrEqual(Math.ceil(took / 60) + 1);
        expect(said.at(-1)!.line).toContain('at=30,0');
        off();
    });

    it('makes up a name and a colour when what this browser kept is not settings', () => {
        for (const kept of ['null', '42', '"Ann"', '[1]', '{"name":7,"color":"red"}', '{nope']) {
            const written: string[] = [];
            const storage = { getItem: () => kept, setItem: (_key: string, value: string) => written.push(value) };
            const own = readOwnSettings(storage);
            expect(own.name).toMatch(/^Player \d+$/);
            expect(own.color).toMatch(/^#[0-9a-f]{6}$/);
            expect(JSON.parse(written.at(-1)!)).toEqual(own);
        }
        const storage = { getItem: () => '{"name":"Ann","color":"#AABBCC"}', setItem: () => undefined };
        expect(readOwnSettings(storage)).toEqual({ name: 'Ann', color: '#aabbcc' });
    });

    it('reads another page\'s presence as said by a stranger', () => {
        const p = parsePresence('7', 'name="Eve\\nthe great and wonderful and very long-named one" colour=red;background:url(x) at=NaN,3 view=../../x chosen=a,b%,c d="e"');
        expect(p.name).toBe('Eve the great and wonderful and very lon');
        expect(p.color).toBe('#8b5cf6');
        expect(p.cursor).toBeNull();
        expect(p.viewNodeId).toBe('../../x');
        expect(p.selection).toEqual(['a', 'c']);
        expect(parsePresence('8', 'colour=#ABCDEF at=1e9,2').color).toBe('#abcdef');
        expect(parsePresence('8', 'at=1e9,2').cursor).toBeNull();
    });

    it('fits what it says into one engine line, however much is chosen', () => {
        const selection = Array.from({ length: 64 }, (_, i) => `node_with_a_rather_long_name_${i}`);
        const fields = presenceFields({ name: 'Ann "the" \\ one\tx', color: '#3B82F6', cursor: { x: 1, y: 2 }, viewNodeId: null, selection });
        expect(new TextEncoder().encode(fields).length).toBeLessThanOrEqual(PRESENCE_BYTES);
        expect([...fields].some((c) => c.charCodeAt(0) < 0x20)).toBe(false);
        const back = parsePresence('1', fields);
        expect(back.name).toBe('Ann "the" \\ one x');
        expect(back.color).toBe('#3b82f6');
        expect(back.selection.length).toBeGreaterThan(10);
        expect(selection.slice(0, back.selection.length)).toEqual(back.selection);
    });

    it('links another window to this engine: this page in a browser, the engine\'s canvas from the desktop app', () => {
        const session = new CoreSession({ url: 'ws://127.0.0.1:41234', word: 'abc123', socket: new FakeEngine().connect, reconnect: false });
        const page = pageLink(session, { origin: 'http://localhost:5173', pathname: '/', search: '?core=1&engine=127.0.0.1:41234&x=1' }, false);
        expect(page).toEqual({ kind: 'page', url: 'http://localhost:5173/?core=1&engine=127.0.0.1%3A41234&x=1#abc123' });
        const desktop = pageLink(session, { origin: 'tauri://localhost', pathname: '/', search: '?core=1&desktop=1' }, true);
        expect(desktop).toEqual({ kind: 'canvas', url: 'http://127.0.0.1:41234/#abc123' });
    });
});
