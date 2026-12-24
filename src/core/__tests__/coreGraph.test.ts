/**
 * The graph binding against a fake engine whose answers can be held back, for
 * the orders a real engine makes hard to catch: an undo pressed while an edit
 * waits for its answer, and work still in flight when the binding detaches.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { attachCoreGraph, type CoreGraphBinding, type CoreNotice } from '../coreGraph';
import { CoreSession, type SocketLike } from '../CoreSession';
import { answerOps } from './fakeEngine';

const LFO = '{"id":"ctl.lfo","dir":null,"in":[{"name":"rate","flow":"value","type":"number","default":1,"min":0.001,"max":100}],"out":[{"name":"value","flow":"value","type":"number","default":0,"fail":"hold"}]}';

/** An engine of one door: `set`s are kept and answered with their undo; answers can be held. */
class HeldEngine implements SocketLike {
    readyState = 0;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    readonly sets = new Map<string, string>([['lfo.rate', '0.5']]);
    held = false;
    /** Every line sent, in order. */
    readonly sent: string[] = [];
    private waiting: string[] = [];

    constructor() {
        queueMicrotask(() => {
            this.readyState = 1;
            this.onopen?.({});
        });
    }

    send(line: string): void {
        this.sent.push(line);
        if (this.held && !line.startsWith('hello')) {
            this.waiting.push(line);
            return;
        }
        const answer = this.answer(line);
        queueMicrotask(() => this.say(answer));
    }

    /** Answer everything held back, in order. */
    release(): void {
        this.held = false;
        for (const line of this.waiting.splice(0)) this.say(this.answer(line));
    }

    say(lines: string[]): void {
        for (const line of lines) this.onmessage?.({ data: line });
    }

    close(): void {
        this.readyState = 3;
    }

    protected answer(line: string): string[] {
        if (line.startsWith('hello ')) return ['ok oj 1'];
        if (line === 'kinds') return [`kind ${LFO}`, 'ok'];
        if (line === 'patch') return ['is node lfo ctl.lfo', ...[...this.sets].map(([ref, v]) => `is set ${ref} ${v}`), 'ok'];
        if (line === 'missing' || line === 'layout' || line === 'audio') return ['ok'];
        if (line.startsWith('ops ')) return answerOps(line, (op) => this.answer(op));
        const set = line.match(/^set (\S+) (\S+)$/);
        if (set) {
            const before = this.sets.get(set[1]!);
            this.sets.set(set[1]!, set[2]!);
            return [`op ${line}`, before === undefined ? `undo unset ${set[1]}` : `undo set ${set[1]} ${before}`, 'ok'];
        }
        return ['ok'];
    }
}

/** The same engine with a group `box` of the kind `group.box`, `gen` inside it, which refuses a swap of `gen`. */
class GroupEngine extends HeldEngine {
    protected override answer(line: string): string[] {
        const group = '{"id":"group.box","dir":"/song/kinds/group.box","patch":true,"in":[],"out":[]}';
        const other = LFO.replace('"ctl.lfo"', '"ctl.other"');
        if (line === 'kinds') return [`kind ${LFO}`, `kind ${other}`, `kind ${group}`, 'ok'];
        if (line === 'patch') return [...super.answer(line).slice(0, -1), 'is node box group.box', 'ok'];
        if (line === 'inside group.box') return ['is node gen ctl.lfo', 'ok'];
        if (line === 'inside group.box layout') return ['ok'];
        if (line.startsWith('inside group.box kind ')) return ['why the patch would not compile', 'refused'];
        return super.answer(line);
    }
}

/** The same engine, saying more lines right after the answer to some (a job's news, as the engine says it in a later block). */
class SaysAfterEngine extends HeldEngine {
    readonly after = new Map<string, string[]>();
    protected override answer(line: string): string[] {
        return [...super.answer(line), ...(this.after.get(line) ?? [])];
    }
}

const turn = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Whether `done` comes true within a bounded number of turns (never a loop that outlives its test). */
async function until(done: () => boolean, turns = 200): Promise<boolean> {
    for (let n = 0; n < turns && !done(); n++) await turn();
    return done();
}

let binding: CoreGraphBinding | null = null;

async function attach<E extends HeldEngine = HeldEngine>(engine: E = new HeldEngine() as E) {
    const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: () => engine, reconnect: false });
    binding = attachCoreGraph(session);
    useHistoryStore.getState().clear();
    await session.connect();
    await binding.idle();
    return { engine, session, binding };
}

afterEach(() => {
    binding?.detach();
    binding = null;
    useHistoryStore.getState().clear();
});

describe('the graph binding', () => {
    it('draws an edit of many ops once, when it ends, and an op from elsewhere at once', async () => {
        const { engine, session, binding: b } = await attach();
        await turn();
        const before = b.stats.reprojects;
        // A song's track is eleven ops: drawn per op, building a song took a time
        // in proportion to the square of its size.
        const lines = Array.from({ length: 10 }, (_, i) => `set lfo.rate ${i + 2}`);
        expect((await session.edit(lines)).ok).toBe(true);
        await turn();
        expect(b.stats.reprojects - before).toBe(1);
        expect(session.patch.nodes.get('lfo')?.sets.get('rate')).toBe('11');

        // Another canvas's op is no echo of an edit here: drawn in the next microtask, as before.
        const drawn = b.stats.reprojects;
        engine.say(['op set lfo.rate 9']);
        await Promise.resolve();
        expect(b.stats.reprojects - drawn).toBe(1);
        expect(session.patch.nodes.get('lfo')?.sets.get('rate')).toBe('9');
    });

    it('waits for an edit still being answered before an undo moves the history', async () => {
        const { engine, binding: b } = await attach();
        await b.setInput('lfo', 'rate', '2', 'A');
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['A']);

        engine.held = true;
        const second = b.setInput('lfo', 'rate', '3', 'B');
        await turn();
        useHistoryStore.getState().undo();
        engine.release();
        await second;
        await b.idle();
        await turn();

        // B was recorded, then undone: A stays in the history and its value in the engine.
        const history = useHistoryStore.getState();
        expect(history.entries.map((e) => e.label)).toEqual(['A', 'B']);
        expect(history.cursor).toBe(1);
        expect(engine.sets.get('lfo.rate')).toBe('2');
    });

    it('lets nothing scheduled before a detach, or answered after it, reach the store or the history', async () => {
        const { engine, binding: b } = await attach();
        expect(useGraphStore.getState().nodes.has('lfo')).toBe(true);

        // Another canvas edits: a projection is scheduled, then the binding detaches.
        engine.say(['op set lfo.rate 9']);
        b.detach();
        await turn();
        expect(useGraphStore.getState().nodes.size).toBe(0);

        const again = await attach();
        again.engine.held = true;
        void again.binding.setInput('lfo', 'rate', '4', 'late');
        await turn();
        again.binding.detach();
        again.engine.release();
        await turn();
        await turn();
        expect(useGraphStore.getState().nodes.size).toBe(0);
        expect(useHistoryStore.getState().entries).toEqual([]);
    });

    it('hands out no added node, and selects none, once it has detached', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        const added = b.addKind('ctl.lfo');
        await turn();
        const line = engine.sent.find((sent) => sent.startsWith('node '));
        expect(line).toBeTruthy();

        // The engine's word of the new node is heard, then the binding detaches while the add still waits.
        engine.say([`op ${line}`]);
        b.detach();
        expect(await added).toBeNull();
        await turn();
        expect(useGraphStore.getState().selectedNodeIds.size).toBe(0);
        expect(useGraphStore.getState().nodes.size).toBe(0);
    });

    it('sends nothing for an input inside a group whose inside is not there, and says it was not set', async () => {
        const { engine, binding: b } = await attach();
        // `g` is not a node here: its inside cannot be read, and the root's `lfo` is another node.
        expect(await b.setInput('g/lfo', 'rate', '2', 'nested')).toBe(false);
        expect(engine.sent.filter((line) => line.startsWith('set '))).toEqual([]);
        expect(engine.sets.get('lfo.rate')).toBe('0.5');
        expect(useHistoryStore.getState().entries).toEqual([]);
    });

    it('says a kind swap it cannot send is refused, not done, and sends nothing', async () => {
        const { engine, binding: b } = await attach();
        expect(await b.swapKind('lfo', 'picture.nothing')).toMatchObject({ ok: false, reasons: ["the engine does not know the kind 'picture.nothing'"] });
        expect(await b.swapKind('gone', 'ctl.lfo')).toMatchObject({ ok: false, reasons: ["there is no node 'gone'"] });
        expect(engine.sent.filter((line) => line.startsWith('kind '))).toEqual([]);
        expect(useHistoryStore.getState().entries).toEqual([]);
        // The kind it already has: nothing to do, and done.
        expect(await b.swapKind('lfo', 'ctl.lfo')).toMatchObject({ ok: true });
    });

    it('says which node inside a group a failure or a refused swap is about, as the canvas names it', async () => {
        const { engine, session, binding: b } = await attach(new GroupEngine());
        const notices: CoreNotice[] = [];
        b.onNotice((notice) => notices.push(notice));
        expect(await session.readInside('group.box')).not.toBeNull();
        engine.say(["failed node 'box/gen' failed a job: the worker failed: HTTP 429"]);
        expect(await b.swapKind('box/gen', 'ctl.other')).toMatchObject({ ok: false, reasons: ['the patch would not compile'] });
        expect(engine.sent).toContain('inside group.box kind gen ctl.other');
        expect(notices.map((notice) => [notice.level, notice.node])).toEqual([['failed', 'box/gen'], ['refused', 'box/gen']]);
        // An agent's is said to the agent alone.
        expect(await b.applyEdit(() => ['inside group.box kind gen audio.saw'], 'Ask', { quiet: true })).toMatchObject({ ok: false, reasons: ['the patch would not compile'] });
        expect(notices).toHaveLength(2);
        // At the top of the patch, as before.
        engine.say(["failed node 'lfo' ran out of time"]);
        expect(notices[2]).toMatchObject({ level: 'failed', node: 'lfo' });
    });

    it('tells whoever waits on an edit that a detach cut it off', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        const asked = b.setInput('lfo', 'rate', '4', 'asked');
        const queued = b.setInput('lfo', 'rate', '5', 'queued');
        await turn();
        b.detach();
        expect(await asked).toBe(false);
        expect(await queued).toBe(false);
        expect(await b.setInput('lfo', 'rate', '6', 'late')).toBe(false);
        engine.release();
        await turn();
        expect(useHistoryStore.getState().entries).toEqual([]);
    });

    it('says an edit on its way when a detach came may have been taken, and one not yet asked for was not', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        const asked = b.applyEdit(() => ['set lfo.rate 4'], 'Agent: asked');
        const queued = b.applyEdit(() => ['set lfo.rate 5'], 'Agent: queued');
        await turn();
        b.detach();
        expect(await asked).toMatchObject({ ok: false, unknown: true, lines: ['set lfo.rate 4'] });
        const never = await queued;
        expect(never).toMatchObject({ ok: false, lines: [] });
        expect(never.unknown).toBeUndefined();
    });

    it('keeps what an edit had taken when the connection goes part way, as one step of undo', async () => {
        const { engine, binding: b } = await attach();
        const send = engine.send.bind(engine);
        // The last line is never answered: the connection goes first.
        engine.send = (line: string) => {
            if (line === 'set lfo.rate 3') engine.held = true;
            send(line);
        };
        const asking = b.applyEdit(() => ['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3'], 'Agent: two');
        expect(await until(() => engine.sent.includes('set lfo.rate 3'))).toBe(true);
        engine.readyState = 3;
        engine.onclose?.({});
        expect(await asking).toMatchObject({ ok: false, unknown: true, undo: ['set lfo.rate 0.5'] });
        const history = useHistoryStore.getState();
        expect(history.entries).toHaveLength(1);
        expect(history.entries[0]).toMatchObject({ label: 'Agent: two', verbs: [{ domain: 'core', verb: { lines: ['set lfo.rate 2', 'layout set lfo.x 1'] } }], inverse: [{ domain: 'core', verb: { lines: ['set lfo.rate 0.5'] } }] });
    });

    it('keeps the prior edit too when the connection goes part way through the one after it', async () => {
        const { engine, binding: b } = await attach();
        const first = await b.applyEdit(() => ['set lfo.depth 2'], 'Add song.oj', { record: false });
        const send = engine.send.bind(engine);
        engine.send = (line: string) => {
            if (line === 'set lfo.rate 3') engine.held = true;
            send(line);
        };
        const asking = b.applyEdit(() => ['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3'], 'Add song.oj', { prior: { lines: first.lines, undo: first.undo, noted: first.noted } });
        expect(await until(() => engine.sent.includes('set lfo.rate 3'))).toBe(true);
        engine.readyState = 3;
        engine.onclose?.({});
        expect(await asking).toMatchObject({ ok: false, unknown: true, took: ['set lfo.rate 2', 'layout set lfo.x 1'] });
        expect(useHistoryStore.getState().entries).toMatchObject([{ label: 'Add song.oj', verbs: [{ verb: { lines: ['set lfo.depth 2', 'set lfo.rate 2', 'layout set lfo.x 1'] } }], inverse: [{ verb: { lines: ['set lfo.rate 0.5', ...first.undo] } }] }]);
    });

    it('records an edit asked for unrecorded before with the next one, as ONE step that undoes both (a photo, then its wire)', async () => {
        const { engine, binding: b } = await attach();
        const first = await b.applyEdit(() => ['set lfo.rate 2'], 'Add reference', { record: false });
        expect(first).toMatchObject({ ok: true, undo: ['set lfo.rate 0.5'] });
        expect(useHistoryStore.getState().entries).toHaveLength(0);
        await b.applyEdit(() => ['set lfo.rate 3'], 'Add reference', { prior: { lines: first.lines, undo: first.undo } });
        const history = useHistoryStore.getState();
        expect(history.entries).toHaveLength(1);
        expect(history.entries[0]).toMatchObject({
            label: 'Add reference',
            verbs: [{ domain: 'core', verb: { lines: ['set lfo.rate 2', 'set lfo.rate 3'] } }],
            inverse: [{ domain: 'core', verb: { lines: ['set lfo.rate 2', 'set lfo.rate 0.5'] } }],
        });
        useHistoryStore.getState().undo();
        await b.idle();
        await turn();
        expect(engine.sets.get('lfo.rate')).toBe('0.5');
    });

    it('keeps what the prior edit left as its step expects it, so an edit by another page between the two is not undone', async () => {
        const { engine, binding: b } = await attach();
        const notices: CoreNotice[] = [];
        b.onNotice((notice) => notices.push(notice));
        // The photo is made (unrecorded), and what it left is noted as it is answered.
        const first = await b.applyEdit(() => ['set lfo.depth 2'], 'Add reference', { record: false });
        expect(first.ok).toBe(true);
        // Another page changes what the first edit wrote, while the photo is read.
        engine.say(['op set lfo.depth 7']);
        engine.sets.set('lfo.depth', '7');
        await turn();
        await b.applyEdit(() => ['set lfo.rate 3'], 'Add reference', { prior: { lines: first.lines, undo: first.undo, noted: first.noted } });
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        engine.sent.length = 0;
        useHistoryStore.getState().undo();
        await b.idle();
        await turn();
        // The undo sees the other page's 7 and stops: nothing of it is taken back.
        expect(notices.some((notice) => notice.level === 'conflict')).toBe(true);
        expect(engine.sent.filter((line) => /^(set|unset) /.test(line))).toEqual([]);
        expect(engine.sets.get('lfo.depth')).toBe('7');
    });

    it('records no step for a prior edit when the edit after it asks for nothing: the flow takes the prior back itself', async () => {
        const { binding: b } = await attach();
        const first = await b.applyEdit(() => ['set lfo.rate 2'], 'Add reference', { record: false });
        const second = await b.applyEdit(() => null, 'Add reference', { prior: { lines: first.lines, undo: first.undo } });
        expect(second).toMatchObject({ ok: true, lines: [] });
        expect(useHistoryStore.getState().entries).toHaveLength(0);
    });

    it('refuses an edit asked inside a group that is no longer there, rather than answer it as done', async () => {
        const { engine, binding: b } = await attach(new GroupEngine());
        let built = false;
        const result = await b.applyEdit(() => {
            built = true;
            return ['set gen.rate 2'];
        }, 'Back to a take', { holder: 'gone' });
        expect(built).toBe(false);
        expect(result.ok).toBe(false);
        expect(result.reasons.join(' ')).toContain('gone');
        expect(engine.sent.filter((line) => line.includes('set '))).toEqual([]);
        // A builder that runs and asks for nothing is still a success.
        expect(await b.applyEdit(() => null, 'Nothing', { holder: 'box' })).toMatchObject({ ok: true, lines: [] });
    });

    it('says an edit has landed the moment its last line is answered, before anything said after it is heard', async () => {
        const { engine, session, binding: b } = await attach(new SaysAfterEngine());
        engine.after.set('set lfo.rate 2', ['job lfo started']);
        engine.after.set('set lfo.rate 3', ['job lfo done kept seconds=0']);
        const heard: string[] = [];
        session.on('job', (_node, news) => heard.push(news.what));
        const result = await b.applyEdit(() => ['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3'], 'Back to a take', { together: true, landed: () => heard.push('landed') });
        expect(result.ok).toBe(true);
        // The job said after the first line came before the edit had landed; the one after the last, after.
        expect(heard).toEqual(['started', 'landed', 'done']);
        // A refused edit never lands.
        let landed = false;
        await b.applyEdit(() => ['bogus'], 'Nothing', { landed: () => (landed = true) });
        expect(landed).toBe(false);
    });

    it('takes back a step for good only while it is the newest: no redo asks for it again', async () => {
        const { engine, binding: b } = await attach();
        await b.setInput('lfo', 'rate', '2', 'A');
        await b.applyEdit(() => ['set lfo.rate 3'], 'Back to a take');
        const history = useHistoryStore.getState();
        const back = history.entries[history.cursor - 1]!;
        expect(back.label).toBe('Back to a take');
        expect(await b.takeBackStep(back)).toBe(true);
        expect(engine.sets.get('lfo.rate')).toBe('2');
        const after = useHistoryStore.getState();
        expect(after.entries.map((e) => e.label)).toEqual(['A']);
        expect(after.cursor).toBe(1);
        expect(after.canRedo()).toBe(false);
        engine.sent.length = 0;
        useHistoryStore.getState().redo();
        await b.idle();
        await turn();
        expect(engine.sent.filter((line) => line.startsWith('set '))).toEqual([]);
        expect(engine.sets.get('lfo.rate')).toBe('2');
        // A step another came after is left, and so is the one after it.
        await b.applyEdit(() => ['set lfo.rate 4'], 'Back to a take');
        const older = useHistoryStore.getState().entries.at(-1)!;
        await b.setInput('lfo', 'rate', '5', 'B');
        expect(await b.takeBackStep(older)).toBe(false);
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['A', 'Back to a take', 'B']);
        expect(engine.sets.get('lfo.rate')).toBe('5');
    });

    it('does not take a step back that another page changed since, and keeps it in the history', async () => {
        const { engine, binding: b } = await attach();
        const notices: CoreNotice[] = [];
        b.onNotice((notice) => notices.push(notice));
        await b.applyEdit(() => ['set lfo.rate 3'], 'Back to a take');
        const back = useHistoryStore.getState().entries.at(-1)!;
        engine.say(['op set lfo.rate 9']);
        engine.sets.set('lfo.rate', '9');
        await turn();
        expect(await b.takeBackStep(back)).toBe(false);
        expect(notices.some((notice) => notice.level === 'conflict')).toBe(true);
        expect(engine.sets.get('lfo.rate')).toBe('9');
        expect(useHistoryStore.getState().entries).toEqual([back]);
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('sends the lines of an edit asked together before any is answered', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        try {
            const asking = b.applyEdit(() => ['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3'], 'Back to a take', { together: true });
            expect(await until(() => engine.sent.includes('set lfo.rate 2'))).toBe(true);
            await turn();
            expect(engine.sent.filter((line) => /^(layout )?set /.test(line))).toEqual(['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3']);
            engine.release();
            expect((await asking).ok).toBe(true);
            expect(useHistoryStore.getState().entries).toHaveLength(1);
        } finally {
            engine.release();
        }
    });

    it('sends a press right behind the edit it follows, with no answer waited for between them', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        try {
            const editing = b.setInput('lfo', 'rate', '2', 'Set rate');
            const pressing = b.press('lfo');
            // Both are on their way before either is answered: the press costs no round trip.
            expect(engine.sent.slice(-2)).toEqual(['set lfo.rate 2', 'make lfo']);
            engine.release();
            expect(await editing).toBe(true);
            expect((await pressing).ok).toBe(true);
            // A press is not an edit: nothing more in undo.
            expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set rate']);
        } finally {
            engine.release();
        }
    });

    it('sends a press for the edit it follows as make if-ok, and none when that edit could not be sent', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        try {
            const editing = b.setInput('lfo', 'rate', '2', 'Set rate');
            const pressing = b.press('lfo', true);
            // Still no round trip: the engine makes nothing if it refuses the edit.
            expect(engine.sent.slice(-2)).toEqual(['set lfo.rate 2', 'make lfo if-ok']);
            engine.release();
            expect(await editing).toBe(true);
            await pressing;
        } finally {
            engine.release();
        }
        // A group whose inside is not read: the edit never leaves, nor does its press.
        expect(await b.setInput('g/gen', 'prompt', '"boat"', 'Make picture')).toBe(false);
        const pressed = await b.press('g/gen', true);
        expect(pressed.ok).toBe(false);
        expect(engine.sent.some((line) => line.startsWith('make g/gen'))).toBe(false);
    });

    it('sends a press behind edits still waiting their turn only once their turn came, never ahead of them', async () => {
        const { engine, binding: b } = await attach();
        engine.held = true;
        try {
            const first = b.setInput('lfo', 'rate', '2', 'A');
            const second = b.setInput('lfo', 'rate', '3', 'B');
            const pressing = b.press('lfo');
            await turn();
            // The second edit waits for the first's answer; the press waits behind it.
            expect(engine.sent.filter((line) => line.startsWith('set ') || line.startsWith('make '))).toEqual(['set lfo.rate 2']);
            engine.release();
            await first;
            expect(await until(() => engine.sent.includes('make lfo'))).toBe(true);
            const order = engine.sent.filter((line) => line.startsWith('set ') || line.startsWith('make '));
            expect(order).toEqual(['set lfo.rate 2', 'set lfo.rate 3', 'make lfo']);
            await second;
            expect((await pressing).ok).toBe(true);
        } finally {
            engine.release();
        }
    });
});
