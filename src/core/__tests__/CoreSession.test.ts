import { describe, expect, it, vi } from 'vitest';
import { CoreSession, type SocketLike } from '../CoreSession';
import { answerOps } from './fakeEngine';

/**
 * A stand-in for the engine's WebSocket door. It answers like `serve.rs`: the
 * greeting first, then `op` broadcasts before a request's own answer lines.
 * Every frame it sends is one line, as the engine's writer thread does.
 */
class FakeDoor implements SocketLike {
    readyState = 0;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    readonly heard: string[] = [];
    private readonly engine: FakeEngine;

    constructor(engine: FakeEngine) {
        this.engine = engine;
        queueMicrotask(() => {
            this.readyState = 1;
            this.onopen?.({});
        });
    }

    send(data: string): void {
        this.heard.push(data);
        const answer = this.engine.answer(data);
        queueMicrotask(() => {
            for (const line of answer) this.onmessage?.({ data: line });
        });
    }

    say(line: string): void {
        this.onmessage?.({ data: line });
    }

    close(): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        queueMicrotask(() => this.onclose?.({}));
    }
}

class FakeEngine {
    word = 'secret';
    patch = ['node lfo ctl.lfo rate=0.5', 'node out audio.out'];
    layout: string[] = [];
    refuse = new Set<string>();
    doors: FakeDoor[] = [];

    answer(line: string): string[] {
        if (line.startsWith('hello ')) return [line === `hello oj 1 ${this.word}` ? 'ok oj 1' : 'refused: say hello oj 1 first'];
        if (line === 'kinds') return ['kind {"id":"ctl.lfo","dir":null,"in":[{"name":"rate","flow":"value","type":"number","default":1,"min":0.001,"max":100}],"out":[{"name":"value","flow":"value","type":"number","default":0,"fail":"hold"}]}', 'ok'];
        if (line === 'patch') return [...this.patch.map((op) => `is ${op}`), 'ok'];
        if (line === 'layout') return [...this.layout.map((op) => `at ${op}`), 'ok'];
        if (line.startsWith('watch ')) return [`value ${line.slice(6)} 0.25`, 'ok'];
        if (line === 'transport' || line === 'transport clock') return ['transport clock playing position=4 frame=96000', 'ok'];
        if (line === 'sync') return ['stamped 1.0@p ... node lfo ctl.lfo', 'layout stamped 1.0@p ... node lfo place', 'ok'];
        if (this.refuse.has(line)) return [`why ${line} is not allowed`, 'refused'];
        if (line.startsWith('ops ')) return answerOps(line, (op) => this.answer(op));
        if (line === 'blobs') return [`stored ${'a'.repeat(64)} 1200 here "kick.wav" s.sample,t.sample`, `stored ${'b'.repeat(64)} 0 missing "" -`, 'ok'];
        if (line === 'notes') return ['notes taken=0 late=0 most_late_ms=0 waiting=0', 'midi 1 "Minilab3 MIDI"', 'midi 2 "Launch \\"key\\""', 'ok'];
        if (line.startsWith('keep ')) return [line.endsWith(' 3') ? `kept ${line.split(' ')[1]}` : `keeping ${line.split(' ')[1]}`, 'ok'];
        // A job's news may come before an answer; it is never part of one.
        if (line === 'jobs') return ['job gen progress 0.500 making', 'running gen 0.500 making', 'waiting two', 'ok'];
        if (line.startsWith('blob ')) return ['ok'];
        if (line.startsWith('set ')) {
            const [, ref] = line.split(' ');
            return [`op ${line}`, `undo unset ${ref}`, 'ok'];
        }
        if (line.startsWith('layout set ')) return [line, `undo unset ${line.split(' ')[2]}`, 'ok'];
        if (line.startsWith('unset ')) return [`op ${line}`, 'ok'];
        return ['ok'];
    }

    open = (): SocketLike => {
        const door = new FakeDoor(this);
        this.doors.push(door);
        return door;
    };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('CoreSession', () => {
    it('greets with the word, then loads kinds, patch and layout', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        const loaded = vi.fn();
        session.on('loaded', loaded);
        await session.connect();
        expect(engine.doors[0]!.heard.slice(0, 4)).toEqual(['hello oj 1 secret', 'kinds', 'patch', 'layout']);
        expect(session.status).toBe('live');
        expect([...session.patch.nodes.keys()]).toEqual(['lfo', 'out']);
        expect(session.kinds.get('ctl.lfo')!.in[0]!.name).toBe('rate');
        expect(loaded).toHaveBeenCalledTimes(1);
    });

    it('asks what takes long on a conversation of its own, so nothing on this one waits behind it', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        await session.connect();
        const heard = engine.doors[0]!.heard.length;
        engine.refuse.add('song sound ff');
        expect(await session.askApart('song sound ab')).toMatchObject({ ok: true });
        expect(await session.askApart('song sound ff')).toMatchObject({ ok: false, reasons: ['song sound ff is not allowed'] });
        expect(engine.doors.map((door) => door.heard).slice(1)).toEqual([
            ['hello oj 1 secret', 'song sound ab', 'bye'],
            ['hello oj 1 secret', 'song sound ff', 'bye'],
        ]);
        expect(engine.doors[0]!.heard).toHaveLength(heard);
        engine.word = 'another';
        expect((await session.askApart('song sound ab')).ok).toBe(false);
        expect(session.status).toBe('live');
    });

    it('keeps an op that lands between the patch and the layout answers of a load', async () => {
        const engine = new FakeEngine();
        // Another canvas edits after the engine answered `patch` and before it answers `layout`.
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line === 'layout' ? ['op set lfo.rate 2', ...answer(line)] : answer(line));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        const loaded = vi.fn();
        session.on('loaded', loaded);
        await session.connect();
        expect(session.patch.nodes.get('lfo')!.sets.get('rate')).toBe('2');
        expect(loaded.mock.calls[0]![0].patch.nodes.get('lfo').sets.get('rate')).toBe('2');
    });

    it('says nothing of who changed a group until its own edit there is answered', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        const set = 'inside group.1 set lp.cutoff 300';
        // `ok` is held back, as when the answer comes in two pieces.
        engine.answer = (line) => (line === 'inside group.1' ? ['is node lp audio.lowpass', 'ok'] : line === set ? [set] : answer(line));
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        await session.connect();
        await session.readInside('group.1');
        const { total, others } = session.readUpTo('inside group.1')!;
        const asked = session.request(set);
        await settle();
        expect(session.readUpTo('inside group.1')).toBeUndefined();
        engine.doors[0]!.say('ok');
        await asked;
        expect(session.readUpTo('inside group.1')).toEqual({ total: total + 1, others });
        engine.doors[0]!.say(set);
        expect(session.readUpTo('inside group.1')).toEqual({ total: total + 2, others: others + 1 });
    });

    it('has the inside of a group once its places are heard too, with what changed in between', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        const between: boolean[] = [];
        engine.answer = (line) => {
            if (line === 'inside group.1') return ['is node lp audio.lowpass', 'ok'];
            // Another canvas edits after the engine answered with the patch and before it answers with the places.
            if (line === 'inside group.1 layout') return ['inside group.1 set lp.cutoff 300', 'at node lp place x=40 y=60', 'ok'];
            return answer(line);
        };
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        session.on('inside', () => between.push(session.insides.has('group.1')));
        await session.connect();
        const inside = await session.readInside('group.1');
        expect(between).toEqual([false]);
        expect(inside!.patch.nodes.get('lp')!.sets.get('cutoff')).toBe('300');
        expect(inside!.layout.nodes.get('lp')!.sets.get('x')).toBe('40');
    });

    it('reads the kinds again when the engine says a worker was allowed', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        await session.connect();
        const asked = () => engine.doors[0]!.heard.filter((line) => line === 'kinds').length;
        expect(asked()).toBe(1);
        // `oj grant` in a terminal, or the desktop app for the person.
        engine.doors[0]!.say('allowed picture.codex');
        await settle();
        expect(asked()).toBe(2);
    });

    it('is turned away with a wrong word and does not knock again', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'wrong', socket: engine.open, maxBackoffMs: 1 });
        await expect(session.connect()).rejects.toThrow(/turned the word away/);
        await settle();
        expect(session.status).toBe('refused');
        expect(engine.doors).toHaveLength(1);
    });

    it('matches answers to requests in order, and keeps the patch current from op lines', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const ops: string[] = [];
        session.on('op', (_op, line) => ops.push(line));
        const [a, b] = await Promise.all([session.request('set lfo.rate 2'), session.request('set lfo.rate 3')]);
        expect(a.lines).toEqual([{ head: 'undo', rest: 'unset lfo.rate' }]);
        expect(b.ok).toBe(true);
        expect(ops).toEqual(['set lfo.rate 2', 'set lfo.rate 3']);
        expect(session.patch.nodes.get('lfo')!.sets.get('rate')).toBe('3');
    });

    it('asks for many song ops as one request, all or none, each told and taken with its undo', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => {
            if (line === 'song ops node t track; node m midi; set t.gain 2') return ['song node t track', 'song node m midi', 'song set t.gain 2', 'undo unset t.gain', 'undo del m', 'undo del t', 'ok'];
            if (line.startsWith('song ops ')) return ["why op 2 of 2 ('del gone'): no node named 'gone'", 'refused'];
            if (line === 'song del t') return ['song del t', 'undo node t track', 'ok'];
            return answer(line);
        };
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const taken: Array<[string, string[]]> = [];
        const result = await session.songOps(['node t track', 'node m midi', 'set t.gain 2'], (line, undo) => taken.push([line, undo]));
        expect(result).toEqual({ ok: true, undo: ['song unset t.gain', 'song del m', 'song del t'], reasons: [] });
        expect(taken).toEqual([['song node t track', ['song del t']], ['song node m midi', ['song del m']], ['song set t.gain 2', ['song unset t.gain']]]);
        expect([...session.song.nodes.keys()]).toEqual(['t', 'm']);
        const refused = await session.songOps(['node u track', 'del gone']);
        expect(refused).toEqual({ ok: false, undo: [], reasons: ["op 2 of 2 ('del gone'): no node named 'gone'"], gone: undefined });
        // One op is asked as it always was.
        expect((await session.songOps(['del t'])).undo).toEqual(['song node t track']);
        expect(engine.doors[0]!.heard.slice(-3)).toEqual(['song ops node t track; node m midi; set t.gain 2', 'song ops node u track; del gone', 'song del t']);
        expect((await session.songOps(['frob x'])).reasons).toEqual(['not an op: frob x']);
    });

    it('changes the song in several requests as one, with what goes beside it', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const { heard } = engine.doors[0]!;
        heard.length = 0;
        const beside = () => { void session.transport('along 8', 'clock'); };
        expect((await session.songAtOnce([['node t track', 'node m midi'], ['del t']], beside)).ok).toBe(true);
        expect(heard).toEqual(['hold', 'song ops node t track; node m midi', 'song del t', 'transport clock along 8', 'go']);
        expect((await session.songAtOnce([['node t track'], ['frob x']], beside)).reasons).toEqual(['not an op: frob x']);
        expect(heard.at(-1)).toBe('go');
    });

    it('makes an edit of several ops atomic: a refusal takes back what came before it', async () => {
        const engine = new FakeEngine();
        engine.refuse.add('set out.audio 1');
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const done = await session.edit(['set lfo.rate 2', 'layout set lfo.x 4', 'set lfo.rate 5']);
        expect(done).toEqual({ ok: true, undo: ['unset lfo.rate', 'layout unset lfo.x', 'unset lfo.rate'], reasons: [] });

        const door = engine.doors[0]!;
        door.heard.length = 0;
        const refused = await session.edit(['set lfo.rate 7', 'layout set lfo.x 1', 'set out.audio 1']);
        expect(refused.ok).toBe(false);
        expect(refused.reasons).toEqual(['set out.audio 1 is not allowed']);
        // Played as one change: what sounded before is held until all of it went back.
        expect(door.heard).toEqual(['hold', 'set lfo.rate 7', 'layout set lfo.x 1', 'set out.audio 1', 'layout unset lfo.x', 'unset lfo.rate', 'go']);
        expect((await session.edit(['watch lfo.value'])).reasons[0]).toMatch(/not an op/);
    });

    it('asks for ops of the patch that follow each other as one request, all or none, and says whose undo is whose', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line === 'del lfo' ? ['op del lfo', 'undo node lfo ctl.lfo', 'undo wire lfo.value -> out.audio', 'ok'] : answer(line));
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        const taken: Array<[string, string[]]> = [];
        const done = await session.edit(['set out.gain 2', 'del lfo', 'unset out.level', 'layout set out.x 4'], (line, undo) => taken.push([line, undo]));
        expect(door.heard).toEqual(['hold', 'ops set out.gain 2; del lfo; unset out.level', 'layout set out.x 4', 'go']);
        expect(done).toEqual({ ok: true, undo: ['layout unset out.x', 'node lfo ctl.lfo', 'wire lfo.value -> out.audio', 'unset out.gain'], reasons: [] });
        expect(taken).toEqual([
            ['set out.gain 2', ['unset out.gain']],
            ['del lfo', ['node lfo ctl.lfo', 'wire lfo.value -> out.audio']],
            ['unset out.level', []],
            ['layout set out.x 4', ['layout unset out.x']],
        ]);

        // One request is heard whole as it is, and a refused one leaves nothing to take back.
        door.heard.length = 0;
        engine.refuse.add('set out.audio 1');
        taken.length = 0;
        expect(await session.edit(['set lfo.rate 2', 'set out.audio 1'], (line, undo) => taken.push([line, undo]))).toEqual({ ok: false, undo: [], reasons: ['set out.audio 1 is not allowed'] });
        expect(door.heard).toEqual(['ops set lfo.rate 2; set out.audio 1']);
        expect(taken).toEqual([]);
    });

    it('takes an edit back when the engine cannot play it once it is whole, and not when the engine knows no hold', async () => {
        const engine = new FakeEngine();
        engine.refuse.add('go');
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        const lines = ['set lfo.rate 7', 'layout set lfo.x 1', 'set lfo.depth 3'];
        const refused = await session.edit(lines);
        expect(refused).toEqual({ ok: false, undo: [], reasons: ['go is not allowed'] });
        expect(door.heard).toEqual(['hold', ...lines, 'go', 'unset lfo.depth', 'layout unset lfo.x', 'unset lfo.rate']);

        engine.refuse.add('hold');
        expect(await session.edit(lines)).toMatchObject({ ok: true });
    });

    it('sends the lines of an edit together when asked, and still takes all of it back on a refusal', async () => {
        const engine = new FakeEngine();
        engine.refuse.add('set out.audio 1');
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        // Every line is on its way before the first answer is read.
        const asking = session.edit(['set lfo.rate 2', 'layout set lfo.x 3'], undefined, { together: true });
        expect(door.heard).toEqual(['hold', 'set lfo.rate 2', 'layout set lfo.x 3']);
        expect(await asking).toEqual({ ok: true, undo: ['layout unset lfo.x', 'unset lfo.rate'], reasons: [] });

        door.heard.length = 0;
        const refused = await session.edit(['layout set lfo.x 7', 'set out.audio 1', 'layout set lfo.y 9'], undefined, { together: true });
        expect(refused).toMatchObject({ ok: false, reasons: ['set out.audio 1 is not allowed'] });
        // The line after the refused one was heard and taken: it goes back too, last first.
        expect(door.heard).toEqual(['hold', 'layout set lfo.x 7', 'set out.audio 1', 'layout set lfo.y 9', 'layout unset lfo.y', 'layout unset lfo.x', 'go']);
    });

    it('asks for a few lines of an edit ahead of their answers, in order, as one edit with the same undo', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        const lines = ['a.x 2', 'a.y 3', 'b.x 1', 'b.y 0', 'a.x 5'].map((op) => `layout set ${op}`);
        const echoes: boolean[] = [];
        session.on('layout', (_op, _line, echoOfEdit) => echoes.push(echoOfEdit));
        const settled = vi.fn();
        session.on('settled', settled);
        const asking = session.edit(lines, undefined, { ahead: 2 });
        // Two on their way before the first answer is read; the next goes as each answer comes.
        expect(door.heard).toEqual(['hold', ...lines.slice(0, 2)]);
        const done = await asking;
        expect(door.heard).toEqual(['hold', ...lines, 'go']);
        // The same as asked one by one: each line's undo, last first.
        expect(done).toEqual({ ok: true, undo: ['a.x', 'b.y', 'b.x', 'a.y', 'a.x'].map((ref) => `layout unset ${ref}`), reasons: [] });
        door.heard.length = 0;
        expect(await session.edit(lines)).toEqual(done);
        // Each op the engine told is the echo of the edit, and the edit settled once.
        expect(echoes).toEqual(Array(10).fill(true));
        expect(settled).toHaveBeenCalledTimes(2);
    });

    it('hears what the engine makes of an ungroup as the word of that edit, and nothing after it', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line === 'ungroup g' ? ['op del g', 'op node osc audio.sine', 'layout node osc place', 'ok'] : answer(line));
        const echoes: boolean[] = [];
        session.on('op', (_op, _line, echoOfEdit) => echoes.push(echoOfEdit));
        session.on('layout', (_op, _line, echoOfEdit) => echoes.push(echoOfEdit));
        expect((await session.edit(['ungroup g'])).ok).toBe(true);
        expect(echoes).toEqual([true, true, true]);
        engine.doors[0]!.say('op node lp audio.lowpass');
        expect(echoes).toEqual([true, true, true, false]);
    });

    it('lets one edit be read, written and answered before the next is written', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        const turn = (rate: number) => session.inTurn(async () => {
            door.heard.push(`written ${rate}`);
            return session.edit([`set lfo.rate ${rate}`, `set lfo.depth ${rate}`]);
        });
        const first = turn(2);
        // Nobody had the turn: it is on its way already.
        expect(door.heard).toEqual(['written 2', 'ops set lfo.rate 2; set lfo.depth 2']);
        const failed = session.inTurn(() => Promise.reject(new Error('no')));
        const last = turn(3);
        await expect(failed).rejects.toThrow('no');
        expect([(await first).ok, (await last).ok]).toEqual([true, true]);
        expect(door.heard).toEqual(['written 2', 'ops set lfo.rate 2; set lfo.depth 2', 'written 3', 'ops set lfo.rate 3; set lfo.depth 3']);
    });

    it('takes back what was asked for ahead of a refused line, and asks for nothing after it', async () => {
        const engine = new FakeEngine();
        engine.refuse.add('set out.audio 1');
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        const lines = ['layout set lfo.x 2', 'set out.audio 1', 'layout set lfo.y 3', 'layout set out.x 1', 'layout set out.y 0'];
        const refused = await session.edit(lines, undefined, { ahead: 3 });
        expect(refused).toEqual({ ok: false, undo: [], reasons: ['set out.audio 1 is not allowed'] });
        // Three ahead, then one more as the first was answered; the refusal stops it,
        // and what was taken, after the refused line too, goes back last first.
        expect(door.heard).toEqual(['hold', ...lines.slice(0, 4), 'layout unset out.x', 'layout unset lfo.y', 'layout unset lfo.x', 'go']);
    });

    it('says the connection went away when it goes while the lines asked for ahead of a refused one are read', async () => {
        const engine = new FakeEngine();
        engine.refuse.add('set out.audio 1');
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, reconnect: false });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        // The first line is refused; the engine goes away before it answers the second, which it may have taken.
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line === 'layout set lfo.x 3' ? [] : answer(line));
        const asking = session.edit(['set out.audio 1', 'layout set lfo.x 3'], undefined, { ahead: 2 });
        await settle();
        door.close();
        const result = await asking;
        expect(result).toMatchObject({ ok: false, gone: true, unknown: true, took: [], undo: [] });
        expect(result.reasons[0]).toBe('set out.audio 1 is not allowed');
        expect(door.heard).toEqual(['hold', 'set out.audio 1', 'layout set lfo.x 3']);
    });

    it('keeps what was taken of an edit sent together when the connection goes away part way, and says so', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, reconnect: false });
        await session.connect();
        const door = engine.doors[0]!;
        door.heard.length = 0;
        // The first line is answered; the engine goes away before it answers the second.
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line.startsWith('layout set ') ? [] : answer(line));
        const taken: string[] = [];
        const asking = session.edit(['set lfo.rate 2', 'layout set lfo.x 3', 'layout set lfo.y 1'], (line) => taken.push(line), { together: true });
        await settle();
        door.close();
        const result = await asking;
        expect(result).toMatchObject({ ok: false, gone: true, unknown: true, took: ['set lfo.rate 2'], undo: ['unset lfo.rate'] });
        expect(taken).toEqual(['set lfo.rate 2']);
        // Nothing was asked to take it back on a connection that is gone.
        expect(door.heard).toEqual(['hold', 'set lfo.rate 2', 'layout set lfo.x 3', 'layout set lfo.y 1']);
    });

    it('hands on what the engine says to everyone', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const seen: string[] = [];
        session.on('value', (ref, value) => seen.push(`value ${ref}=${value}`));
        session.on('failed', (text) => seen.push(`failed ${text}`));
        session.on('print', (node, text) => seen.push(`print ${node}:${text}`));
        session.on('problem', (text) => seen.push(`problem ${text}`));
        session.on('allowed', (kind) => seen.push(`allowed ${kind}`));
        session.on('layout', (_op, line) => seen.push(`layout ${line}`));
        session.on('stamped', (line) => seen.push(`stamped ${line}`));
        const door = engine.doors[0]!;

        const watched = await session.watch('lfo.value');
        expect(watched.lines).toEqual([{ head: 'value', rest: 'lfo.value 0.25' }]);
        door.say('value lfo.value 0.5');
        door.say('failed node \'lfo\' ran out of time');
        door.say('print label "hello there"');
        door.say('problem the patch file is being saved, try again');
        door.say('allowed made.wobble');
        door.say('layout node lfo place x=1 y=2');
        door.say('something new');
        const synced = await session.request('sync');
        expect(synced.lines.map((l) => l.head)).toEqual(['stamped', 'layout']);
        expect(seen).toEqual([
            'value lfo.value=0.25',
            'value lfo.value=0.5',
            'failed node \'lfo\' ran out of time',
            'print label:"hello there"',
            'problem the patch file is being saved, try again',
            'allowed made.wobble',
            'layout node lfo place x=1 y=2',
            'stamped 1.0@p ... node lfo ctl.lfo',
        ]);
        expect(session.values.get('lfo.value')).toBe('0.5');
        expect(session.layout.nodes.get('lfo')!.kind).toBe('place');
    });

    it('hands on that the state of a plugin was named by itself with the op that names it, before anyone can act on that', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'secret', socket: engine.open });
        await session.connect();
        const seen: string[] = [];
        session.on('op', (_op, line) => seen.push(line));
        session.on('named', (node) => seen.push(`named ${node}`));
        const door = engine.doors[0]!;
        door.say('named lfo next');
        expect(seen).toEqual([]);
        door.say('op set lfo.state "a"');
        expect(seen).toEqual(['set lfo.state "a"', 'named lfo']);
        door.say('op set lfo.state "b"');
        door.say('named lfo');
        expect(seen.slice(2)).toEqual(['set lfo.state "b"', 'named lfo']);
    });

    it('hands on the news of jobs, and gives jobs its running and waiting lines', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const seen: unknown[] = [];
        session.on('job', (node, news) => seen.push([node, news]));
        const door = engine.doors[0]!;
        door.say('job gen waiting');
        door.say('job gen started');
        door.say('job gen done kept 0.000');
        door.say('job gen sings');
        const jobs = await session.request('jobs');
        expect(jobs.lines).toEqual([{ head: 'running', rest: 'gen 0.500 making' }, { head: 'waiting', rest: 'two' }]);
        expect(seen).toEqual([
            ['gen', { what: 'waiting', waits: 'worker' }],
            ['gen', { what: 'started' }],
            ['gen', { what: 'done', kept: true, seconds: 0 }],
            ['gen', { what: 'progress', amount: 0.5, word: 'making' }],
        ]);
    });

    it('lists the library, keeps bytes and lists the MIDI inputs, and hands on their news', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        expect(await session.blobs()).toEqual([
            { hash: 'a'.repeat(64), size: 1200, where: 'here', name: 'kick.wav', readers: ['s.sample', 't.sample'] },
            { hash: 'b'.repeat(64), size: 0, where: 'missing', name: '', readers: [] },
        ]);
        expect(await session.midiInputs()).toEqual([{ n: 1, name: 'Minilab3 MIDI' }, { n: 2, name: 'Launch "key"' }]);
        // Bytes the engine has already are not sent again; others follow in pieces.
        const hash = 'c'.repeat(64);
        expect((await session.keepBlob(hash, new Uint8Array(3))).ok).toBe(true);
        expect(door.heard.filter((line) => line.startsWith('blob '))).toEqual([]);
        expect((await session.keepBlob(hash, new Uint8Array(4))).ok).toBe(true);
        expect(door.heard.filter((line) => line.startsWith('blob '))).toHaveLength(1);
        const seen: string[] = [];
        session.on('kept', (h, from) => seen.push(from ? `kept ${h} from ${from}` : `kept ${h}`));
        session.on('heard', (device, bytes) => seen.push(`heard ${device} ${bytes.join(' ')}`));
        door.say(`kept ${hash}`);
        // A result's picture kept beside the patch (`results keep <picture>`) names the picture it came from.
        door.say(`kept ${hash} ${'e'.repeat(64)}`);
        door.say('heard "Launch \\"key\\"" b0 4a 7f');
        expect(seen).toEqual([`kept ${hash}`, `kept ${hash} from ${'e'.repeat(64)}`, 'heard Launch "key" 176 74 127']);
    });

    it('keeps a large file on a conversation of its own, so that nothing else waits until it is written', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const hash = 'd'.repeat(64);
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line.startsWith(`keep ${hash} `) ? [`keeping ${hash}`, 'ok'] : answer(line));
        const sent: number[] = [];
        expect((await session.keepBlob(hash, new Uint8Array((1 << 20) + 1), (n) => sent.push(n))).ok).toBe(true);
        expect(sent.at(-1)).toBe((1 << 20) + 1);
        const [door, apart] = engine.doors;
        expect(door!.heard.some((line) => /^(keep|blob) /.test(line))).toBe(false);
        expect(apart!.heard.map((line) => line.split(' ')[0])).toEqual(['hello', 'keep', 'blob', 'blob', 'blob', 'bye']);
    });

    it('sends the bytes of a keep when the kept said meanwhile is of another hash', async () => {
        const engine = new FakeEngine();
        const other = 'a'.repeat(64);
        const hash = 'd'.repeat(64);
        const answer = engine.answer.bind(engine);
        // Another client's upload of `other` ends while this one asks to keep `hash`.
        engine.answer = (line) => (line.startsWith(`keep ${hash} `) ? [`kept ${other}`, `keeping ${hash}`, 'ok'] : answer(line));
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const door = engine.doors[0]!;
        const kept: string[] = [];
        session.on('kept', (h) => kept.push(h));
        expect((await session.keepBlob(hash, new Uint8Array(4))).ok).toBe(true);
        expect(door.heard.filter((line) => line.startsWith(`blob ${hash} `))).toHaveLength(1);
        expect(kept).toEqual([other]);
    });

    it('hears inputs plugged and unplugged while only listed, and leaves out one that could not be opened', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line === 'notes' ? ['notes taken=0 late=0 most_late_ms=0 waiting=0', 'midi 1 "(not open)"', 'midi 2 "Keys"', 'ok'] : answer(line));
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        expect(await session.midiInputs()).toEqual([{ n: 2, name: 'Keys' }]);
        const seen: string[] = [];
        session.on('midi', (how, name) => seen.push(`${how} ${name}`));
        engine.doors[0]!.say('midi here 2 "Keys"');
        engine.doors[0]!.say('midi opened 1 "Pads"');
        engine.doors[0]!.say('midi closed "Keys"');
        expect(seen).toEqual(['here Keys', 'opened Pads', 'closed Keys']);
    });

    it('keeps the transport lines said to everyone out of other answers, and gives them to a transport request', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const errors = vi.spyOn(console, 'error');
        const warnings = vi.spyOn(console, 'warn');
        const door = engine.doors[0]!;

        // News comes before the answer of the request that is waiting.
        const patch = session.request('patch');
        door.say('transport clock paused position=8 frame=48000');
        expect((await patch).lines.map((l) => l.head)).toEqual(['is', 'is']);
        door.say('transport clock playing position=8 frame=52800');

        const asked = await session.request('transport');
        expect(asked.lines).toEqual([{ head: 'transport', rest: 'clock playing position=4 frame=96000' }]);
        const named = await session.request('transport clock');
        expect(named.lines.map((l) => l.rest)).toEqual(['clock playing position=4 frame=96000']);

        expect(errors).not.toHaveBeenCalled();
        expect(warnings).not.toHaveBeenCalled();
        errors.mockRestore();
        warnings.mockRestore();
    });

    it('tells listeners every transport line, news and answers alike, and asks a transport by name', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const heard: string[] = [];
        session.on('transport', (node, rest) => heard.push(`${node}: ${rest}`));
        engine.doors[0]!.say('transport clock paused position=8 frame=48000');
        const asked = await session.transport('', 'clock');
        expect(asked.lines.map((l) => l.rest)).toEqual(['clock playing position=4 frame=96000']);
        expect(heard).toEqual(['clock: clock paused position=8 frame=48000', 'clock: clock playing position=4 frame=96000']);
        await session.transport('play', 'clock');
        await session.transport('pause');
        expect(engine.doors[0]!.heard.slice(-3)).toEqual(['transport clock', 'transport clock play', 'transport pause']);
    });

    it('fires a trigger input, with or without a number, and refuses one that is not finite without asking', async () => {
        const engine = new FakeEngine();
        engine.refuse.add('fire lfo.rate');
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        expect((await session.fire('loop.record')).ok).toBe(true);
        expect((await session.fire('clock.seek', 0)).ok).toBe(true);
        const refused = await session.fire('lfo.rate');
        expect(refused).toMatchObject({ ok: false, reasons: ['fire lfo.rate is not allowed'] });
        const notANumber = await session.fire('loop.record', Number.NaN);
        expect(notANumber.ok).toBe(false);
        expect(engine.doors[0]!.heard.filter((l) => l.startsWith('fire'))).toEqual(['fire loop.record', 'fire clock.seek 0', 'fire lfo.rate']);
    });

    it('keeps a stretch of what a speaker played, and answers with the sound once it lies there', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        const sound = (n: number) => `blob:${String(n).repeat(64)}:2-bars.wav`;
        engine.answer = (line) => {
            if (line === 'past out') return ['past out rate=48000 from=0 to=1024 phrase=- whole=0 lines=- points=0:/w==', 'ok'];
            // A file may be there before its number is said, and another's comes between.
            if (line === 'past out keep bars 2') return [`recorded out ${sound(6)} 1 past=6`, `recorded out ${sound(7)} 4 past=7 ended=0.25`, 'keeping 7', 'ok'];
            if (line === 'past out keep 10 20') return ['keeping 8', 'ok'];
            if (line === 'past out keep phrase') return ['why nothing was heard', 'refused'];
            return answer(line);
        };
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        expect(await session.past('out')).toMatchObject({ to: 1024, peaks: Uint8Array.of(255) });
        expect(await session.keepPast('out', { bars: 2 })).toEqual({ constant: sound(7), seconds: 4, ended: 0.25 });
        expect(await session.keepPast('out', 'phrase')).toBeNull();
        const later = session.keepPast('out', { from: 10, to: 20 });
        await settle();
        engine.doors[0]!.say(`recorded out ${sound(8)} 0.5 past=8`);
        expect(await later).toEqual({ constant: sound(8), seconds: 0.5 });
        // One a pad or a pedal asked for says how many bars it is.
        const news: unknown[] = [];
        session.on('recorded', (...said) => news.push(said));
        engine.doors[0]!.say(`recorded out ${sound(9)} 4 past=9 ended=1.5 keep=2`);
        engine.doors[0]!.say(`recorded out ${sound(8)} 4 past=10`);
        expect(news).toEqual([['out', sound(9), 4, 9, 1.5, 2], ['out', sound(8), 4, 10, undefined, undefined]]);
    });

    it('hands on takes, stopped plugins and their notes, and reads the kinds again when the ports of a plugin change', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const seen: string[] = [];
        session.on('recorded', (node, constant, seconds) => seen.push(`recorded ${node} ${constant} ${seconds}`));
        session.on('stopped', (node, why) => seen.push(`stopped ${node}: ${why}`));
        session.on('note', (text) => seen.push(`note ${text}`));
        session.on('editor', (node, open) => seen.push(`editor ${node} ${open}`));
        session.on('edited', (node, undo) => seen.push(`edited ${node} ${undo}`));
        session.on('ports', (what, ref) => seen.push(`${what} ${ref}`));
        session.on('op', (op) => seen.push(`op ${op.op} ${session.patch.nodes.get('lfo')?.kind}`));
        let loads = 0;
        session.on('loaded', () => loads++);
        const door = engine.doors[0]!;
        door.say(`recorded rec blob:${'a'.repeat(64)}:rec.wav 1.250`);
        door.say('stopped verb "the host ended"');
        door.say('note Missing: Acme Verb (Acme)');
        door.say('editor verb open');
        door.say('edited verb set verb.mix 0.3');
        // A kind op from another client: the node keeps its id and gets the new kind.
        door.say('op kind lfo ctl.pulse');
        door.say('exposed verb.level_150');
        await session.request('time');
        expect(seen).toEqual([
            `recorded rec blob:${'a'.repeat(64)}:rec.wav 1.25`,
            'stopped verb: the host ended',
            'note Missing: Acme Verb (Acme)',
            'editor verb true',
            'edited verb set verb.mix 0.3',
            'op kind ctl.pulse',
            'exposed verb.level_150',
        ]);
        await vi.waitFor(() => expect(loads).toBe(1));
    });

    it('lists a plugin node\'s parameters, and hands on a scan once the kinds are read again', async () => {
        const engine = new FakeEngine();
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => {
            if (line === 'params m') return ['param m 0 gain port', 'param m 1 level_2 more', 'ok'];
            if (line === 'scan retry /x/a b.clap') return ['scanning', 'ok'];
            return answer(line);
        };
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        expect(await session.params('m')).toEqual([{ index: 0, name: 'gain', port: true }, { index: 1, name: 'level_2', port: false }]);
        expect((await session.scan('/x/a b.clap')).ok).toBe(true);
        expect(engine.doors[0]!.heard).toContain('scan retry /x/a b.clap');
        const scans: unknown[] = [];
        let loads = 0;
        session.on('loaded', () => loads++);
        session.on('scanned', (result) => scans.push({ ...result, loadsBefore: loads }));
        const door = engine.doors[0]!;
        door.say('left-out "/x/a b.clap" "it crashed while it was looked at"');
        door.say('scanned kinds=2 probed=1 known=3 left-out=1');
        await vi.waitFor(() => expect(scans).toHaveLength(1));
        expect(scans[0]).toEqual({ ok: true, kinds: 2, probed: 1, known: 3, leftOut: [{ file: '/x/a b.clap', why: 'it crashed while it was looked at' }], loadsBefore: 1 });
        door.say('scanned failed "the trust mode is locked"');
        await vi.waitFor(() => expect(scans).toHaveLength(2));
        expect(scans[1]).toMatchObject({ ok: false, failed: 'the trust mode is locked', leftOut: [] });
    });

    it('comes back after the engine goes away: greets again, watches again, loads again', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, maxBackoffMs: 1 });
        await session.connect();
        await session.watch('lfo.value');
        const statuses: string[] = [];
        expect(session.hasSnapshot).toBe(true);
        // While it is away and until it has read the patch again, what it
        // holds is not known to be what the engine serves.
        const known: boolean[] = [];
        session.on('status', (status) => { statuses.push(status); known.push(session.hasSnapshot); });
        const pending = session.request('set lfo.rate 2');
        const loaded = new Promise((resolve) => session.on('loaded', resolve));
        engine.patch.push('node more ctl.lfo');
        // Drop the connection before the answer arrives.
        engine.doors[0]!.onmessage = null;
        engine.doors[0]!.close();
        expect(await pending).toMatchObject({ ok: false, gone: true });
        await loaded;
        expect(statuses).toEqual(['retrying', 'live']);
        expect(known).toEqual([false, false]);
        expect(session.hasSnapshot).toBe(true);
        expect(engine.doors).toHaveLength(2);
        expect(engine.doors[1]!.heard).toEqual(['hello oj 1 secret', 'watch lfo.value', 'kinds', 'patch', 'layout']);
        expect(session.patch.nodes.has('more')).toBe(true);
        session.close();
        await settle();
        expect(session.status).toBe('closed');
    });

    it('starts over at a new door when told, after being turned away', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'old', socket: engine.open, maxBackoffMs: 1 });
        await expect(session.connect()).rejects.toThrow(/turned the word away/);
        await session.retarget({ url: 'ws://127.0.0.1:2', word: 'secret' });
        expect(session.status).toBe('live');
        expect(session.url).toBe('ws://127.0.0.1:2');
        expect(engine.doors).toHaveLength(2);
        expect(engine.doors[1]!.heard[0]).toBe('hello oj 1 secret');
        expect(session.patch.nodes.has('lfo')).toBe(true);
    });

    it('takes the lines of a song looked at as the answer, and hears when one it waits for was', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open });
        await session.connect();
        const answer = engine.answer.bind(engine);
        const hash = 'a'.repeat(64);
        engine.answer = (line) => (line === `wave ${hash}` ? [`wave ${hash} frames=9`, 'bands 0 AAAA', 'ok'] : answer(line));
        const said = await session.request(`wave ${hash}`);
        expect(said.lines.map((line) => line.head)).toEqual(['wave', 'bands']);
        const waved: string[] = [];
        session.on('waved', (of) => waved.push(of));
        engine.doors[0]!.say(`waved ${hash}`);
        expect(waved).toEqual([hash]);
    });

    it('says the blob check went unanswered, not that nothing is missing, when the connection drops', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, reconnect: false });
        await session.connect();
        const answer = engine.answer.bind(engine);
        engine.answer = (line) => (line === 'missing' ? [`missing blob:${'a'.repeat(64)}:kick.wav`, 'ok'] : answer(line));
        expect(await session.missingBlobs()).toEqual([expect.objectContaining({ hash: 'a'.repeat(64) })]);
        engine.answer = (line) => (line === 'missing' ? [] : answer(line));
        const pending = session.missingBlobs();
        engine.doors[0]!.close();
        expect(await pending).toBeNull();
    });

    it('gives up connecting when a session that does not reconnect loses its engine before the patch is read', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, reconnect: false });
        const answer = engine.answer.bind(engine);
        // The patch is never answered: the connection goes first.
        engine.answer = (line) => (line === 'patch' ? [] : answer(line));
        const connecting = session.connect();
        await vi.waitFor(() => expect(engine.doors[0]!.heard).toContain('patch'));
        engine.doors[0]!.close();
        const outcome = await Promise.race([connecting.then(() => 'resolved', (error: Error) => error.message), new Promise((resolve) => setTimeout(() => resolve('pending'), 200))]);
        expect(outcome).toBe('the engine went away');
        expect(session.status).toBe('closed');
    });

    it('says a request cannot be made while it is not connected', async () => {
        const session = new CoreSession({ url: 'ws://x', word: 'w', socket: new FakeEngine().open });
        expect(await session.request('patch')).toMatchObject({ ok: false, gone: true });
    });

    it('keeps what an edit had taken when the connection goes part way, and says the rest is not known', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, reconnect: false });
        await session.connect();
        const answer = engine.answer.bind(engine);
        // The last line is never answered: the connection goes first.
        engine.answer = (line) => (line === 'set lfo.rate 3' ? [] : answer(line));
        const pending = session.edit(['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3']);
        await vi.waitFor(() => expect(engine.doors[0]!.heard).toContain('set lfo.rate 3'));
        engine.doors[0]!.close();
        const result = await pending;
        expect(result).toMatchObject({ ok: false, gone: true, unknown: true, undo: ['layout unset lfo.x', 'unset lfo.rate'], took: ['set lfo.rate 2', 'layout set lfo.x 1'] });
        // Never sent at all: nothing of it was done.
        expect(await session.edit(['set lfo.rate 4'])).toMatchObject({ ok: false, gone: true, undo: [] });
        expect((await session.edit(['set lfo.rate 4'])).unknown).toBeUndefined();
    });

    it('says what is left in the patch when the connection goes while a refused edit is taken back', async () => {
        const engine = new FakeEngine();
        const session = new CoreSession({ url: 'ws://x', word: 'secret', socket: engine.open, reconnect: false });
        await session.connect();
        const answer = engine.answer.bind(engine);
        // The last line is refused, and the taking back of the first is never answered.
        engine.refuse.add('set lfo.rate 3');
        engine.answer = (line) => (line === 'unset lfo.rate' ? [] : answer(line));
        const pending = session.edit(['set lfo.rate 2', 'layout set lfo.x 1', 'set lfo.rate 3']);
        await vi.waitFor(() => expect(engine.doors[0]!.heard).toContain('unset lfo.rate'));
        engine.doors[0]!.close();
        expect(await pending).toMatchObject({ ok: false, gone: true, unknown: true, undo: ['unset lfo.rate'], took: ['set lfo.rate 2'] });
    });
});
