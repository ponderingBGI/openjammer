/**
 * The steps a project came by, in order, and what the project is after any
 * of them: what it began as (its base) with every step that is on applied in
 * turn. Undo turns the last step off; nothing takes one away. A step that is
 * turned off, changed or put in further back leaves the later ones to apply
 * again on top of what is there then.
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
    /** A step. With `after`, it was done after that one, further back. A `quiet` one the app did by itself. With `for`, it has in it what those steps did, and they do nothing any more. */
    | { k: 'step'; id: number; t: number; says: string; lines: string[]; after?: number; quiet?: true; for?: number[] }
    | { k: 'off' | 'on'; ids: number[] }
    /** The project stands at this step, or (0) before the first, and the later ones wait; null: it stands at the last. */
    | { k: 'at'; id: number | null }
    /** What a step does is something else from now on: another value. */
    | { k: 'edit'; id: number; lines: string[] }
    /** With 0, what the project began as. */
    | { k: 'name'; id: number; name: string };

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

/** A state is kept every so many steps, or in a long line at most so many of them, so that any moment is near one. */
const EVERY = 64;
const KEPT = 16;

export class Recipe {
    readonly steps: Step[] = [];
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
    private readonly kept = new Map<number, State>();
    private readonly places = new Map<number, number>();

    /** Begin anew, to be read again. */
    clear(): void {
        this.steps.length = 0;
        this.places.clear();
        this.kept.clear();
        this.names.clear();
        Object.assign(this, { at: null, begun: false, base: emptyState(), startName: undefined });
    }

    /** Take a note in. One that says nothing here is passed over. */
    add(note: Note): void {
        switch (note.k) {
            case 'base':
                if (this.begun) break;
                // Steps with nothing under them lead nowhere: it begins here.
                this.clear();
                this.begun = true;
                this.inBase(note.lines);
                break;
            case 'kind':
                if (this.base.insides.has(note.kind)) break;
                this.forget(0);
                this.base.insides.set(note.kind, emptyInside());
                this.inBase(note.lines);
                break;
            case 'step': {
                if (this.places.has(note.id)) break;
                this.name(note.lines);
                const step: Step = { id: note.id, t: note.t, says: note.says, lines: note.lines, quiet: note.quiet === true, off: false };
                const place = note.after === undefined ? this.steps.length : note.after === 0 ? 0 : this.place(note.after) + 1;
                this.steps.splice(place, 0, step);
                this.number(place);
                this.forget(place);
                for (const id of note.for ?? []) this.change(id, (was) => Object.assign(was, { lines: [], quiet: true }));
                if (note.after !== undefined) this.at = note.id;
                break;
            }
            case 'off':
            case 'on':
                for (const id of note.ids) this.change(id, (step) => { step.off = note.k === 'off'; });
                break;
            case 'at':
                if (note.id === null || note.id === 0 || this.places.has(note.id)) this.at = note.id;
                break;
            case 'edit':
                this.name(note.lines);
                this.change(note.id, (step) => { step.lines = note.lines; });
                break;
            case 'name':
                if (note.id === 0) this.startName = note.name || undefined;
                this.change(note.id, (step) => {
                    if (note.name) step.name = note.name;
                    else delete step.name;
                }, false);
                break;
        }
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

    private change(id: number, by: (step: Step) => void, shows = true): void {
        const place = this.places.get(id);
        if (place === undefined) return;
        by(this.steps[place]!);
        if (shows) this.forget(place);
    }

    /** Which one it is in the line, from 0; -1 before the first. */
    place(id: number): number {
        return this.places.get(id) ?? (id === 0 ? -1 : this.steps.length - 1);
    }

    step(id: number): Step | undefined {
        return this.steps[this.places.get(id) ?? -1];
    }

    private number(from: number): void {
        for (let n = from; n < this.steps.length; n++) this.places.set(this.steps[n]!.id, n);
    }

    /** What was worked out for after the step at `place`, and later, does not hold any more. */
    private forget(place: number): void {
        for (const n of [...this.kept.keys()]) if (n > place) this.kept.delete(n);
    }

    get nextId(): number {
        return this.steps.reduce((most, step) => Math.max(most, step.id), 0) + 1;
    }

    /** The project after the first `count` steps, as the steps leave it. */
    private raw(count: number): State {
        let every = EVERY;
        while (this.steps.length > every * KEPT) every *= 2;
        for (const n of [...this.kept.keys()]) if (n % every) this.kept.delete(n);
        let from = 0;
        for (const n of this.kept.keys()) if (n <= count && n > from) from = n;
        const state = fork(from ? this.kept.get(from)! : this.base);
        for (let n = from; n < count; n++) {
            const step = this.steps[n]!;
            if (!step.off) for (const line of step.lines) safely(state, line);
            if ((n + 1) % every === 0) this.kept.set(n + 1, fork(state));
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
        const first = this.place(ids[0]!);
        const end = this.at === null ? this.steps.length : this.place(this.at) + 1;
        const before = this.raw(first);
        return ids.map((_, count) => {
            const undone = new Set(ids.slice(count + 1));
            const state = fork(before);
            for (const step of this.steps.slice(first, end)) if (!step.off && !undone.has(step.id)) for (const line of step.lines) safely(state, line);
            return settled(state);
        });
    }

    /** The project after a step (0: before the first), or with null after all of them. */
    after(id: number | null): State {
        return settled(this.raw(id === null ? this.steps.length : this.place(id) + 1));
    }

    /** The project as it stands: at the last step, or where the person went back to. */
    now(): State {
        return this.after(this.at);
    }

    /** What a step finds before it, with those before it as they are now. */
    before(id: number): State {
        return settled(this.raw(Math.max(0, this.place(id))));
    }

    /** Whether a step does nothing now, for what it was about is not there. */
    rests(id: number): boolean {
        const step = this.step(id);
        if (!step || step.off) return false;
        const state = this.before(id);
        return step.lines.length > 0 && !step.lines.map((line) => safely(state, line)).some(Boolean);
    }

    /** Whether a later step that is on says the same input anew, so that a change of `line` in step `id` is not heard at the end. */
    saidAgain(id: number, line: string): Step | undefined {
        const about = inputOf(line);
        if (!about) return undefined;
        return this.steps.slice(this.place(id) + 1).find((step) => !step.off && step.lines.some((later) => inputOf(later) === about && !levelOf(later).op.startsWith('move ')));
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

/** More of the note before, the `n`th of its `of` parts; `on`: its first line goes on from the last one before. */
interface More { k: 'more'; part: number; lines: string[]; on?: true }

/**
 * Notes as lines of the file. Each has a number of its own, from `n` on, so
 * that one written twice is known again; one with much in it goes on in
 * `more` lines, and says how many parts it has.
 */
export function writeNotes(notes: readonly Note[], n: number): string[] {
    return notes.flatMap((note) => {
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
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every((text) => typeof text === 'string');

function known(note: Read): boolean {
    const id = Number.isInteger(note.id);
    switch (note.k) {
        case 'base': return texts(note.lines);
        case 'more': return Number.isInteger(note.part) && texts(note.lines);
        case 'kind': return typeof note.kind === 'string' && texts(note.lines);
        case 'step': return id && typeof note.says === 'string' && texts(note.lines) && (note.for === undefined || (Array.isArray(note.for) && note.for.every(Number.isInteger)));
        case 'off': case 'on': return Array.isArray(note.ids) && note.ids.every(Number.isInteger);
        case 'at': return id || note.id === null;
        case 'edit': return id && texts(note.lines);
        case 'name': return id && typeof note.name === 'string';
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
