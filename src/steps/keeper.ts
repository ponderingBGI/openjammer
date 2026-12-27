/**
 * Writes down every step of the project by itself, and goes back to any of
 * them.
 *
 * It follows what the engine says of the patch, the layout, the song and the
 * groups, beside a copy of them as the last step left them. What differs is
 * the next step: one for each step of undo, one for what somebody else did,
 * and quiet ones for what the app does by itself. So whatever changes the
 * project, the steps always lead to it as it is.
 *
 * What a person does in a plugin's own window comes in parts: the values as
 * they are set, the step of undo a moment later, what the plugin holds then
 * after that. All of it is one step in the end.
 *
 * Undo and redo turn steps off and on. Going back, going on in another
 * version, turning an old step off and changing what it did are one edit
 * each: the difference between the project as it is and as the steps then
 * make it, so nothing else moves and what sounds goes on. That edit is a step
 * of undo like any other.
 *
 * The first change after going back begins another version, and the one that
 * was left stays as it was. What the app or a plugin does by itself back there
 * is no change: it waits beside the steps (`loose`), and goes with leaving.
 */

import { describeHistoryEntry } from '../a11y/historyPhrase';
import { TRANSPORT_KIND } from '../core/backstage';
import type { CoreGraphBinding } from '../core/coreGraph';
import { keepFree } from '../core/keptFree';
import { kindAfter, portLine } from '../core/coreGroups';
import { songEditsSent, songEditsWait } from '../core/coreSongQueue';
import { aimOf, cloneDoc, emptyDoc, splitRef, words, type CoreDoc, type Kind } from '../core/protocol';
import { nodeName } from '../engine/registry';
import { useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore, type HistoryEntry } from '../store/historyStore';
import { songWords } from './about';
import { bring, type Wanted } from './bring';
import { StepLog } from './log';
import { Recipe, type Note, type Step } from './recipe';
import { differs, emptyState, fork, insideLines, levelOf, linesOf, stateNow, take, withLoose, type State } from './state';
import { useSteps } from './view';

/** What was not a step of undo is written down once nothing changed for so long, in milliseconds. */
const CALM = 400;
/** How long what was recorded takes to be in the song after the recording stops, in milliseconds. */
const LANDS = 600;
/** What a plugin does by itself so long after a step about its card, in milliseconds, is part of that step: a large sound takes its time. */
const FOLLOWS = 30_000;
/** The steps of undo that a project opened again still has. */
const KEPT_UNDO = 30;

/** The project stands there: in this version, at this step of it. What says so is worked out once it is to be (`Recipe.standing`). */
interface Stand { k: 'stand'; version: number; at: number | null }
type Move = Note | Stand;
/** What an entry of the history is among the steps: what its undo writes down, and its redo. */
interface Moves { undo: Move[]; redo: Move[] }
const isChange = ({ k }: Move) => k === 'off' || k === 'on' || k === 'edit';

const nameOf = (id: string) => {
    const node = useGraphStore.getState().nodes.get(id);
    return node && nodeName(node);
};
const inWords = (lines: string[]) => songWords(lines) ?? describeHistoryEntry({ verbs: [{ domain: 'core', verb: { lines } }], inverse: [], label: 'Edit patch', scope: 'graph' }, nameOf).name;

/** The card that a line gives a value, a kind or a name, or makes, with the group it is inside. */
const cardOf = (line: string): string | undefined => {
    const [, within = '', set, made] = /^(inside \S+ )?(?:layout )?(?:(?:un)?set ([^\s.]+)\.|(?:node|kind) (\S+))/.exec(line) ?? [];
    return set || made ? within + (set || made) : undefined;
};

/** Lines, and more that came after them: of two that set the same input the later one holds. */
const joined = (lines: readonly string[], more: readonly string[]): string[] => {
    const again = new Set(more.map(aimOf));
    return [...lines.filter((line) => !again.has(aimOf(line))), ...more];
};

/** What the input that a line sets was set to in a state. */
function heldBy(state: State, line: string): string | undefined {
    const { level, kind, op } = levelOf(line);
    const ref = /^(?:un)?set (\S+)/.exec(op)?.[1];
    if (!ref || level === 'song') return undefined;
    const [id, port] = splitRef(ref);
    return (kind === null ? state : state.insides.get(kind))?.[level].nodes.get(id)?.sets.get(port);
}

/** A port line as this page writes it, whoever wrote it. */
function portAs(line: string): string {
    const [side, name] = words(line) as ['in' | 'out', string];
    const [port] = kindAfter({ id: '', dir: null, in: [], out: [] } as Kind, line)[side];
    return port ? portLine(side, name, port, port.inside ?? []) : line;
}

export class StepKeeper {
    readonly recipe = new Recipe();
    private readonly binding: CoreGraphBinding;
    private readonly log: StepLog;
    /** The project as the last step left it. */
    private was: State = emptyState();
    /** What changed since: a node of the song by its id, the rest whole. */
    private readonly touched = { patch: false, layout: false, song: new Set<string>(), wholeSong: false, insides: new Set<string>(), byOthers: false };
    /** What somebody else, or the engine, asked for since, as lines of a step. */
    private readonly theirs: string[] = [];
    /** Of that, what a plugin did by itself (`aimOf`): no step of its own. */
    private readonly alone = new Set<string>();
    /** The steps about one card alone that somebody else did: a plugin's step of undo that comes yet has what they did in it. */
    private readonly early = new Map<string, number[]>();
    /** The steps in which another program set nothing but the tempo. */
    private readonly conducted = new Set<number>();
    /** A step of undo of a plugin that a fuller one takes the place of now. */
    private replaced: HistoryEntry | null = null;
    /** The ports of each group, kept current line by line: the kinds are read again only a moment later. */
    private readonly ports = new Map<string, Map<string, string>>();
    /** What was said of the ports of a group before it was read here: the kinds may still say what they were before that. */
    private readonly portsAhead = new Map<string, Map<string, string | null>>();
    private moves = new WeakMap<HistoryEntry, Moves>();
    /** Work on the steps, one after another. */
    private chain: Promise<void>;
    private open: (() => void) | null = null;
    private queued = 0;
    private calmTimer: ReturnType<typeof setTimeout> | null = null;
    private checkTimer: ReturnType<typeof setTimeout> | null = null;
    private lookAgain: ReturnType<typeof setTimeout> | null = null;
    /** An edit of this keeper's own under way: its entry of the history is not a new step. */
    private acting: { label: string; moves: Moves } | null = null;
    /** The engine did not take all of the last one: what differs since is shown among the steps. */
    private missed = false;
    /** While the project stands at an earlier step: that moment with what the app and the plugins did by themselves since. */
    private loose: State | null = null;
    /** When a recording last stopped. */
    private recorded = 0;
    private loaded = false;
    /** Whether the project is read whole: an engine that begins, or a song whose file was changed, holds less for a moment than there is. */
    private whole = false;
    private started = false;
    private stopped = false;
    private readonly offs: Array<() => void>;

    constructor(binding: CoreGraphBinding) {
        this.binding = binding;
        const { session } = binding;
        this.log = new StepLog(session);
        // Nothing is written down before what is there already was read.
        this.chain = new Promise<void>((resolve) => { this.open = resolve; });
        const { touched } = this;
        this.offs = [
            session.on('op', (_op, line, echo) => {
                touched.patch = true;
                if (!echo) this.theirs.push(line);
                this.changed(!echo);
            }),
            session.on('layout', (_op, line, echo) => {
                touched.layout = true;
                if (!echo) this.theirs.push(`layout ${line}`);
                this.changed(!echo);
            }),
            session.on('status', (status) => { if (status !== 'live') this.whole = false; }),
            session.on('songReloaded', () => { this.whole = false; }),
            session.on('song', (op, line, echo) => {
                if (!echo) this.theirs.push(`song ${line}`);
                const about = 'id' in op ? op.id : 'ref' in op ? op.ref.slice(0, op.ref.lastIndexOf('.')) : null;
                if (about !== null) touched.song.add(about);
                this.changed(!echo);
            }),
            session.on('inside', (kind, line) => {
                const port = /^(remove )?((?:in|out) \S+)/.exec(line);
                if (port) this.portSaid(kind, port[2]!, port[1] ? null : portAs(line));
                touched.insides.add(kind);
                this.changed(false);
            }),
            // Before its first change: what it is now is what it was.
            session.on('insideRead', () => { if (this.started) this.meetNew(this.docs()); }),
            session.on('loaded', () => {
                this.loaded = true;
                Object.assign(touched, { patch: true, layout: true });
                this.ports.clear();
                this.portsAhead.clear();
                // Another engine, or the files were changed: what differs is a step too.
                if (this.started) void this.askPen();
            }),
            session.on('songRead', () => {
                touched.wholeSong = true;
                this.whole = this.loaded;
                if (!this.started && this.loaded) this.start();
                else this.changed(true);
            }),
            session.on('stepsFree', () => void this.askPen()),
            binding.onPluginAlone((line) => {
                this.alone.add(aimOf(line));
                this.changed(false);
            }),
            useHistoryStore.subscribe((now, before) => this.followHistory(now, before)),
            useArrangementStore.subscribe((now, before) => { if (before.isRecording && !now.isRecording) this.recorded = Date.now(); }),
        ];
    }

    stop(): void {
        this.stopped = true;
        for (const off of this.offs) off();
        if (this.calmTimer) clearTimeout(this.calmTimer);
        if (this.checkTimer) clearTimeout(this.checkTimer);
        if (this.lookAgain) clearTimeout(this.lookAgain);
        this.log.stop();
        if (useSteps.getState().keeper !== this) return;
        keepFree(new Set());
        useSteps.setState({ keeper: null });
    }

    get session() {
        return this.binding.session;
    }

    /** Whether this page may change the steps: another page on the same project only looks at them. */
    get mine(): boolean {
        return this.log.pen;
    }

    /** Resolves once everything done so far is among the steps, and written down. */
    async idle(): Promise<void> {
        await this.run(async () => { await this.settle(); });
        await this.log.written();
    }

    // ---- the project as it is -----------------------------------------------------

    private docs(): State {
        const { session } = this.binding;
        const now = stateNow(session);
        for (const [kind, { ports }] of now.insides) {
            if (this.ports.has(kind)) continue;
            this.ports.set(kind, ports);
            for (const [port, line] of this.portsAhead.get(kind) ?? []) this.portSaid(kind, port, line);
            this.portsAhead.delete(kind);
        }
        for (const [kind, inside] of now.insides) inside.ports = this.ports.get(kind)!;
        return now;
    }

    /** A port of a group was written, or taken away (null). */
    private portSaid(kind: string, port: string, line: string | null): void {
        const ports = this.ports.get(kind);
        if (!ports) this.portsAhead.set(kind, (this.portsAhead.get(kind) ?? new Map<string, string | null>()).set(port, line));
        else if (line === null) ports.delete(port);
        else ports.set(port, line);
    }

    /** A copy to keep: the session changes its nodes in place. */
    private copy(): State {
        const { patch, layout, song } = this.docs();
        return { patch: cloneDoc(patch), layout: cloneDoc(layout), song: cloneDoc(song), insides: new Map() };
    }

    /** What changed since the last step, as its lines; the copy then holds it too. */
    private diff(): string[] {
        const { touched, was } = this;
        const now = this.docs();
        const some = (doc: CoreDoc): CoreDoc => (touched.wholeSong ? doc : { nodes: new Map([...touched.song].flatMap((id) => (doc.nodes.has(id) ? [[id, doc.nodes.get(id)!] as const] : []))), wires: new Map() });
        const part = (state: State): State => ({
            patch: touched.patch ? state.patch : emptyDoc(),
            layout: touched.layout ? state.layout : emptyDoc(),
            song: some(state.song),
            insides: new Map([...state.insides].filter(([kind]) => touched.insides.has(kind))),
        });
        const lines = differs(part(was), part(now));
        for (const line of lines) take(was, line);
        this.meetNew(now);
        this.theirs.length = 0;
        this.alone.clear();
        Object.assign(touched, { patch: false, layout: false, wholeSong: false, byOthers: false });
        touched.song.clear();
        touched.insides.clear();
        return lines;
    }

    /** What somebody else changed since the last step, but for what `entry` did: a step of its own, which taking `entry` back leaves. The copy then holds it. */
    private apart(entry?: HistoryEntry): string[] {
        if (!this.theirs.length) return [];
        const own = new Set((entry?.verbs ?? []).flatMap((verb) => (verb.domain === 'core' ? verb.verb.lines.map(aimOf) : [])));
        const then = fork(this.was);
        for (const line of this.theirs) if (!own.has(aimOf(line))) take(then, line);
        const lines = differs(this.was, then);
        for (const line of lines) take(this.was, line);
        this.theirs.length = 0;
        return lines;
    }

    /** The groups read for the first time: each was so from the start, as far as anyone knows. */
    private meetNew(now: State): void {
        for (const [kind, inside] of now.insides) {
            if (this.was.insides.has(kind)) continue;
            const known = { patch: cloneDoc(inside.patch), layout: cloneDoc(inside.layout), ports: new Map(inside.ports) };
            this.was.insides.set(kind, known);
            const made = insideLines(kind, known);
            void this.run(async () => this.meet(kind, made));
        }
    }

    /** The inside of a group was read: known to the steps from now on, or changed since they last saw it. */
    private meet(kind: string, lines: string[]): void {
        if (this.recipe.base.insides.has(kind)) this.check();
        else if (this.recipe.begun) this.write({ k: 'kind', kind, lines });
        else this.first.push({ k: 'kind', kind, lines });
    }

    // ---- writing down -------------------------------------------------------------

    private start(): void {
        this.started = true;
        const opened = this.copy();
        this.was = fork(opened);
        this.diff();
        void this.log.read().then((notes) => {
            if (this.stopped) return;
            // An engine that keeps no steps, or a way to it that lets none be asked for.
            if (!notes) return this.stop();
            // It went meanwhile: read once it is back.
            if (notes === 'gone') {
                this.started = false;
                this.loaded = false;
                this.first.length = 0;
                return;
            }
            for (const note of notes) this.recipe.add(note);
            this.mend();
            // Steps with nothing they began from lead nowhere.
            if (!this.recipe.begun) this.recipe.clear();
            this.first.unshift({ k: 'base', t: Date.now(), lines: linesOf(opened) });
            // A new card takes no name an earlier step gave.
            keepFree(this.recipe.names);
            // A project nobody changed yet has nothing beside it.
            if (this.recipe.begun) {
                const lines = differs(withLoose(this.recipe.now(), opened), { ...opened, insides: new Map() });
                if (lines.length) this.step(inWords(lines), lines, !lines.some((line) => !line.startsWith('layout ')));
                this.undoAgain();
            }
            useSteps.setState((view) => ({ keeper: this, turn: view.turn + 1 }));
            this.open?.();
        });
    }

    /** What the project was when it was opened: written down before its first step, not sooner. */
    private readonly first: Note[] = [];

    private write(...notes: Note[]): void {
        if (!this.log.pen) return;
        for (const note of [...(this.recipe.begun ? [] : this.first), ...notes]) {
            this.recipe.add(note);
            this.log.add(note);
        }
        useSteps.setState((view) => ({ turn: view.turn + 1 }));
    }

    /** The end of the file that was cut off in the middle of going to another version, for who knows none. */
    private mend(): void {
        const notes = this.recipe.begun ? this.recipe.mended() : [];
        if (notes.length) this.write(...notes);
    }

    /** Gives back the number of the step; 0 for none, when the app did it by itself while the project stands at an earlier one. */
    private step(says: string, lines: string[], quiet = false, instead: number[] = []): number {
        if (this.recipe.at !== null && this.mine) {
            if (quiet) {
                this.loose ??= this.recipe.now();
                for (const line of lines) take(this.loose, line);
                return 0;
            }
            this.branch();
        }
        const id = this.recipe.nextId;
        this.write({ k: 'step', id, t: Date.now(), says, lines, ...(quiet ? { quiet } : {}), ...(instead.length ? { for: instead } : {}) });
        return id;
    }

    /** Before a change while later steps wait: the project goes on in a version of its own from here. */
    private branch(): void {
        this.write(...this.branching());
        this.loose = null;
    }

    private branching(): Note[] {
        const { recipe, loose } = this;
        const notes = recipe.branch(Date.now());
        const lines = loose && notes.length ? differs(recipe.now(), loose) : [];
        return lines.length ? [...notes, { k: 'step', id: recipe.nextId, t: Date.now(), says: inWords(lines), lines, quiet: true }] : notes;
    }

    private get stand(): Stand {
        return { k: 'stand', version: this.recipe.version, at: this.recipe.at };
    }

    /** The steps the project has in it now, without those that wait. */
    private get done(): Step[] {
        const { recipe } = this;
        const path = recipe.path();
        return recipe.at === null ? path : path.slice(0, path.findIndex(({ id }) => id === recipe.at) + 1);
    }

    /** Whether a line names a sound that no step has yet: a layer that was just played. */
    private isNewSound(line: string): boolean {
        const sounds = line.match(/blob:[0-9a-f]{64}/g) ?? [];
        return sounds.length > 0 && !this.recipe.steps.some((step) => step.lines.some((had) => sounds.some((sound) => had.includes(sound))));
    }

    /** What plugins did by themselves: part of the step that had them do it, or quiet. With `before`, it is what they held all along until those steps. */
    private follow(lines: string[], before?: Step[]): void {
        for (const card of new Set(lines.map(cardOf))) {
            const its = lines.filter((line) => cardOf(line) === card);
            const step = this.done.filter((one) => !one.off && !before?.includes(one) && one.lines.some((line) => cardOf(line) === card)).at(-1);
            if (step && this.recipe.at === null && (before || (!step.quiet && Date.now() - step.t < FOLLOWS))) this.write({ k: 'edit', id: step.id, lines: joined(step.lines, its) });
            else this.step(inWords(its), its, true);
        }
    }

    private isTempo(line: string): boolean {
        const [, id, port] = /^(?:un)?set (\S+)\.(\S+)/.exec(line) ?? [];
        return id !== undefined && (port === 'bpm' || port === 'map') && this.session.patch.nodes.get(id)?.kind === TRANSPORT_KIND;
    }

    /** What came with no step of undo. Of a plugin's card alone, it may be the beginning of one. */
    private others(lines: string[], quiet = false): void {
        if (!lines.length) return;
        const conducts = !quiet && lines.every((line) => this.isTempo(line));
        // One that conducts sets the tempo anew at every scene: the first time is a step, and the others go on with it.
        // While a person looks at an earlier moment it changes nothing there.
        const looks = this.recipe.at !== null && this.conducted.size > 0;
        const goesOn = conducts && (looks || lines.every((line) => this.conducted.has(this.done.filter((step) => !step.off && step.lines.some((one) => aimOf(one) === aimOf(line))).at(-1)?.id ?? 0)));
        const id = this.step(inWords(lines), lines, quiet || goesOn);
        if (!id) return;
        if (conducts) this.conducted.add(id);
        const card = cardOf(lines[0]!);
        if (card !== undefined && lines.every((line) => cardOf(line) === card)) this.early.set(card, [...(this.early.get(card) ?? []), id]);
    }

    /** What a plugin did, as one step: with what of it was written down before, and what the step of undo it takes the place of did. */
    private plugins(entry: HistoryEntry, replaced: HistoryEntry | null, lines: string[]): number | null {
        // What of it is in steps already is so in the version that waits, too: that one keeps it.
        if (this.recipe.at !== null && this.mine) {
            if (!lines.length) return null;
            this.branch();
        }
        const linesOf = (verbs: HistoryEntry['verbs']) => verbs.flatMap((verb) => (verb.domain === 'core' ? verb.verb.lines : []));
        const back = new Map(linesOf(entry.inverse).map((line) => [aimOf(line), line]));
        const cards = new Set(linesOf(entry.verbs).map(cardOf));
        const before = [...cards].flatMap((card) => (card === undefined ? [] : this.early.get(card) ?? []));
        for (const card of cards) if (card !== undefined) this.early.delete(card);
        const had = replaced && this.moves.get(replaced)?.undo.flatMap((note) => (note.k === 'off' ? note.ids : []))[0];
        const { done } = this;
        const begun = new Set<string>();
        const instead = done.filter((step) => {
            if (step.off || step.name || (step.id !== had && !before.includes(step.id))) return false;
            // Another client's is no part of it: what takes this back leads to that, and not to what was before.
            const found = this.recipe.before(step.id);
            const part = step.id === had || step.lines.every((line) => {
                const [aim, was] = [aimOf(line), heldBy(found, line)];
                return begun.has(aim) || (back.has(aim) && back.get(aim) !== line && (was === undefined || back.get(aim)!.endsWith(` ${was}`)));
            });
            if (part) for (const line of step.lines) begun.add(aimOf(line));
            return part;
        });
        // What another step set anew since then stays as that left it.
        const since = (step: Step) => new Set(done.slice(done.indexOf(step) + 1).flatMap((later) => (later.off || instead.includes(later) ? [] : later.lines.map(aimOf))));
        const all = instead.reduceRight((more, step) => {
            const anew = since(step);
            return joined(step.lines.filter((line) => !anew.has(aimOf(line))), more);
        }, lines);
        if (!all.length) return null;
        // What it held before, where nothing said so yet: or nothing could bring that back.
        const found = [...back].flatMap(([aim, was]) => {
            const first = instead.find((step) => step.lines.some((line) => aimOf(line) === aim));
            const then = first ? this.recipe.before(first.id) : this.recipe.now();
            return /^(?:inside \S+ )?set /.test(was) && heldBy(then, was) === undefined ? [was] : [];
        });
        this.follow(found, instead);
        const ids = instead.map((step) => step.id);
        const id = this.step(describeHistoryEntry(entry, nameOf).name, all, false, ids);
        useSteps.setState((view) => (view.chosen !== null && ids.includes(view.chosen) ? { chosen: id } : {}));
        return id;
    }

    private run<T>(work: () => Promise<T>): Promise<T> {
        this.queued++;
        const done = this.chain.then(work);
        this.chain = done.then(() => {}, (error: unknown) => console.warn('[steps]', error)).then(() => { this.queued--; });
        return done;
    }

    private changed(byOthers: boolean): void {
        this.touched.byOthers ||= byOthers;
        if (this.calmTimer) clearTimeout(this.calmTimer);
        if (this.lookAgain) clearTimeout(this.lookAgain);
        this.calmTimer = setTimeout(() => {
            this.calmTimer = null;
            if (!this.started) return;
            // A hand still at it: what it does is a step of its own once it lets go.
            if (!this.whole || this.queued || this.acting || useHistoryStore.getState().open || this.binding.busy() || songEditsWait()) this.changed(false);
            else void this.run(async () => this.rest());
            // The page that writes them down has this one a moment later. Its names are not to be taken here either.
            if (this.started && !this.mine) this.lookAgain = setTimeout(() => void this.readAgain(), 2 * CALM);
        }, CALM);
    }

    /** What changed with no step of undo: by somebody else, or by the app itself. */
    private rest(): void {
        if (!this.whole) return;
        const { byOthers } = this.touched;
        const [alone, lines] = this.parted(() => this.diff());
        const played = this.recipe.at !== null && lines.some((line) => this.isNewSound(line));
        this.others(lines, !byOthers && !played && !lines.some((line) => /^(?:(?:song )?del |song node \S+ (?:track|clip)\b)/.test(line)));
        this.follow(alone);
    }

    /** Lines, and before them those of them that a plugin did by itself. */
    private parted(work: () => string[]): [alone: string[], rest: string[]] {
        const by = new Set(this.alone);
        const lines = work();
        return [lines.filter((line) => by.has(aimOf(line))), lines.filter((line) => !by.has(aimOf(line)))];
    }

    private async settle(): Promise<void> {
        await this.binding.idle();
        await songEditsSent();
        this.rest();
    }

    private followHistory(now: ReturnType<typeof useHistoryStore.getState>, before: ReturnType<typeof useHistoryStore.getState>): void {
        if (!this.started || (now.entries === before.entries && now.cursor === before.cursor)) return;
        const newest = now.entries[now.cursor - 1];
        if (now.entries !== before.entries && newest && !before.entries.includes(newest)) return this.came(newest);
        // Taken out for one with more in it, which comes next.
        const last = before.entries.at(-1);
        this.replaced = last && before.cursor === before.entries.length && now.cursor === before.cursor - 1 && now.entries.length === now.cursor && this.binding.byPlugin(last) ? last : null;
        const moved = (from: number, to: number) => before.entries.slice(from, to).filter((entry) => now.entries.includes(entry));
        const [undone, redone] = [moved(now.cursor, before.cursor).reverse(), moved(before.cursor, now.cursor)];
        if (!undone.length && !redone.length) return;
        void this.run(async () => {
            await this.binding.idle();
            await songEditsSent();
            this.stepApart(this.parted(() => this.apart()));
            this.diff();
            for (const entry of undone) this.move(entry, 'undo');
            for (const entry of redone) this.move(entry, 'redo');
            this.check();
        });
    }

    /** An entry was undone, or done again. */
    private move(entry: HistoryEntry, way: 'undo' | 'redo'): void {
        const moves = this.moves.get(entry);
        if (!moves || !this.mine) return;
        const from = this.stand;
        for (const note of this.say(moves[way])) this.log.add(note);
        this.moves.set(entry, this.wayBack(from, moves, way));
        useSteps.setState((view) => ({ turn: view.turn + 1 }));
    }

    /** Have the steps say this. Gives back the notes to write down for it. A change where later steps wait begins another version. */
    private say(moves: readonly Move[]): Note[] {
        const { recipe } = this;
        const from = this.stand;
        const said = recipe.at !== null && moves.some(isChange) ? this.branching() : [];
        for (const note of said) recipe.add(note);
        for (const move of moves) {
            for (const note of move.k === 'stand' ? recipe.standing(move.version, move.at) : [move]) {
                recipe.add(note);
                said.push(note);
            }
        }
        if (recipe.at !== from.at || recipe.version !== from.version) this.loose = null;
        return said;
    }

    /** The moves of an entry once it went its `way`: back from there leads to where the project stood. */
    private wayBack(from: Stand, moves: Moves, way: 'undo' | 'redo'): Moves {
        const { version, at } = this.recipe;
        if (version === from.version && at === from.at) return moves;
        const back = way === 'undo' ? 'redo' : 'undo';
        // A change that began a version is there and stays so: there is only going to it, and back.
        const began = version !== from.version && moves[way].some(isChange);
        return {
            [way]: began ? [] : moves[way],
            [back]: [...(began ? [] : moves[back].filter(({ k }) => k !== 'stand')), from],
        } as unknown as Moves;
    }

    /** A step of undo came: it is a step here too. */
    private came(entry: HistoryEntry): void {
        const ofPatch = entry.verbs.every((verb) => verb.domain === 'core');
        if (this.acting && ofPatch && entry.label === this.acting.label) {
            this.moves.set(entry, this.acting.moves);
            return;
        }
        const { replaced } = this;
        this.replaced = null;
        const says = describeHistoryEntry(entry, nameOf).name;
        const down = (lines: string[]) => {
            const id = this.binding.byPlugin(entry) ? this.plugins(entry, replaced, lines) : lines.length ? this.step(says, lines) : null;
            // Another page writes the steps down, this one's too, under numbers of its own.
            if (id === null || !this.mine) return;
            this.moves.set(entry, { undo: [{ k: 'off', ids: [id] }], redo: [{ k: 'on', ids: [id] }] });
        };
        // The patch holds it already. What the song's edits lead to is there once the engine took them.
        if (ofPatch && !songEditsWait() && !this.queued) {
            const [theirs, lines] = [this.parted(() => this.apart(entry)), this.diff()];
            void this.run(async () => {
                this.stepApart(theirs);
                down(lines);
            });
        } else {
            void this.run(async () => {
                await songEditsSent();
                this.stepApart(this.parted(() => this.apart(entry)));
                down(this.diff());
            });
        }
    }

    private stepApart([alone, lines]: [alone: string[], rest: string[]]): void {
        this.follow(alone);
        this.others(lines);
    }

    /** Whether the steps lead to the project as it is, a moment from now: what they miss is a quiet step. */
    private check(): void {
        if (this.checkTimer) clearTimeout(this.checkTimer);
        this.checkTimer = setTimeout(() => {
            this.checkTimer = null;
            void this.run(async () => {
                await this.settle();
                this.catchUp();
            });
        }, CALM);
    }

    private catchUp(): void {
        if (!this.whole || !this.recipe.begun) return;
        const now = this.docs();
        const lines = differs(withLoose(this.loose ? fork(this.loose) : this.recipe.now(), now), now);
        // What going back itself left behind is no change made there.
        if (lines.length) this.step(inWords(lines), lines, !this.missed || this.recipe.at !== null);
        this.missed = false;
    }

    /** The engine is another one, or the page that wrote the steps down went: this one does from now on, if nobody else came first. */
    private async askPen(): Promise<void> {
        if (this.started && await this.log.take() !== 'kept') await this.readAgain();
    }

    /** What another page wrote down since. */
    async readAgain(): Promise<void> {
        await this.run(async () => {
            const notes = await this.log.read();
            if (!notes || notes === 'gone') return;
            const { chosen } = useSteps.getState();
            const looked = chosen === null ? undefined : this.recipe.step(chosen);
            this.recipe.clear();
            for (const note of notes) this.recipe.add(note);
            this.loose = null;
            this.mend();
            // Steps by the same numbers may be other ones now.
            this.moves = new WeakMap();
            this.early.clear();
            this.conducted.clear();
            const still = !looked || this.recipe.step(looked.id)?.t === looked.t;
            useSteps.setState((view) => ({ turn: view.turn + 1, chosen: still ? view.chosen : null }));
            if (this.mine) this.check();
        });
    }

    /** Undo goes on where it was when the project was last open. */
    private undoAgain(): void {
        if (useHistoryStore.getState().entries.length || !this.mine) return;
        const { recipe } = this;
        const last = this.done.filter((step) => !step.off && !step.quiet).slice(-KEPT_UNDO);
        const now = recipe.now();
        const undoing = recipe.undoing(last.map(({ id }) => id));
        const entries = last.flatMap((step, n): HistoryEntry[] => {
            const [before, after] = [recipe.before(step.id), recipe.after(step.id)];
            const [there, back] = [differs(before, after, true), differs(after, before, true)];
            if (!there.length) return [];
            const entry: HistoryEntry = { verbs: [{ domain: 'core', verb: { lines: there } }], inverse: [{ domain: 'core', verb: { lines: back } }], label: step.says, scope: 'graph' };
            this.moves.set(entry, { undo: [{ k: 'off', ids: [step.id] }], redo: [{ k: 'on', ids: [step.id] }] });
            this.binding.expectAgain(entry, [...there, ...back], undoing[n]!, now);
            return [entry];
        });
        useHistoryStore.setState({ entries, cursor: entries.length, cleanCursor: entries.length });
    }

    // ---- going back, and changing what was done ------------------------------------

    /**
     * Write something down about the steps, and make the project what they
     * lead to then. What that is, and the way back from it, is worked out once
     * everything asked before is done; null when there is nothing to do. False
     * when it cannot be now. Where the project stood is on the way back without
     * being said.
     */
    private act(what: () => ({ label: string } & Moves) | null | false): Promise<boolean> {
        return this.run(async () => {
            const barred = () => this.stopped || !this.mine || useArrangementStore.getState().isRecording;
            if (barred()) return false;
            // The last take comes in on its track before that may go.
            const lands = this.recorded + LANDS - Date.now();
            if (lands > 0) await new Promise((resolve) => setTimeout(resolve, lands));
            await this.settle();
            // A recording may have begun meanwhile.
            if (barred()) return false;
            // What the steps do not know of yet would go with what they lead to.
            this.catchUp();
            const { recipe } = this;
            if (!this.whole || !recipe.begun) return false;
            const asked = what();
            if (!asked) return asked === null;
            const { label, redo, undo } = asked;
            const [from, before] = [this.stand, new Set(recipe.versions.map(({ id }) => id))];
            const said = this.say(redo);
            const moves = this.wayBack(from, { undo, redo }, 'redo');
            const back = () => {
                const { version } = recipe;
                this.say(moves.undo);
                if (!before.has(version)) recipe.drop(version);
            };
            const is = this.docs();
            const lines = differs(is, withLoose(recipe.now(), is), true);
            this.acting = { label, moves };
            try {
                const answer = lines.length ? await this.binding.applyEdit(() => lines, label, { exact: true, quiet: true }) : { ok: true, gone: false };
                if (answer.gone) {
                    back();
                    return false;
                }
                // Nothing is otherwise, and still it is a step of undo: the ones before it are about where the project stood.
                if (!lines.length) useHistoryStore.getState().record([{ domain: 'core', verb: { lines: [] } }], [{ domain: 'core', verb: { lines: [] } }], label, 'graph');
                // What the engine does not take whole it takes line by line: as much of it as there can be.
                if (!answer.ok) {
                    const refused = await this.binding.applyEach(lines, label);
                    this.missed = refused.length > 0;
                    for (const { line, why } of refused) console.warn(`[steps] ${label}: ${line}: ${why}`);
                }
                await songEditsSent();
            } finally {
                this.acting = null;
            }
            for (const note of said) this.log.add(note);
            this.diff();
            useSteps.setState((view) => ({ turn: view.turn + 1 }));
            this.check();
            return true;
        });
    }

    /**
     * Go to a step (0: before the first): the project is as it was then, and
     * the later ones wait. With null they all apply again. A step of another
     * version is gone to in that one.
     */
    go(id: number | null, version?: number): Promise<boolean> {
        return this.act(() => {
            const { recipe } = this;
            const on = version ?? (id === null ? recipe.version : recipe.versionOf(id));
            if (!recipe.versions.some((one) => one.id === on) || (id && !recipe.has(id, on))) return false;
            // With nothing to wait but what was undone, or what the app did by itself, that is the last moment.
            const path = recipe.path(on);
            const to = id === null || path.slice(path.findIndex((step) => step.id === id) + 1).every((step) => step.off || step.quiet) ? null : id;
            if (to === recipe.at && on === recipe.version) return null;
            const label = to !== null ? `Go back to ${recipe.step(to, on)?.says ?? 'the start'}` : on === recipe.version ? 'Back to now' : this.switching(on);
            return { label, redo: [{ k: 'stand', version: on, at: to }], undo: this.fetched(on) };
        });
    }

    /** Go on in another version, where that one is by now. This one stays as it is, to be gone back to. */
    switchTo(version: number): Promise<boolean> {
        return this.go(null, version);
    }

    private switching(version: number): string {
        return `Switch to ${this.recipe.versions.find(({ id }) => id === version)?.name ?? `Version ${version}`}`;
    }

    /** One that was put away is out again once the project is in it. The way back puts it away. */
    private fetched(version: number): Note[] {
        return this.recipe.versions.find(({ id }) => id === version)?.away ? [{ k: 'strand', id: version, away: true }] : [];
    }

    /** Turn a step off, as if it had never been done, or on again, in the version the project is in. */
    turn(step: Step, on: boolean): Promise<boolean> {
        const ids = [step.id];
        return this.act(() => (!this.has(step) ? false : this.recipe.step(step.id)!.off !== on ? null
            : { label: `${on ? 'Put back' : 'Take out'} ${step.says}`, redo: [{ k: on ? 'on' : 'off', ids }], undo: [{ k: on ? 'off' : 'on', ids }] }));
    }

    /** Whether a step is one of the version the project is in, and not another one by its number. */
    private has({ id, t }: Step): boolean {
        return this.recipe.has(id) && this.recipe.step(id)?.t === t;
    }

    /** Change what a step did, in the version the project is in: its line `at` says `line` from now on. */
    edit(step: Step, at: number, line: string): Promise<boolean> {
        const { id } = step;
        return this.act(() => {
            if (!this.has(step)) return false;
            const was = this.recipe.step(id)!.lines;
            return { label: `Change ${step.says}`, redo: [{ k: 'edit', id, lines: was.map((had, n) => (n === at ? line : had)) }], undo: [{ k: 'edit', id, lines: was }] };
        });
    }

    /** Take something from the moment after step `id`, of any version, into the project as it is: a step like any other. False when nothing came. */
    bring(id: number, wanted: Wanted, label: string, version?: number): Promise<boolean> {
        return this.run(async () => {
            if (useArrangementStore.getState().isRecording) return false;
            await this.settle();
            const now = this.docs();
            const lines = differs(now, bring(now, this.recipe.after(id, version), wanted, this.session.kinds), true);
            return lines.length > 0 && (await this.binding.applyEdit(() => lines, label, { exact: true })).ok;
        });
    }

    /** Give this moment a name, or by none take it away. */
    name(step: Step, name: string): void {
        this.write({ k: 'name', id: step.id, name: name.trim().slice(0, 60) });
    }

    /** Give a version a name, or by none take it away. */
    nameVersion(version: number, name: string): void {
        this.about({ k: 'strand', id: version, name: name.trim().slice(0, 60) });
    }

    /** Put a version away, or have it out again. Not the one the project is in. */
    putAway(version: number, away: boolean): void {
        if (version !== this.recipe.version) this.about({ k: 'strand', id: version, away });
    }

    private about(note: Note & { k: 'strand' }): void {
        // An older Openjammer gives the number of a last line it does not know to its own next one: the empty note is one it knows.
        if (this.recipe.versions.some(({ id }) => id === note.id)) this.write(note, { k: 'on', ids: [] });
    }
}

/** Keep the steps of the project a binding shows. Gives back what ends it. */
export function attachSteps(binding: CoreGraphBinding): () => void {
    const keeper = new StepKeeper(binding);
    return () => keeper.stop();
}
