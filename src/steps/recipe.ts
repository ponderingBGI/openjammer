/**
 * The steps a project came by, in order, and what the project is after any
 * of them: what it began as (its base) with every step that is on applied in
 * turn. Undo turns the last step off; nothing takes one away. A step that is
 * turned off or changed leaves the later ones to apply again on top of what
 * is there then.
 *
 * Going back and doing something else begins another version: it has the
 * steps up to there in common with the one it left, and goes on by itself.
 * What is undone or changed in one version is so in that one only.
 *
 * It is made of notes, one line of JSON each, only ever added to
 * (`log.ts`). Nothing here knows an engine or a page.
 */

import { nameWithin } from '../core/keptFree';
import { emptyInside, emptyState, fork, levelOf, settled, take, type State } from './state';

export type Note =
    /** What the project was when its first step was written down. */
    | { k: 'base'; t: number; lines: string[] }
    /** The inside of a group, when it was first read: it is part of the base. */
    | { k: 'kind'; kind: string; lines: string[] }
    /** A step. With `after`, which only an older Openjammer writes, it was put in after that one, further back. A `quiet` one the app did by itself. With `for`, it has in it what those steps did, and they do nothing any more. */
    | { k: 'step'; id: number; t: number; says: string; lines: string[]; after?: number; quiet?: true; for?: number[] }
    /** With `strand`, it says only to who knows no versions what that version has on: who does passes it over. */
    | { k: 'off' | 'on'; ids: number[]; strand?: number }
    /** The project stands at this step, or (0) before the first, and the later ones wait; null: it stands at the last. */
    | { k: 'at'; id: number | null }
    /** What a step does is something else from now on: another value. `strand` as above. */
    | { k: 'edit'; id: number; lines: string[]; strand?: number }
    /** With 0, what the project began as. */
    | { k: 'name'; id: number; name: string }
    /** The project goes on in this version, and so do the notes that follow: at its last step, or `at` that one. With `from`, it begins here: after that step of the version `parent`. With `name` or `away` it says only that about it. */
    | { k: 'strand'; id: number; at?: number; t?: number; from?: number; parent?: number; name?: string; away?: boolean };

export interface Step {
    id: number;
    /** When, in milliseconds since 1970. */
    t: number;
    /** What it did, as the Undo button says it: `Add Reverb`. */
    says: string;
    lines: string[];
    quiet: boolean;
    off: boolean;
    /** A name the person gave this moment. */
    name?: string;
}

/** One of the ways the project went on. */
export interface Version {
    /** 1 is the first. */
    id: number;
    name?: string;
    /** The step it left the other one at (0: before the first); null for the first version. */
    from: number | null;
    /** The version it left; 0 for the first. */
    of: number;
    /** Put away by the person: still there, and not shown. */
    away?: boolean;
    /** When, in milliseconds since 1970. */
    begun: number;
    /** Its last step, which may be one it has in common with others; 0 when it has none. */
    last: number;
}

interface Strand extends Omit<Version, 'last'> {
    /** Every step of it, also those in common with others. A step is the same object in each version until one of them has it otherwise. */
    path: Step[];
    /** The project after so many of its steps. */
    kept: Map<number, State>;
}

/** A state is kept every so many steps, or in a long line at most so many of them, so that any moment is near one. */
const EVERY = 64;
const KEPT = 16;
/** Of how many versions, the last ones looked at. */
const KEPT_OF = 4;

const firstVersion = (): Strand => ({ id: 1, from: null, of: 0, begun: 0, path: [], kept: new Map() });
const sameLines = (a: readonly string[], b: readonly string[]) => a === b || (a.length === b.length && a.every((line, n) => line === b[n]));

export class Recipe {
    /** The step the project stands at while later ones wait; 0 before the first, null at the last. */
    at: number | null = null;
    /** Whether anything was written down yet. */
    begun = false;
    base: State = emptyState();
    /** A name the person gave what the project began as. */
    startName: string | undefined;
    /**
     * Every name a step ever made something of, and what the project began
     * with: of a node, by the kind it is inside of (`nameWithin`), and of a
     * group's kind. A new one takes
     * none of them, for what had it can come back.
     */
    readonly names = new Set<string>();
    private readonly strands = new Map<number, Strand>();
    private strand = firstVersion();
    /** The version each step was made in. */
    private readonly home = new Map<number, Strand>();
    /** Every step by its number, in the one line that who knows no versions sees. A version's path goes along it. */
    private readonly line: number[] = [];
    private readonly places = new Map<number, number>();
    /** What who knows no versions makes of the notes: each step on or off, and where the project stands. It is told what differs from the version the project is in. */
    private readonly plain = new Map<number, { off: boolean; lines: string[] }>();
    private plainAt: number | null = null;
    private listed: Step[] | null = null;
    /** The versions with states kept, the last one asked about first. */
    private recent: Strand[] = [];

    constructor() {
        this.strands.set(1, this.strand);
    }

    /** Begin anew, to be read again. */
    clear(): void {
        for (const all of [this.strands, this.home, this.places, this.plain, this.names]) all.clear();
        this.line.length = 0;
        this.recent = [];
        this.strand = firstVersion();
        this.strands.set(1, this.strand);
        Object.assign(this, { at: null, plainAt: null, listed: null, begun: false, base: emptyState(), startName: undefined });
    }

    /** Take a note in. One that says nothing here is passed over. */
    add(note: Note): void {
        switch (note.k) {
            case 'base':
                if (this.begun) break;
                // Steps with nothing under them lead nowhere: it begins here.
                this.clear();
                this.begun = true;
                this.strand.begun = note.t;
                this.inBase(note.lines);
                break;
            case 'kind':
                if (this.base.insides.has(note.kind)) break;
                for (const { kept } of this.strands.values()) kept.clear();
                this.base.insides.set(note.kind, emptyInside());
                this.inBase(note.lines);
                break;
            case 'step': {
                if (this.places.has(note.id)) break;
                this.name(note.lines);
                const step: Step = { id: note.id, t: note.t, says: note.says, lines: note.lines, quiet: note.quiet === true, off: false };
                const place = note.after === undefined ? this.line.length : note.after === 0 ? 0 : this.place(note.after) + 1;
                this.line.splice(place, 0, step.id);
                for (let n = place; n < this.line.length; n++) this.places.set(this.line[n]!, n);
                this.home.set(step.id, this.strand);
                this.plain.set(step.id, { off: false, lines: note.lines });
                if (place === this.line.length - 1) this.listed?.push(step);
                else this.listed = null;
                this.putIn(step);
                for (const id of note.for ?? []) {
                    this.change(id, (was) => Object.assign(was, { lines: [], quiet: true }));
                    Object.assign(this.plain.get(id) ?? {}, { lines: [] });
                }
                if (note.after !== undefined) this.at = this.plainAt = note.id;
                break;
            }
            case 'off':
            case 'on':
                for (const id of note.ids) Object.assign(this.plain.get(id) ?? {}, { off: note.k === 'off' });
                if (this.isTold(note.strand)) break;
                for (const id of note.ids) {
                    // An older Openjammer did a step of another version again: this one has it now, too.
                    if (note.k === 'on' && this.places.has(id) && this.index(this.strand, id) < 0) {
                        this.putIn({ ...this.step(id)!, ...this.plain.get(id)! });
                        this.listed = null;
                    }
                    else this.change(id, (step) => { step.off = note.k === 'off'; });
                }
                break;
            case 'at': {
                if (note.id !== null && note.id !== 0 && !this.places.has(note.id)) break;
                this.plainAt = note.id;
                // One of another version, by an older Openjammer: the last before it that this one has.
                this.at = note.id && (this.strand.path[this.count(this.strand, note.id) - 1]?.id ?? 0);
                break;
            }
            case 'edit':
                this.name(note.lines);
                Object.assign(this.plain.get(note.id) ?? {}, { lines: note.lines });
                if (!this.isTold(note.strand)) this.change(note.id, (step) => { step.lines = note.lines; });
                break;
            case 'name':
                if (note.id === 0) this.startName = note.name || undefined;
                // The moment has it in every version.
                for (const strand of this.strands.values()) {
                    const step = strand.path[this.index(strand, note.id)];
                    if (step && note.name) step.name = note.name;
                    else if (step) delete step.name;
                }
                break;
            case 'strand': {
                const known = this.strands.get(note.id);
                if (note.from === undefined && (note.name !== undefined || note.away !== undefined)) {
                    if (known && note.name !== undefined) known.name = note.name || undefined;
                    if (known && note.away !== undefined) known.away = note.away;
                } else if (known) {
                    this.enter(known);
                    if (note.at !== undefined && (note.at === 0 || this.has(note.at))) this.at = note.at;
                }
                else if (note.from !== undefined) {
                    const of = this.strands.get(note.parent ?? 0) ?? this.strand;
                    const path = of.path.slice(0, this.count(of, note.from));
                    const kept = new Map([...of.kept].filter(([count]) => count <= path.length));
                    const strand: Strand = { id: note.id, from: note.from, of: of.id, begun: note.t ?? 0, path, kept };
                    this.strands.set(note.id, strand);
                    this.enter(strand);
                }
                break;
            }
        }
    }

    /** Whether a note is only for who knows no versions. The one it is about is the one the project is in, also if the line that said so is lost. */
    private isTold(version: number | undefined): boolean {
        const strand = version === undefined ? undefined : this.strands.get(version);
        if (strand && strand !== this.strand) this.enter(strand);
        return strand !== undefined;
    }

    private enter(strand: Strand): void {
        this.strand = strand;
        strand.away = false;
        this.at = null;
        this.listed = null;
    }

    /** Take back that a version began, which nothing was written down of. The project is in another one by now. */
    drop(version: number): void {
        const strand = this.strands.get(version);
        if (!strand || strand === this.strand) return;
        this.strands.delete(version);
        this.recent = this.recent.filter((one) => one !== strand);
        while (this.line.length && this.home.get(this.line.at(-1)!) === strand) {
            const id = this.line.pop()!;
            for (const all of [this.home, this.places, this.plain]) all.delete(id);
        }
        this.listed = null;
    }

    private name(lines: readonly string[]): void {
        for (const line of lines) {
            const { kind: within, op } = levelOf(line);
            const [, id, kind] = /^node (\S+) (\S+)/.exec(op) ?? [];
            if (id && kind) this.names.add(within ? nameWithin(within, id) : id).add(kind);
        }
    }

    private inBase(lines: readonly string[]): void {
        this.name(lines);
        for (const line of lines) safely(this.base, line);
    }

    /** Put a step in its place on the version the project is in. */
    private putIn(step: Step): void {
        const { path } = this.strand;
        const at = this.below(path, this.places.get(step.id)!);
        path.splice(at, 0, step);
        if (at < path.length - 1) this.listed = null;
        this.forget(at);
    }

    /** Change a step in the version the project is in, and in no other. */
    private change(id: number, by: (step: Step) => void): void {
        const { path } = this.strand;
        const at = this.index(this.strand, id);
        if (at < 0) return;
        const step = path[at]!;
        const shared = [...this.strands.values()].some((other) => other !== this.strand && other.path[this.index(other, id)] === step);
        if (shared) {
            path[at] = { ...step };
            this.listed = null;
        }
        by(path[at]!);
        this.forget(at);
    }

    // ---- the versions ---------------------------------------------------------------

    /** The one the project is in. */
    get version(): number {
        return this.strand.id;
    }

    /** All of them, the first one first. */
    get versions(): Version[] {
        return [...this.strands.values()].map(({ id, name, from, of, away, begun, path }) => ({
            id, from, of, begun, last: path.at(-1)?.id ?? 0, ...(name ? { name } : {}), ...(away ? { away } : {}),
        }));
    }

    /** The steps of a version as they are in it, the oldest first, with those it has in common with others. */
    path(version = this.version): Step[] {
        return [...(this.strands.get(version)?.path ?? [])];
    }

    /** Every step there is, of all versions. One that several have is as the version the project is in has it. */
    get steps(): Step[] {
        return (this.listed ??= this.line.map((id) => this.step(id)!));
    }

    /** Which one it is among all of them, from 0; -1 before the first. */
    place(id: number): number {
        return this.places.get(id) ?? (id === 0 ? -1 : this.line.length - 1);
    }

    step(id: number, version?: number): Step | undefined {
        const strand = this.seenOn(id, version);
        return strand.path[this.index(strand, id)];
    }

    /** The step before one, on its version; 0 for the first. */
    previous(id: number, version?: number): number {
        const strand = this.seenOn(id, version);
        return strand.path[this.count(strand, id) - 2]?.id ?? 0;
    }

    /** Whether a version has this step. */
    has(id: number, version = this.version): boolean {
        const strand = this.strands.get(version);
        return strand !== undefined && this.index(strand, id) >= 0;
    }

    /** The version a step is looked at in: the one asked for, or else the one the project is in, or where it was made. */
    private seenOn(id: number | null, version?: number): Strand {
        const asked = version === undefined ? undefined : this.strands.get(version);
        return asked ?? (id === null || this.index(this.strand, id) >= 0 ? this.strand : this.home.get(id) ?? this.strand);
    }

    /** The version a step is looked at in when none is asked for. */
    versionOf(id: number): number {
        return this.seenOn(id).id;
    }

    /** How many steps of a path are before this place in the line of all. */
    private below(path: readonly Step[], place: number): number {
        let [low, high] = [0, path.length];
        while (low < high) {
            const middle = (low + high) >> 1;
            if (this.places.get(path[middle]!.id)! < place) low = middle + 1;
            else high = middle;
        }
        return low;
    }

    private index({ path }: Strand, id: number): number {
        const place = this.places.get(id);
        if (place === undefined) return -1;
        const at = this.below(path, place);
        return path[at]?.id === id ? at : -1;
    }

    /** How many steps a version has up to this one. */
    private count({ path }: Strand, id: number): number {
        return this.below(path, this.place(id) + 1);
    }

    /** The notes by which the project goes on from where it stands in a version of its own; none that begins one when nothing waits. */
    branch(t: number): Note[] {
        if (this.at === null) return [];
        const { strand, at: from } = this;
        const count = this.count(strand, from);
        if (strand.path.slice(count).every(({ off }) => off)) return [{ k: 'at', id: null }];
        const id = Math.max(...this.strands.keys()) + 1;
        return [{ k: 'strand', id, t, from, parent: strand.id }, ...this.told(id, strand.path.slice(0, count), null)];
    }

    /** The notes by which the project stands there. */
    standing(version: number, at: number | null): Note[] {
        const strand = this.strands.get(version);
        if (!strand || strand === this.strand) return at === this.at ? [] : [{ k: 'at', id: at }];
        return [{ k: 'strand', id: version, ...(at === null ? {} : { at }) }, ...this.told(version, strand.path, at)];
    }

    /** What the end of the file lacks for who knows no versions, when it was cut short. */
    mended(): Note[] {
        if (this.strands.size === 1) return [];
        const { strand, at } = this;
        const notes = this.told(strand.id, strand.path, at);
        return notes.length === 1 && this.plainAt === at ? [] : notes;
    }

    /** What to tell who knows no versions, so that the steps lead there also for them. It is what they know already but for a few. */
    private told(strand: number, path: readonly Step[], at: number | null): Note[] {
        const ids: Record<'off' | 'on', number[]> = { off: [], on: [] };
        const edits: Note[] = [];
        let next = 0;
        for (const id of this.line) {
            const step = path[next]?.id === id ? path[next++] : undefined;
            const [plain, off] = [this.plain.get(id)!, step?.off ?? true];
            if (plain.off !== off) ids[off ? 'off' : 'on'].push(id);
            if (step && !sameLines(step.lines, plain.lines)) edits.push({ k: 'edit', id, lines: step.lines, strand });
        }
        return [...(['off', 'on'] as const).flatMap((k): Note[] => (ids[k].length ? [{ k, ids: ids[k], strand }] : [])), ...edits, { k: 'at', id: at }];
    }

    // ---- what the project is ---------------------------------------------------------

    /** What was worked out for after the step at `place` of the version the project is in, and later, does not hold any more. */
    private forget(place: number): void {
        const { kept } = this.strand;
        for (const n of [...kept.keys()]) if (n > place) kept.delete(n);
    }

    get nextId(): number {
        return this.line.reduce((most, id) => Math.max(most, id), 0) + 1;
    }

    /** The project after the first `count` steps of a version, as the steps leave it. */
    private raw(strand: Strand, count: number): State {
        const { path, kept } = strand;
        if (this.recent[0] !== strand) {
            this.recent = [strand, ...this.recent.filter((one) => one !== strand)];
            for (const old of this.recent.splice(KEPT_OF)) old.kept.clear();
        }
        let every = EVERY;
        while (path.length > every * KEPT) every *= 2;
        for (const n of [...kept.keys()]) if (n % every) kept.delete(n);
        let from = 0;
        for (const n of kept.keys()) if (n <= count && n > from) from = n;
        const state = fork(from ? kept.get(from)! : this.base);
        for (let n = from; n < count; n++) {
            const step = path[n]!;
            if (!step.off) for (const line of step.lines) safely(state, line);
            if ((n + 1) % every === 0) kept.set(n + 1, fork(state));
        }
        return state;
    }

    /**
     * The project after each of the steps `ids`, in order, with those of them
     * that come later still undone, and every other step up to where the
     * project stands: what the project is while undo goes back through them.
     */
    undoing(ids: readonly number[]): State[] {
        if (!ids.length) return [];
        const { strand } = this;
        const first = this.count(strand, ids[0]!) - 1;
        const steps = strand.path.slice(first, this.at === null ? undefined : this.count(strand, this.at));
        const before = this.raw(strand, first);
        return ids.map((_, count) => {
            const undone = new Set(ids.slice(count + 1));
            const state = fork(before);
            for (const step of steps) if (!step.off && !undone.has(step.id)) for (const line of step.lines) safely(state, line);
            return settled(state);
        });
    }

    /** The project after a step (0: before the first), or with null after all of them, in a version (`seenOn`). */
    after(id: number | null, version?: number): State {
        const strand = this.seenOn(id, version);
        return settled(this.raw(strand, id === null ? strand.path.length : this.count(strand, id)));
    }

    /** The project as it stands: at the last step, or where the person went back to. */
    now(): State {
        return this.after(this.at, this.version);
    }

    /** What a step finds before it, with those before it as they are now. */
    before(id: number, version?: number): State {
        const strand = this.seenOn(id, version);
        return settled(this.raw(strand, Math.max(0, this.count(strand, id) - 1)));
    }

    /** Whether a step does nothing now, for what it was about is not there. */
    rests(id: number, version?: number): boolean {
        const step = this.step(id, version);
        if (!step || step.off) return false;
        const state = this.before(id, version);
        return step.lines.length > 0 && !step.lines.map((line) => safely(state, line)).some(Boolean);
    }

    /** Whether a later step that is on says the same input anew, so that a change of `line` in step `id` is not heard at the end. */
    saidAgain(id: number, line: string, version?: number): Step | undefined {
        const about = inputOf(line);
        if (!about) return undefined;
        const strand = this.seenOn(id, version);
        return strand.path.slice(this.count(strand, id)).find((step) => !step.off && step.lines.some((later) => inputOf(later) === about && !levelOf(later).op.startsWith('move ')));
    }
}

/** The input a line sets or unsets, with its level: `song n1.key`. */
function inputOf(line: string): string | null {
    const { level, kind, op } = levelOf(line);
    const ref = /^(?:set|unset|move) (\S+)/.exec(op)?.[1];
    return ref ? `${kind ?? ''} ${level} ${ref}` : null;
}

/** A line nobody here can read changes nothing: a newer Openjammer may have written it. */
function safely(state: State, line: string): boolean {
    try {
        return take(state, line);
    } catch {
        return false;
    }
}

// ---- the lines of the file ------------------------------------------------------

/** How many bytes a line of the file holds at most, with room for the note around them: the engine keeps none over 64 KiB. */
const LONGEST = 60_000;
const utf8 = new TextEncoder();
const bytesOf = (text: string) => utf8.encode(JSON.stringify(text)).length + 1;

/** A line that a note cannot hold whole, in pieces that hold no part of a sound's name: whoever keeps the sounds looks for them line by line. */
function cut(text: string): string[] {
    const pieces: string[] = [];
    // A letter is six bytes at most, one that has to be written as its number.
    for (const most = LONGEST / 6; text.length > most;) {
        const around = text.slice(most - 70, most + 70);
        const name = [...around.matchAll(/blob:[0-9a-f]{64}/g)].find(({ index }) => index < 70 && index + 69 > 70);
        const end = most + (name ? name.index - 70 : 0);
        pieces.push(text.slice(0, end));
        text = text.slice(end);
    }
    return [...pieces, text];
}

/** So many numbers a line holds, however long each is. */
const MOST_IDS = 3000;
const inParts = (note: Note): Note[] =>
    (!('ids' in note) || note.ids.length <= MOST_IDS ? [note] : Array.from({ length: Math.ceil(note.ids.length / MOST_IDS) }, (_, n) => ({ ...note, ids: note.ids.slice(n * MOST_IDS, (n + 1) * MOST_IDS) })));

/** More of the note before, the `n`th of its `of` parts; `on`: its first line goes on from the last one before. */
interface More { k: 'more'; part: number; lines: string[]; on?: true }

/**
 * Notes as lines of the file. Each has a number of its own, from `n` on, so
 * that one written twice is known again; one with much in it goes on in
 * `more` lines, and says how many parts it has.
 */
export function writeNotes(notes: readonly Note[], n: number): string[] {
    return notes.flatMap(inParts).flatMap((note) => {
        if (!('lines' in note)) return [JSON.stringify({ ...note, n: n++ })];
        const parts: Array<{ lines: string[]; on: boolean }> = [{ lines: [], on: false }];
        let long = 0;
        for (const line of note.lines) {
            for (const [at, piece] of (bytesOf(line) > LONGEST ? cut(line) : [line]).entries()) {
                const bytes = bytesOf(piece);
                if (at > 0 || (long + bytes > LONGEST && parts.at(-1)!.lines.length)) {
                    parts.push({ lines: [], on: at > 0 });
                    long = 0;
                }
                parts.at(-1)!.lines.push(piece);
                long += bytes;
            }
        }
        return parts.map(({ lines, on }, part) =>
            JSON.stringify(part ? { k: 'more', part, lines, ...(on ? { on } : {}), n: n++ } : { ...note, lines, ...(parts.length > 1 ? { of: parts.length } : {}), n: n++ }));
    });
}

/** The number a line of the file has, or null for one cut short or without. */
export function numberIn(line: string): number | null {
    try {
        const n = (JSON.parse(line) as { n?: unknown } | null)?.n;
        return Number.isInteger(n) ? (n as number) : null;
    } catch {
        return null;
    }
}

type Read = Record<string, unknown>;
/** What may be left out, and is of this kind when it is there. */
const maybe = (value: unknown, is: (value: unknown) => boolean) => value === undefined || is(value);
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((text) => typeof text === 'string');

function known(note: Read): boolean {
    const id = Number.isInteger(note.id);
    switch (note.k) {
        case 'base': return texts(note.lines);
        case 'more': return Number.isInteger(note.part) && texts(note.lines);
        case 'kind': return typeof note.kind === 'string' && texts(note.lines);
        case 'step': return id && typeof note.says === 'string' && texts(note.lines) && (note.for === undefined || (Array.isArray(note.for) && note.for.every(Number.isInteger)));
        case 'off': case 'on': return Array.isArray(note.ids) && note.ids.every(Number.isInteger) && maybe(note.strand, Number.isInteger);
        case 'at': return id || note.id === null;
        case 'edit': return id && texts(note.lines) && maybe(note.strand, Number.isInteger);
        case 'name': return id && typeof note.name === 'string';
        case 'strand': return id && [note.at, note.t, note.from, note.parent].every((value) => maybe(value, Number.isFinite)) && maybe(note.name, (name) => typeof name === 'string') && maybe(note.away, (away) => typeof away === 'boolean');
        default: return false;
    }
}

/**
 * The notes that lines of the file hold, and the number the next one gets.
 * One cut short, not known or there a second time is passed over, and so is
 * one of which a part is missing: it never came to be, and what it did is
 * written down anew by who finds the project otherwise than its steps.
 */
export function readNotes(lines: readonly string[]): { notes: Note[]; next: number } {
    const notes: Note[] = [];
    const seen = new Set<string>();
    let next = 1;
    /** One that has not all its parts yet; `from`: the number of its first line, which its parts are counted from. */
    let open: { note: Note & { lines: string[] }; of: number; part: number; from: unknown } | null = null;
    for (const line of lines) {
        if (seen.has(line)) continue;
        let note: Read;
        try {
            note = JSON.parse(line) as Read;
        } catch {
            continue;
        }
        if (typeof note !== 'object' || note === null || !known(note)) continue;
        seen.add(line);
        const { n, of, ...said } = note;
        if (Number.isInteger(n)) next = Math.max(next, (n as number) + 1);
        if (said.k !== 'more') {
            open = Number.isInteger(of) && (of as number) > 1 ? { note: said as unknown as Note & { lines: string[] }, of: of as number, part: 1, from: n } : null;
            if (!open) notes.push(said as unknown as Note);
            continue;
        }
        const more = said as unknown as More;
        // A part of another one, whose first line is lost, has another number.
        if (!open || more.part !== open.part || (Number.isInteger(n) && Number.isInteger(open.from) && n !== (open.from as number) + more.part)) continue;
        const { lines: all } = open.note;
        const [first, ...rest] = more.lines;
        if (more.on && first !== undefined) all.push(all.pop()! + first, ...rest);
        else for (const one of more.lines) all.push(one);
        if (++open.part === open.of) {
            notes.push(open.note);
            open = null;
        }
    }
    return { notes, next };
}
