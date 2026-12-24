/**
 * `write_node`: a new kind of node an agent writes, through the desktop app's
 * one write of a kind. It never names a path, starts a process or grants
 * anything: the person allows the kind on its node.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import { ensureRust, RUST_INSTALL_WAIT_MS } from '../../core/coreRust';
import { useCoreRemote } from '../../core/coreRemoteStore';
import { beginWrite, buildError, claimBuild, problemOf, textsHash, wroteKind, WRITTEN_PREFIX } from '../../core/coreWritten';
import { writeKindFromApp, type KindLanguage } from '../../core/desktopEngine';
import type { Position } from '../../engine/types';
import { planEdit } from './patchText';
import type { Found } from './runTool';
import { placesOnCanvas } from '../../utils/canvasInSight';

/** What `write_node` says outside the desktop app: a page never writes a kind. */
export const WRITE_OFF_DESKTOP = 'write_node: writing a node is offered in the desktop app only; build it from the kinds `look` lists.';

/** What `write_node` says while the patch is linked with another person's: a written kind never travels over the link. */
export const WRITE_OVER_LINK = 'write_node: writing a node is not offered while this patch is linked with another person\'s; build it from the kinds `look` lists.';

/** What `write_node` answers when the kind was written and builds. */
export const WRITTEN = 'Written. It plays once the person allows it.';

/**
 * What `write_node` answers for a Rust kind where the compiler is not fenced
 * in: the engine builds it only once the person allowed it, so whether it
 * builds is not known yet.
 */
export const WRITTEN_UNBUILT = 'Written. It is built once the person allows it; a build error then shows on the node and in `look`.';

/**
 * What `write_node` answers for a Rust kind the engine cannot build yet: Rust
 * was installed, but the engine starts again with it only once no take is
 * recorded and no transport rolls (`renew_when_free` in the app).
 */
export const writtenForLater = (kind: string) => `write_node: ${kind} was written. The engine takes the new Rust once no take is recorded and the transport has stopped, and builds it then; look at the node's kind after that, then place its node with edit.`;

/** What the engine says of a kind.rs it has no compiler for (`core/oj/src/kinds.rs`). */
const NO_COMPILER = /there is no Rust compiler to build it|cannot run rustc to build/;

/**
 * How long one `write_node` takes at most, from the call to its answer: its
 * turn behind another call for the same kind, the write, and the wait for the
 * engine's verdict.
 */
export const WRITE_VERDICT_MS = 6_000;
/**
 * The same for a Rust kind, once the compiler is there: a build may take up
 * to 30 s (`core/README.md`, "What the engine guarantees"). The install
 * before it has a deadline of its own (`RUST_INSTALL_WAIT_MS`).
 */
const RUST_WRITE_VERDICT_MS = 45_000;
/** How often it reads the kinds again meanwhile. */
const WRITE_LOOK_MS = 250;

/** A name the engine takes in a kind's id: letters, digits, `_`, `-` and `.`, never starting with `-` or `.`. */
const WRITTEN_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
/** The longest id the app writes (`MOST_ID` in `src-tauri/src/core_engine/write.rs`). */
const MOST_ID = 100;

/** What a promise gives, or `TIMED_OUT` once `end` (a `Date.now()`) has passed. */
const TIMED_OUT = Symbol('timed out');
function before<T>(promise: Promise<T>, end: number): Promise<T | typeof TIMED_OUT> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<typeof TIMED_OUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMED_OUT), Math.max(0, end - Date.now()));
    });
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** The last `write_node` of each kind: the next one waits for it, so one node is ever placed. */
const WRITING = new Map<string, Promise<void>>();

/**
 * `write_node { name, ports, source, language? }`: write the kind
 * `made.<name>` through the app, wait a bounded time for the engine's verdict
 * on it, and answer with the compiler's error, or place one node of it (when
 * the patch has none yet) in one step of undo. Never a path, never a process,
 * never a grant: the person allows it on the node. `language: "rust"` first
 * makes sure the app has Rust (`ensureRust`), within its own deadline.
 */
export async function writeNode(binding: CoreGraphBinding, args: Record<string, unknown>, at?: Position): Promise<Found> {
    if (useCoreRemote.getState().status !== 'off') return { ok: false, summary: WRITE_OVER_LINK };
    const write = writeKindFromApp();
    if (!write) return { ok: false, summary: WRITE_OFF_DESKTOP };
    const language: KindLanguage | null = args.language === undefined || args.language === 'sig' ? 'sig' : args.language === 'rust' ? 'rust' : null;
    if (!language) return { ok: false, summary: `write_node: language is "sig" or "rust", not ${JSON.stringify(args.language)}.` };
    const file = language === 'rust' ? 'kind.rs' : 'kind.sig';
    const asked = typeof args.name === 'string' ? args.name.trim() : '';
    const name = asked.startsWith(WRITTEN_PREFIX) ? asked.slice(WRITTEN_PREFIX.length) : asked;
    const kind = `${WRITTEN_PREFIX}${name}`;
    if (!WRITTEN_NAME.test(name) || kind.length > MOST_ID) {
        return { ok: false, summary: `write_node: a name is letters, digits, _, - and . (starting with a letter, a digit or _), at most ${MOST_ID - WRITTEN_PREFIX.length} long, not ${JSON.stringify(asked)}.` };
    }
    if (typeof args.ports !== 'string' || typeof args.source !== 'string' || !args.source.trim()) {
        return { ok: false, summary: `write_node needs \`ports\` (its kind.oj: one port a line) and \`source\` (its ${file}).` };
    }
    // The manifest names the kind itself: a `kind` line the agent wrote is replaced by this one.
    const body = args.ports.split('\n').filter((line) => !/^\s*kind\s/.test(line)).join('\n').trim();
    const ports = `kind ${kind}\n${body}\n`;
    const source = args.source.endsWith('\n') ? args.source : `${args.source}\n`;

    // Rust first needs the compiler: asked for once, and waited for within its own deadline.
    let built = true;
    if (language === 'rust') {
        const rust = await ensureRust(undefined, RUST_INSTALL_WAIT_MS);
        if (!rust.ok) return { ok: false, summary: `write_node: ${rust.summary}`, data: { kind, rust: false } };
        // Not fenced in here: the engine builds it only once allowed.
        built = rust.confined;
    }
    const end = Date.now() + (language === 'rust' ? RUST_WRITE_VERDICT_MS : WRITE_VERDICT_MS);

    // One call for a kind at a time, the whole of it: a second waits for the first's node.
    const ahead = WRITING.get(kind) ?? Promise.resolve();
    let done = () => {};
    const mine = new Promise<void>((resolve) => {
        done = resolve;
    });
    const tail = ahead.then(() => mine);
    WRITING.set(kind, tail);
    // A placement still on its way when this call answers: the next call waits for it too.
    let placing: Promise<unknown> = Promise.resolve();
    try {
        if ((await before(ahead, end)) === TIMED_OUT) {
            return { ok: false, summary: `write_node: another write of ${kind} is still under way; look at the sound before writing it again.`, data: { kind } };
        }
        return await writeNodeNow(binding, write, { kind, ports, source, language, built, at }, end, (still) => {
            placing = still;
        });
    } finally {
        void placing.then(done, done);
        if (WRITING.get(kind) === tail) void tail.then(() => WRITING.get(kind) === tail && WRITING.delete(kind));
    }
}

/** One kind to write: its id, its two texts, its language, and whether the engine builds it before Allow. */
interface Writing {
    kind: string;
    ports: string;
    source: string;
    language: KindLanguage;
    built: boolean;
    /** Where the person pointed. */
    at?: Position;
}

/** What the step is called that puts a written node in the patch, before its kind. */
export const WRITE = 'Write ';

/** Put one node of a kind in the patch, as one step of undo, unless `go` says it is too late when its turn comes. */
async function placeNode(binding: CoreGraphBinding, kind: string, at: Position | undefined, go: () => boolean): Promise<Found> {
    let id = '';
    let refused = 'the edit was not asked for';
    const answer = await binding.applyEdit((model, claimed) => {
        const planned = planEdit(model, claimed, `node ${kind.slice(WRITTEN_PREFIX.length)} ${kind}`, placesOnCanvas(at));
        if ('refused' in planned) {
            refused = planned.refused;
            return null;
        }
        if (!go()) return null;
        id = planned.added[0]!;
        return planned.lines;
    }, `${WRITE}${kind}`, { quiet: true });
    return answer.ok && id ? { ok: true, summary: '', nodeId: id } : { ok: false, summary: answer.reasons.join('; ') || refused };
}

async function writeNodeNow(
    binding: CoreGraphBinding,
    write: NonNullable<ReturnType<typeof writeKindFromApp>>,
    { kind, ports, source, language, built, at }: Writing,
    end: number,
    hold: (placing: Promise<unknown>) => void,
): Promise<Found> {
    const session = binding.session;
    const seconds = (language === 'rust' ? RUST_WRITE_VERDICT_MS : WRITE_VERDICT_MS) / 1000;
    const answer = built ? WRITTEN : WRITTEN_UNBUILT;
    // Unfenced, the engine has not built it before Allow: no "builds" said of it.
    const written = built ? 'was written and builds' : 'was written';
    const late = { ok: false, summary: `write_node: ${kind} was written, but the engine has not taken it within ${seconds} s; look at the sound before writing it again.`, data: { kind } } satisfies Found;
    // A problem the engine says of this kind that is not its build (its folder, its manifest).
    let other: string | null = null;
    // Its build failures are said here, not in a toast.
    const release = claimBuild(kind);
    const off = session.on('problem', (rest) => {
        if (!problemOf(rest) && new RegExp(`(^|[^A-Za-z0-9_.-])${kind.replace(/[.]/g, '\\.')}([^A-Za-z0-9_-]|$)`).test(rest)) other = rest;
    });
    try {
        // Linked while it waited (for the install, or another write of this kind): not written now.
        if (useCoreRemote.getState().status !== 'off') return { ok: false, summary: WRITE_OVER_LINK, data: { kind } };
        const turn = beginWrite(kind);
        try {
            if ((await before(write(kind, ports, source, language), end)) === TIMED_OUT) {
                return { ok: false, summary: `write_node: the app has not said within ${seconds} s that ${kind} was written; look at the sound before writing it again.`, data: { kind } };
            }
        } catch (error) {
            return { ok: false, summary: `write_node: ${error instanceof Error ? error.message : String(error)}` };
        }
        // The engine's `kinds` answer gives each written kind's version as the hash of its two
        // texts: only the answer for this very version says whether it builds.
        const want = await textsHash(ports, source);
        // Its nodes' stops were of the version before, as on the editor's save.
        const nodes = [...binding.model().patch.nodes].filter(([, node]) => node.kind === kind).map(([id]) => id);
        wroteKind(kind, turn, nodes, want);
        let verdict: { problem?: string } | null = null;
        while (Date.now() < end && !verdict && !other) {
            if ((await before(new Promise((resolve) => setTimeout(resolve, WRITE_LOOK_MS)), end)) === TIMED_OUT) break;
            const kinds = await before(session.loadKinds(), end);
            if (kinds === TIMED_OUT) break;
            const now = kinds?.get(kind);
            if (now?.written === true && now.texts === want) verdict = { problem: now.problem };
        }
        if (other) return { ok: false, summary: `write_node: the engine said: ${other as string}`, data: { kind } };
        if (!verdict || Date.now() >= end) return late;
        if (typeof verdict.problem === 'string') {
            if (language === 'rust' && NO_COMPILER.test(verdict.problem)) return { ok: false, summary: writtenForLater(kind), data: { kind, built: false } };
            const error = buildError(verdict.problem);
            return { ok: false, summary: `write_node: ${kind} does not build: ${error.text}`, data: { kind, error } };
        }
        // One node of it, where add_node puts one, unless the patch has one already.
        const model = binding.model();
        const there = [...model.patch.nodes].find(([, node]) => node.kind === kind)?.[0];
        if (there) return { ok: true, summary: answer, nodeId: there, data: { kind, nodeId: there, placed: false } };
        // Placed within the deadline too: not asked for once it passed, and not waited on past it.
        let sent = false;
        const placing = placeNode(binding, kind, at, () => {
            if (Date.now() >= end) return false;
            sent = true;
            return true;
        });
        hold(placing);
        const placed = await before(placing, end);
        if (placed === TIMED_OUT) {
            if (!sent) return { ok: false, summary: `write_node: ${kind} ${written}, but its node was not placed within ${seconds} s, and will not be; look at the patch before placing one.`, data: { kind, placed: false } };
            return { ok: false, summary: `write_node: ${kind} ${written}, but the engine has not said within ${seconds} s whether it took its node, so it may or may not be in the patch; look at the patch before placing one.`, data: { kind, unknown: true } };
        }
        if (!placed.ok) return { ...placed, summary: `write_node: ${kind} ${written}, but its node could not be placed: ${placed.summary}`, data: { kind, ...(placed.data as object | undefined) } };
        return { ...placed, summary: answer, data: { kind, placed: true, ...(placed.data as object | undefined) } };
    } finally {
        off();
        release();
    }
}

/** For tests: forget the writes under way. */
export function _forgetWritesForTests(): void {
    WRITING.clear();
}
