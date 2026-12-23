/**
 * A fake engine that several sessions connect to at once, as several pages
 * connect to one `oj serve`: ops on the patch and the layout are applied with
 * the engine's rules for what they need (a node to set, an input not yet
 * wired, an id not taken), answered with the ops that undo them and told to
 * every client as `op` and `layout` lines; a `merge` of a stamped op is
 * applied the same way, its stamp let go; `here` and `who` relay presence as
 * the engine does. Enough of the engine for the collaboration tests, not more.
 */

import { applyOp, cloneDoc, docFromLines, emptyDoc, parseOp, printOp, splitOps, splitRef, type CoreDoc, type CoreOp } from '../protocol';
import type { SocketLike } from '../CoreSession';
import { parseStamped } from '../coreRemoteRelay';

/** The test kind every node is: an `ctl.lfo` with a `rate` input and a `value` output. */
export const LFO = '{"id":"ctl.lfo","dir":null,"in":[{"name":"rate","flow":"value","type":"number","default":1,"min":0.001,"max":100}],"out":[{"name":"value","flow":"value","type":"number","default":0,"fail":"hold"}]}';

/**
 * The answer to `ops <op>; <op>; ...` of an engine that answers each op by
 * itself with `one`: what it told, the `undo` lines of the last op first, and
 * whose they are; or the first refusal, and then nothing was told. An engine
 * that keeps a patch puts it back itself.
 */
export function answerOps(line: string, one: (op: string) => string[]): string[] {
    const answers: string[][] = [];
    for (const op of splitOps(line.slice('ops '.length))) {
        const answer = one(op);
        if (answer.at(-1) !== 'ok') return answer;
        answers.push(answer);
    }
    const undo = answers.map((answer) => answer.filter((l) => l.startsWith('undo ')));
    const told = answers.flatMap((answer) => answer.filter((l) => l !== 'ok' && !l.startsWith('undo ')));
    return [...told, ...[...undo].reverse().flat(), `undos ${undo.map((u) => u.length).join(' ')}`, 'ok'];
}

export class FakeEngine {
    patch: CoreDoc;
    layout: CoreDoc = emptyDoc();
    /** What `kinds` says, one `kind <json>` line each without the word. */
    kinds: string[] = [LFO];
    readonly clients = new Set<FakeSocket>();
    /** Every line any client sent, with its client's number. */
    readonly heard: Array<{ client: number; line: string }> = [];
    /** Refuse the next line this says yes to, with the reason it gives. */
    refuse: ((line: string) => string | null) | null = null;
    /** Answers a line the fake does not know (`fetch`, say) with these lines, `ok` after them; null leaves it to the fake. */
    reply: ((line: string) => string[] | null) | null = null;
    /** Runs before each line is taken, with its client's number: to have another client's line taken first. */
    before: ((client: number, line: string) => void) | null = null;
    private next = 0;

    constructor(patch = ['node lfo ctl.lfo rate=0.5']) {
        this.patch = docFromLines(patch);
    }

    /** A socket for a new client, as `CoreSession`'s socket factory. */
    connect = (): SocketLike => {
        const socket = new FakeSocket(this, ++this.next);
        this.clients.add(socket);
        return socket;
    };

    hear(from: FakeSocket, line: string): void {
        this.before?.(from.id, line);
        this.heard.push({ client: from.id, line });
        const answer = (lines: string[]) => from.say([...lines]);
        if (line.startsWith('hello ')) return answer(['ok oj 1']);
        if (!from.greeted) return;
        const refused = this.refuse?.(line) ?? null;
        if (refused !== null) {
            this.refuse = null;
            return answer([`why ${refused}`, 'refused']);
        }
        const replied = this.reply?.(line) ?? null;
        if (replied !== null) return answer([...replied, 'ok']);
        if (line === 'kinds') return answer([...this.kinds.map((k) => `kind ${k}`), 'ok']);
        if (line === 'patch') return answer([...docLines(this.patch).map((l) => `is ${l}`), 'ok']);
        if (line === 'layout') return answer([...docLines(this.layout).map((l) => `at ${l}`), 'ok']);
        if (line === 'bye') return this.leave(from);
        if (line === 'who') {
            const others = [...this.clients].filter((c) => c !== from && c.here !== null);
            return answer([`you ${from.id}`, ...others.map((c) => `here ${c.id} ${c.here}`), 'ok']);
        }
        if (line.startsWith('here ')) {
            from.here = line.slice('here '.length);
            for (const client of this.clients) if (client !== from && client.greeted) client.say([`here ${from.id} ${from.here}`]);
            return answer(['ok']);
        }
        if (line.startsWith('ops ')) {
            const before = cloneDoc(this.patch);
            const said = answerOps(line, (op) => {
                const undo = undoOf(this.patch, parseOp(op)!);
                if (typeof undo === 'string') return [`why ${undo}`, 'refused'];
                applyOp(this.patch, parseOp(op)!);
                return [`op ${op}`, ...undo.map((u) => `undo ${u}`), 'ok'];
            });
            if (said.at(-1) !== 'ok') this.patch = before;
            const told = said.filter((l) => l.startsWith('op '));
            if (told.length) for (const client of this.clients) if (client.greeted) client.say(told);
            return answer(said.filter((l) => !l.startsWith('op ')));
        }
        const layout = line.startsWith('layout ');
        let text = layout ? line.slice('layout '.length) : line;
        const merge = text.startsWith('merge ');
        if (merge) text = printOp(parseStamped(text.slice('merge '.length))!.op);
        let op: CoreOp | null = null;
        try {
            op = parseOp(text);
        } catch {
            op = null;
        }
        // A merge the patch cannot take has no effect, as in the engine: it is logged and taken.
        if (op && merge && typeof undoOf(layout ? this.layout : this.patch, op) === 'string') return answer(['ok']);
        if (!op) return answer(['ok']);
        const doc = layout ? this.layout : this.patch;
        const undo = undoOf(doc, op);
        if (typeof undo === 'string') return answer([`why ${undo}`, 'refused']);
        applyOp(doc, op);
        const told = `${layout ? 'layout' : 'op'} ${printOp(op)}`;
        for (const client of this.clients) if (client.greeted) client.say([told]);
        answer([...undo.map((u) => `undo ${u}`), 'ok']);
    }

    /** Say a line to every client, as the engine tells news (`render 1 progress ...`). */
    tellAll(line: string): void {
        for (const client of this.clients) if (client.greeted) client.say([line]);
    }

    /** Take a line as from the client numbered `client`, now. */
    hearFrom(client: number, line: string): void {
        const from = [...this.clients].find((c) => c.id === client);
        if (from) this.hear(from, line);
    }

    leave(from: FakeSocket): void {
        if (!this.clients.delete(from)) return;
        if (from.here !== null) for (const client of this.clients) if (client.greeted) client.say([`gone ${from.id}`]);
        from.closed();
    }
}

class FakeSocket implements SocketLike {
    readyState = 0;
    onopen: ((event: unknown) => void) | null = null;
    onmessage: ((event: { data: unknown }) => void) | null = null;
    onclose: ((event: unknown) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;
    greeted = false;
    here: string | null = null;

    private readonly engine: FakeEngine;
    readonly id: number;

    constructor(engine: FakeEngine, id: number) {
        this.engine = engine;
        this.id = id;
        queueMicrotask(() => {
            this.readyState = 1;
            this.onopen?.({});
        });
    }

    send(line: string): void {
        if (this.readyState !== 1) return;
        // Lines are taken in the order they come from all clients, one at a time.
        queueMicrotask(() => {
            this.engine.hear(this, line);
            if (line.startsWith('hello ')) this.greeted = true;
        });
    }

    say(lines: string[]): void {
        queueMicrotask(() => {
            for (const line of lines) if (this.readyState === 1) this.onmessage?.({ data: line });
        });
    }

    close(): void {
        this.engine.leave(this);
    }

    closed(): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        queueMicrotask(() => this.onclose?.({}));
    }
}

/** A document as the lines that make it: nodes, then wires. */
export function docLines(doc: CoreDoc): string[] {
    const nodes = [...doc.nodes].map(([id, node]) => printOp({ op: 'node', id, kind: node.kind, sets: [...node.sets] }));
    const wires = [...doc.wires].map(([to, from]) => printOp({ op: 'wire', from, to }));
    return [...nodes, ...wires];
}

/** The ops that undo `op` on `doc`, last first; or why the engine would refuse it. */
function undoOf(doc: CoreDoc, op: CoreOp): string[] | string {
    switch (op.op) {
        case 'node':
            return doc.nodes.has(op.id) ? `node '${op.id}' already exists` : [`del ${op.id}`];
        case 'del': {
            const node = doc.nodes.get(op.id);
            if (!node) return `there is no node '${op.id}'`;
            const wires = [...doc.wires].filter(([to, from]) => splitRef(to)[0] === op.id || splitRef(from)[0] === op.id);
            return [printOp({ op: 'node', id: op.id, kind: node.kind, sets: [...node.sets] }), ...wires.map(([to, from]) => `wire ${from} -> ${to}`)];
        }
        case 'set':
        case 'unset': {
            const [id, port] = splitRef(op.ref);
            const node = doc.nodes.get(id);
            if (!node) return `there is no node '${id}'`;
            const was = node.sets.get(port);
            return [was === undefined ? `unset ${op.ref}` : `set ${op.ref} ${was}`];
        }
        case 'wire': {
            for (const ref of [op.from, op.to]) if (!doc.nodes.has(splitRef(ref)[0])) return `there is no node '${splitRef(ref)[0]}'`;
            const was = doc.wires.get(op.to);
            return was ? `input '${op.to}' is already wired from '${was}' (unwire it first, or add a mix node)` : [`unwire ${op.to}`];
        }
        case 'unwire': {
            const was = doc.wires.get(op.to);
            return was ? [`wire ${was} -> ${op.to}`] : `input '${op.to}' is not wired`;
        }
        case 'kind': {
            const node = doc.nodes.get(op.id);
            return node ? [`kind ${op.id} ${node.kind}`] : `there is no node '${op.id}'`;
        }
    }
}
