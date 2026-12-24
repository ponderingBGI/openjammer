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

import { emptyInside, emptyState, fork, levelOf, settled, take, type State } from './state';

export type Note =
    /** What the project was when its first step was written down. */
    | { k: 'base'; t: number; lines: string[] }
    /** The inside of a group, when it was first read: it is part of the base. */
    | { k: 'kind'; kind: string; lines: string[] }
    /** A step. With `after`, it was done after that one, further back. A `quiet` one the app did by itself. */
    | { k: 'step'; id: number; t: number; says: string; lines: string[]; after?: number; quiet?: true }
    /** More lines of the note before: a line of the file has a bound. */
    | { k: 'more'; lines: string[] }
    | { k: 'off' | 'on'; ids: number[] }
    /** The project stands at this step, or (0) before the first, and the later ones wait; null: it stands at the last. */
    | { k: 'at'; id: number | null }
    /** What a step does is something else from now on: another value. */
    | { k: 'edit'; id: number; lines: string[] }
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

/** A state is kept every so many steps, so that any moment is a few steps away. */
const EVERY = 64;

export class Recipe {
    readonly steps: Step[] = [];
    /** The step the project stands at while later ones wait; 0 before the first, null at the last. */
    at: number | null = null;
    /** Whether anything was written down yet. */
    begun = false;
    base: State = emptyState();
    private more: string[] | null = null;
    private readonly kept = new Map<number, State>();
    private readonly places = new Map<number, number>();

    /** Begin anew, to be read again. */
    clear(): void {
        this.steps.length = 0;
        this.places.clear();
        this.kept.clear();
        Object.assign(this, { at: null, begun: false, base: emptyState(), more: null, last: null });
    }

    /** Take a note in. One that says nothing here is passed over. */
    add(note: Note): void {
        const grows = this.more;
        this.more = null;
        switch (note.k) {
            case 'base':
                this.begun = true;
                this.forget(0);
                this.base = emptyState();
                this.inBase(note.lines);
                this.more = [];
                break;
            case 'kind':
                if (this.base.insides.has(note.kind)) break;
                this.forget(0);
                this.base.insides.set(note.kind, emptyInside());
                this.inBase(note.lines);
                this.more = [];
                break;
            case 'more':
                if (!grows) break;
                this.more = grows;
                // The base takes its lines as they come; a step holds its own.
                if (grows.length || this.last?.lines === grows) grows.push(...note.lines);
                else this.inBase(note.lines);
                break;
            case 'step': {
                if (this.places.has(note.id)) break;
                const step: Step = { id: note.id, t: note.t, says: note.says, lines: [...note.lines], quiet: note.quiet === true, off: false };
                const place = note.after === undefined ? this.steps.length : note.after === 0 ? 0 : this.place(note.after) + 1;
                this.steps.splice(place, 0, step);
                this.number(place);
                this.forget(place);
                if (note.after !== undefined) this.at = note.id;
                this.more = step.lines;
                this.last = step;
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
                this.change(note.id, (step) => {
                    this.more = step.lines = [...note.lines];
                    this.last = step;
                });
                break;
            case 'name':
                this.change(note.id, (step) => {
                    if (note.name) step.name = note.name;
                    else delete step.name;
                }, false);
                break;
        }
    }

    private last: Step | null = null;

    private inBase(lines: readonly string[]): void {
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
        let from = 0;
        for (const n of this.kept.keys()) if (n <= count && n > from) from = n;
        const state = fork(from ? this.kept.get(from)! : this.base);
        for (let n = from; n < count; n++) {
            const step = this.steps[n]!;
            if (!step.off) for (const line of step.lines) safely(state, line);
            if ((n + 1) % EVERY === 0) this.kept.set(n + 1, fork(state));
        }
        return state;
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

    /** Every id that some step makes: a new one made further back takes none of them. */
    names(): Set<string> {
        const names = new Set<string>();
        for (const { lines } of this.steps) for (const line of lines) {
            const made = /^node (\S+)/.exec(line);
            if (made) names.add(made[1]!);
        }
        return names;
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

/** A line of the file as a note, or null for one cut short or not known. */
export function readNote(line: string): Note | null {
    try {
        const note = JSON.parse(line) as Partial<Record<string, unknown>> & { k?: unknown };
        const texts = (value: unknown) => Array.isArray(value) && value.every((text) => typeof text === 'string');
        const ids = Array.isArray(note.ids) && note.ids.every(Number.isInteger);
        const id = Number.isInteger(note.id);
        const known =
            note.k === 'base' || note.k === 'more' ? texts(note.lines)
            : note.k === 'kind' ? typeof note.kind === 'string' && texts(note.lines)
            : note.k === 'step' ? id && typeof note.says === 'string' && texts(note.lines)
            : note.k === 'off' || note.k === 'on' ? ids
            : note.k === 'at' ? id || note.id === null
            : note.k === 'edit' ? id && texts(note.lines)
            : note.k === 'name' ? id && typeof note.name === 'string'
            : false;
        return known ? (note as unknown as Note) : null;
    } catch {
        return null;
    }
}

/** About how long a line of the file is at most, in letters: the engine keeps no longer one. */
const LONGEST = 40_000;

/** A note as lines of the file: one with much in it goes on in `more` lines. */
export function writeNote(note: Note): string[] {
    if (!('lines' in note)) return [JSON.stringify(note)];
    const parts: string[][] = [[]];
    let long = 0;
    for (const line of note.lines) {
        if (long + line.length > LONGEST && parts.at(-1)!.length) {
            parts.push([]);
            long = 0;
        }
        parts.at(-1)!.push(line);
        long += line.length;
    }
    return parts.map((lines, n) => JSON.stringify(n ? { k: 'more', lines } : { ...note, lines }));
}
