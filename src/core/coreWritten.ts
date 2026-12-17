/**
 * Written kinds on the page: a kind `made.<name>` whose folder beside the
 * patch holds `kind.oj` and `kind.sig`, a program `oj` compiles itself
 * (`core/README.md`, "A kind written in kind.sig"). It runs only once the
 * person allowed that exact version. The engine's `kinds` answer says so of
 * each (`"written":true,"allowed":…`), and its lines say the rest:
 *
 * - `problem kind 'made.x' did not compile: kind.sig line L, column C: why`
 *   when a version does not build (said once, to every client);
 * - `failed node 'n' waits: kind 'made.x' was written …` when a node waits
 *   for a version that builds to be allowed, `… waits: kind 'made.x' did not
 *   compile: …` when it waits for one that builds;
 * - `failed node 'n' was silenced: it ran for longer than …` (or needs more
 *   memory, or its kind failed): stopped for good, at run time;
 * - `allowed made.x` once the person allowed it (the kinds are read again).
 *
 * This module reads those lines (pure), keeps what they said per kind and per
 * node (`useCoreWritten`), and lets a node on screen say its own build
 * failure, so no toast says it again (`claimBuild`, beside `claimFailures`
 * in `corePictures.ts`).
 */

import { create } from 'zustand';
import type { CoreSession } from './CoreSession';
import type { Kind } from './protocol';

/** How a written kind's id starts (`WRITTEN_PREFIX` in `core/oj/src/kinds.rs`). */
export const WRITTEN_PREFIX = 'made.';

/** Whether a kind is a written one, as the engine's `kinds` answer says it. */
export function isWritten(kind: Pick<Kind, 'written'> | undefined): boolean {
    return kind?.written === true;
}

/** A version that does not build, as the compiler said it. */
export interface BuildError {
    /** The compiler's whole sentence: `kind.sig line 3, column 12: there is no 'cutof': …`. */
    text: string;
    /** 1-based, when the sentence names a place in `kind.sig`. */
    line?: number;
    column?: number;
    /** The sentence after the place. */
    why: string;
}

const DID_NOT_COMPILE = /^kind '([^']+)' did not compile: ([\s\S]*)$/;
const PLACE = /^kind\.sig line (\d+), column (\d+): ([\s\S]*)$/;

/** The compiler's sentence, with its place in `kind.sig` when it names one. */
export function buildError(text: string): BuildError {
    const said = text.trim();
    const place = PLACE.exec(said);
    if (!place) return { text: said, why: said };
    return { text: said, line: Number(place[1]), column: Number(place[2]), why: place[3]!.trim() };
}

/** A `problem` line's rest that says a written kind does not build: the kind and why. */
export function problemOf(rest: string): { kind: string; error: BuildError } | null {
    const found = DID_NOT_COMPILE.exec(rest.trim());
    if (!found || !found[1]!.startsWith(WRITTEN_PREFIX)) return null;
    return { kind: found[1]!, error: buildError(found[2]!) };
}

/** What a `failed` line's rest says of a node of a written kind. */
export type WrittenFailure =
    | { node: string; what: 'waits'; kind: string }
    | { node: string; what: 'broken'; kind: string; error: BuildError }
    | { node: string; what: 'stopped'; reason: string };

/**
 * Read a `failed` line's rest: a node that waits for its written kind to be
 * allowed, one whose kind does not build, or any node stopped at run time
 * (a time or memory limit, a trap). Null for anything else (a job's failure).
 */
export function failureOf(rest: string): WrittenFailure | null {
    const waits = /^node '([^']+)' waits: kind '([^']+)' (.*)$/s.exec(rest);
    if (waits && waits[2]!.startsWith(WRITTEN_PREFIX)) {
        const [, node, kind, said] = waits as unknown as [string, string, string, string];
        const broken = /^did not compile: ([\s\S]*)$/.exec(said);
        if (broken) return { node, what: 'broken', kind, error: buildError(broken[1]!) };
        if (said.startsWith('was written')) return { node, what: 'waits', kind };
        return null;
    }
    const silenced = /^node '([^']+)' was silenced: (.*)$/s.exec(rest);
    if (silenced) return { node: silenced[1]!, what: 'stopped', reason: silenced[2]!.trim() };
    return null;
}

// ---- who says a build failure ---------------------------------------------------------

/** Kinds whose build failure something on screen says itself (a node of it, or the agent's tool waiting for it). */
const SAYS_ITS_BUILD = new Map<string, number>();

/** Say a kind's build failures here: call the returned function when it leaves. */
export function claimBuild(kind: string): () => void {
    SAYS_ITS_BUILD.set(kind, (SAYS_ITS_BUILD.get(kind) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const left = (SAYS_ITS_BUILD.get(kind) ?? 1) - 1;
        if (left > 0) SAYS_ITS_BUILD.set(kind, left);
        else SAYS_ITS_BUILD.delete(kind);
    };
}

/** Nodes on screen that say their own stop at run time (the Stopped pill). */
const SAYS_ITS_STOP = new Map<string, number>();

/** Say a node's stop at run time here: call the returned function when it leaves. */
export function claimStop(node: string): () => void {
    SAYS_ITS_STOP.set(node, (SAYS_ITS_STOP.get(node) ?? 0) + 1);
    let released = false;
    return () => {
        if (released) return;
        released = true;
        const left = (SAYS_ITS_STOP.get(node) ?? 1) - 1;
        if (left > 0) SAYS_ITS_STOP.set(node, left);
        else SAYS_ITS_STOP.delete(node);
    };
}

/**
 * Whether a `failed` line is one a node on screen says itself: its written
 * kind waits or does not build (the node shows Allow, or "Doesn't build", or
 * nothing outside the app), or it was stopped at run time (Stopped).
 */
export function failureClaimed(failed: string): boolean {
    const found = failureOf(failed);
    if (!found) return false;
    return found.what === 'stopped' ? SAYS_ITS_STOP.has(found.node) : SAYS_ITS_BUILD.has(found.kind);
}

/** Whether a `problem` line is a build failure something on screen says itself (`CoreStatusHost` then shows no toast). */
export function buildClaimed(problem: string): boolean {
    const found = problemOf(problem);
    return found !== null && SAYS_ITS_BUILD.has(found.kind);
}

// ---- what the lines said ----------------------------------------------------------------

export interface CoreWrittenState {
    /** By kind: the version on disk does not build, and why. */
    broken: Readonly<Record<string, BuildError>>;
    /** By kind: a node said it waits for this version to be allowed (newer than the kinds answer). */
    waiting: Readonly<Record<string, true>>;
    /** By node: stopped at run time, and why. */
    stopped: Readonly<Record<string, string>>;
    /** The node whose source is shown in place of its face, if any. */
    source: string | null;
}

const EMPTY: CoreWrittenState = { broken: {}, waiting: {}, stopped: {}, source: null };

export const useCoreWritten = create<CoreWrittenState>(() => ({ ...EMPTY }));

function without<T>(map: Readonly<Record<string, T>>, key: string): Record<string, T> {
    if (!(key in map)) return map as Record<string, T>;
    const { [key]: _gone, ...rest } = map;
    return rest;
}

/** A version of `kind` was written from this page: what was said of the one before (and of its `nodes`) no longer holds. */
export function forgetBuild(kind: string, nodes: readonly string[] = []): void {
    const state = useCoreWritten.getState();
    let stopped = state.stopped;
    for (const node of nodes) stopped = without(stopped, node);
    useCoreWritten.setState({ broken: without(state.broken, kind), waiting: without(state.waiting, kind), stopped });
}

/** Take one `problem` line's rest. */
export function heardProblem(rest: string): void {
    const found = problemOf(rest);
    if (!found) return;
    const state = useCoreWritten.getState();
    useCoreWritten.setState({ broken: { ...state.broken, [found.kind]: found.error }, waiting: without(state.waiting, found.kind) });
}

/** Take one `failed` line's rest. */
export function heardFailure(rest: string): void {
    const found = failureOf(rest);
    if (!found) return;
    const state = useCoreWritten.getState();
    if (found.what === 'stopped') useCoreWritten.setState({ stopped: { ...state.stopped, [found.node]: found.reason } });
    // It waits for a grant: this version builds.
    else if (found.what === 'waits') useCoreWritten.setState({ waiting: { ...state.waiting, [found.kind]: true }, broken: without(state.broken, found.kind), stopped: without(state.stopped, found.node) });
    else useCoreWritten.setState({ broken: { ...state.broken, [found.kind]: found.error }, waiting: without(state.waiting, found.kind) });
}

/** The person allowed `kind`: it runs now, and its nodes start afresh. */
export function heardAllowed(kind: string, nodesOf: (kind: string) => readonly string[]): void {
    const state = useCoreWritten.getState();
    let stopped = state.stopped;
    for (const node of nodesOf(kind)) stopped = without(stopped, node);
    useCoreWritten.setState({ waiting: without(state.waiting, kind), stopped });
}

/** Show a node's source in place of its face, or none (`null`). */
export function showSource(node: string | null): void {
    useCoreWritten.setState({ source: node });
}

/**
 * Keep `useCoreWritten` current from a session's lines. A node deleted takes
 * what was said of it along; a patch read afresh (`reloaded`) starts over.
 */
export function attachCoreWritten(session: CoreSession): () => void {
    const nodesOf = (kind: string) => [...session.patch.nodes].filter(([, node]) => node.kind === kind).map(([id]) => id);
    const offs = [
        session.on('problem', heardProblem),
        session.on('failed', heardFailure),
        session.on('allowed', (kind) => heardAllowed(kind, nodesOf)),
        session.on('op', (op) => {
            if (op.op !== 'del' && op.op !== 'kind') return;
            const state = useCoreWritten.getState();
            useCoreWritten.setState({ stopped: without(state.stopped, op.id), source: state.source === op.id ? null : state.source });
        }),
        session.on('reloaded', () => useCoreWritten.setState({ ...EMPTY })),
    ];
    return () => {
        for (const off of offs) off();
        useCoreWritten.setState({ ...EMPTY });
    };
}
