/**
 * The agent's tools on the core (`?core=1`): the same tool names the agent
 * calls everywhere, answered against the engine that serves the patch.
 *
 * - Graph edits are op lines (`coreToolLines.ts`) asked for through the graph
 *   binding as ONE edit each: a tool call or a whole batch is taken by the
 *   engine whole or refused whole, and is one step of the person's undo
 *   history, next to their own edits (Ctrl+Z takes back the agent's last
 *   edit as it takes back theirs). The engine's refusal comes back to the
 *   agent with the engine's reasons.
 * - Reads (`get_graph`, `list_node_types`, `find_nodes`) give the patch, the
 *   kinds and their ports as the engine said them.
 * - Diagnostics read the engine: `audio`, `notes`, `plugins`, `check`,
 *   `missing`, its `problem`, `failed` and `print` lines (kept in the log
 *   under the scope `core`), and `watch` for a live value.
 * - The timeline tools go on through the arrangement store, which
 *   `coreSong.ts` keeps in step with the engine's song.
 * - `export_song` asks the engine to render the song (`render song ...`, the
 *   File ▸ Export dialog's request). The engine keeps the file only beside the
 *   patch, in its folder of stored bytes: `outPath` is not used here, and the
 *   answer says where the file lies.
 * - `write_node` writes a node as a small program (a written kind,
 *   `kinds/made.<name>/` with `kind.oj` and `kind.sig`, or `kind.rs` with
 *   `language: "rust"`), in the desktop app only, through the app's write
 *   (`writeKindFromApp`): it names no path and allows nothing. For Rust it
 *   first makes sure the app has the compiler (`ensureRust`: the app's own
 *   dialog, once; a no is remembered). It answers with the compiler's error,
 *   or places one node of the kind, which plays once the person allows it on
 *   the node.
 *   `author_code_node` and `author_dsp_node` point to it.
 *
 * Every tool call is async here: the engine answers over a socket.
 */

import { useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore } from '../store/historyStore';
import { useAudioStore } from '../store/audioStore';
import { useLogStore } from '../store/logStore';
import { applyTheme, getSavedThemeId, getThemeById, saveThemeId } from '@openjammer/oj-tokens';
import { useCoreRuntime } from '../core/coreRuntime';
import type { CoreGraphBinding } from '../core/coreGraph';
import type { CoreModel } from '../core/projection';
import { BUFFER_MS, changeAudio, ENGINE_LATENCY_MS, LOW_LATENCY_MS, listDevices, useCoreAudioSettings } from '../core/coreAudioSettings';
import { CORE_SONG_LACKS } from '../core/coreSongNotes';
import { splitRef } from '../core/protocol';
import { firstTransport } from '../core/coreTransport';
import { gatherDiagnostics } from '../utils/diagnostics';
import { exportForAgentOnCore } from '../components/Export/coreSongExport';
import { safeExportFilename } from '../components/Export/exportSpec';
import type { BounceSpec } from '../components/Export/types';
import { applyToolCall, type AppliedToolResult, type DspNodeRegistrar } from './tools';
import { createEnvPort } from './envAdapter';
import { createArrangementPort } from './arrangementAdapter';
import {
    buildBatch,
    CORE_EDIT_TOOLS,
    findNodes,
    graphOf,
    listKinds,
    nodeInfo,
    planCalls,
    SINK_KIND,
    validateCorePlan,
} from './coreToolLines';
import { SIGNAL_SILENCE_FLOOR, type AgentToolCall, type EditTimelineArgs, type SettingsPatch } from './types';
import type { Verb } from '../song/verbs';
import type { WorkflowPlan } from './plan';
import type { Arrangement } from '../song/types';
import { writeKindFromApp, type KindLanguage } from '../core/desktopEngine';
import { ensureRust, RUST_INSTALL_WAIT_MS } from '../core/coreRust';
import { useCoreRemote } from '../core/coreRemoteStore';
import { beginWrite, buildError, claimBuild, problemOf, textsHash, wroteKind, WRITTEN_PREFIX } from '../core/coreWritten';

const NO_OP = (): void => {};

/** The graph binding when the page runs on the core, else null. */
export function coreBinding(): CoreGraphBinding | null {
    return useCoreRuntime.getState().binding;
}

/** What `author_code_node` and `author_dsp_node` say on the core: one sentence, pointing to `write_node`. */
export const AUTHOR_ON_CORE = 'On the core a new node is written in kind.sig with write_node, in the desktop app; build from the kinds list_node_types lists first.';

/** What `write_node` says outside the desktop app: a page never writes a kind. */
export const WRITE_OFF_DESKTOP = 'write_node: writing a node is offered in the desktop app only; build it from the kinds list_node_types lists.';

/** What `write_node` says while the patch is linked with another person's: a written kind never travels over the link. */
export const WRITE_OVER_LINK = 'write_node: writing a node is not offered while this patch is linked with another person\'s; build it from the kinds list_node_types lists.';

/** What `write_node` answers when the kind was written and builds. */
export const WRITTEN = 'Written. It plays once the person allows it.';

/**
 * What `write_node` answers for a Rust kind where the compiler is not fenced
 * in: the engine builds it only once the person allowed it, so whether it
 * builds is not known yet.
 */
export const WRITTEN_UNBUILT = 'Written. It is built once the person allows it; a build error then shows on the node and in get_diagnostics.';

/**
 * What `write_node` answers for a Rust kind the engine cannot build yet: Rust
 * was installed, but the engine starts again with it only once no take is
 * recorded and no transport rolls (`renew_when_free` in the app).
 */
export const writtenForLater = (kind: string) => `write_node: ${kind} was written. The engine takes the new Rust once no take is recorded and the transport has stopped, and builds it then; read get_diagnostics after that, then place its node with add_node.`;

/** What the engine says of a kind.rs it has no compiler for (`core/oj/src/kinds.rs`). */
const NO_COMPILER = /there is no Rust compiler to build it|cannot run rustc to build/;

/**
 * How long one `write_node` takes at most, from the call to its answer: its
 * turn behind another call for the same kind, the write, and the wait for the
 * engine's verdict. Under the 10 s the Pi extension waits for an answer.
 */
export const WRITE_VERDICT_MS = 6_000;
/**
 * The same for a Rust kind, once the compiler is there: a build may take up
 * to 30 s (`core/README.md`, "What the engine guarantees"). The install
 * before it has a deadline of its own (`RUST_INSTALL_WAIT_MS`); the Pi
 * extension waits for both.
 */
export const RUST_WRITE_VERDICT_MS = 45_000;
/** How often it reads the kinds again meanwhile. */
const WRITE_LOOK_MS = 250;

/** A name the engine takes in a kind's id: letters, digits, `_`, `-` and `.`, never starting with `-` or `.`. */
const WRITTEN_NAME = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
/** The longest id the app writes (`MOST_ID` in `src-tauri/src/core_engine/write.rs`). */
const MOST_ID = 100;

/** What `export_song` says on the core of an `outPath`: the engine writes nowhere but beside the patch. */
export const EXPORT_PATH_ON_CORE = 'On the core the engine keeps the file beside the patch, in its folder of stored bytes; outPath is not used. The person saves a copy elsewhere with File, Export.';

const RATES = new Set([44_100, 48_000, 88_200, 96_000]);

/** `export_song` on the core: the song rendered by the engine, the same request as the Export dialog's. */
async function exportSong(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<AppliedToolResult> {
    const sampleRate = Number(args.sampleRate ?? 48_000);
    const bitDepth = String(args.bitDepth ?? '24');
    const format = String(args.format ?? 'wav');
    const tail = (args.tail ?? { mode: 'auto' }) as { mode?: string; seconds?: unknown };
    if (!RATES.has(sampleRate)) return { ok: false, summary: `export_song: sampleRate is 44100, 48000, 88200 or 96000, not ${String(args.sampleRate)}.`, undo: NO_OP };
    if (!['16', '24', '32f'].includes(bitDepth)) return { ok: false, summary: `export_song: bitDepth is 16, 24 or 32f, not ${bitDepth}.`, undo: NO_OP };
    if (format !== 'wav' && format !== 'flac') return { ok: false, summary: `export_song: format is wav or flac, not ${format}.`, undo: NO_OP };
    if (format === 'flac' && bitDepth === '32f') return { ok: false, summary: 'export_song: FLAC holds 16 or 24 bits, not 32-bit floats.', undo: NO_OP };
    const seconds = Number(tail.seconds);
    if (tail.mode === 'fixed' && !(Number.isFinite(seconds) && seconds >= 0)) return { ok: false, summary: 'export_song: a fixed tail needs seconds of 0 or more.', undo: NO_OP };
    const spec: BounceSpec = {
        sampleRate: sampleRate as BounceSpec['sampleRate'],
        bitDepth: bitDepth as BounceSpec['bitDepth'],
        format,
        tail: tail.mode === 'fixed' ? { mode: 'fixed', seconds } : { mode: 'auto' },
    };
    const name = safeExportFilename(useArrangementStore.getState().arrangement?.name);
    try {
        const data = await exportForAgentOnCore({ session: binding.session, idle: binding.idle ? () => binding.idle() : undefined }, spec, name);
        const notes = data.notes.length ? ` The engine said: ${data.notes.join(' ')}` : '';
        const peak = Number.isFinite(data.maxSamplePeakDbfs) ? `${data.maxSamplePeakDbfs.toFixed(2)} dBFS` : 'silence';
        return {
            ok: true,
            summary: `Exported the song: ${(data.frames / data.sampleRate).toFixed(2)} s, peak ${peak}, ${data.clippedSampleCount} clipped sample(s), at ${data.path}.${notes}${typeof args.outPath === 'string' && args.outPath ? ` ${EXPORT_PATH_ON_CORE}` : ''}`,
            undo: NO_OP,
            data,
        };
    } catch (error) {
        return { ok: false, summary: `export_song: ${error instanceof Error ? error.message : String(error)}`, undo: NO_OP };
    }
}

const registrarUnused: DspNodeRegistrar = { registerDspNode: () => NO_OP, registerCodeNode: () => NO_OP };

/**
 * Apply one tool call on the core. Never throws: what cannot be done comes
 * back as `ok: false` with why.
 */
export async function applyCoreToolCall(call: AgentToolCall, binding: CoreGraphBinding): Promise<AppliedToolResult> {
    try {
        return await apply(call, binding);
    } catch (error) {
        return { ok: false, summary: `${call.name} failed: ${error instanceof Error ? error.message : String(error)}`, undo: NO_OP };
    }
}

async function apply(call: AgentToolCall, binding: CoreGraphBinding): Promise<AppliedToolResult> {
    const args = (call.args ?? {}) as Record<string, unknown>;
    switch (call.name) {
        case 'get_graph': {
            const data = graphOf(binding.model());
            return { ok: true, summary: `Read the patch: ${data.nodes.length} node(s), ${data.connections.length} wire(s).`, undo: NO_OP, data };
        }
        case 'list_node_types': {
            const data = listKinds(binding.model().kinds);
            return { ok: true, summary: `Listed ${data.length} kind(s) the engine knows.`, undo: NO_OP, data };
        }
        case 'find_nodes': {
            const type = typeof args.type === 'string' && args.type ? args.type : undefined;
            const data = findNodes(binding.model(), type);
            return { ok: true, summary: `Found ${data.length} node(s) of ${type ? `"${type}"` : 'any kind'}.`, undo: NO_OP, data };
        }
        case 'add_node':
        case 'remove_node':
        case 'update_node_data':
        case 'add_connection':
        case 'remove_connection':
            return edit(binding, [call], labelOf(call), false);
        case 'batch_apply': {
            const calls = Array.isArray(args.calls) ? (args.calls as AgentToolCall[]) : [];
            if (!calls.length) return { ok: true, summary: 'batch_apply: nothing to apply.', undo: NO_OP, data: { status: [] } };
            const nested = calls.findIndex((c) => !CORE_EDIT_TOOLS.has(c?.name));
            if (nested >= 0) {
                return { ok: false, summary: `batch_apply: call ${nested} (${calls[nested]?.name}) cannot be in a batch; a batch holds add_node, remove_node, update_node_data, add_connection and remove_connection.`, undo: NO_OP };
            }
            return edit(binding, calls, `Agent: ${calls.length} edits`, true);
        }
        case 'validate_plan': {
            const errors = validateCorePlan(binding.model(), args as unknown as WorkflowPlan);
            return { ok: true, summary: errors.length ? `validate_plan: ${errors.length} issue(s) found.` : 'validate_plan: the plan is sound by the engine\'s rules.', undo: NO_OP, data: errors };
        }
        case 'emit_plan':
            return emitPlan(binding, args as unknown as WorkflowPlan);
        case 'author_code_node':
        case 'author_dsp_node':
            return { ok: false, summary: AUTHOR_ON_CORE, undo: NO_OP };
        case 'write_node':
            return writeNode(binding, args);
        case 'export_song':
            return exportSong(binding, args);
        case 'get_logs':
            // The engine's lines are in the same log, under the scope `core`.
            return applyToolCall(call, null as never, registrarUnused, undefined, createEnvPort());
        case 'get_diagnostics':
            return typeof args.nodeId === 'string' && args.nodeId ? nodeDiagnostics(binding, args.nodeId) : diagnostics(binding);
        case 'get_signal':
            return signal(binding, args);
        case 'get_settings':
            return settings(binding);
        case 'update_settings':
            return updateSettings(binding, (args.patch ?? {}) as CoreSettingsPatch);
        case 'describe_arrangement':
        case 'edit_timeline':
            return timeline(call, binding);
        default:
            return { ok: false, summary: `Ignored unsupported AI tool "${String((call as { name?: unknown }).name)}".`, undo: NO_OP };
    }
}

function labelOf(call: AgentToolCall): string {
    const a = call.args as Record<string, unknown>;
    switch (call.name) {
        case 'add_node':
            return `Agent: add ${String(a.type ?? a.kind ?? 'node')}`;
        case 'remove_node':
            return `Agent: delete ${String(a.nodeId)}`;
        case 'update_node_data':
            return `Agent: set ${String(a.nodeId)}`;
        case 'add_connection':
            return 'Agent: connect';
        case 'remove_connection':
            return 'Agent: disconnect';
        default:
            return `Agent: ${call.name}`;
    }
}

/** An edit's deadline: whether it has passed, and what to call once its lines go to the engine. */
interface Until {
    over: () => boolean;
    sent: () => void;
}

/** The calls of an edit, or how to make them when its turn comes (against the patch then, and the names claimed then). */
type Calls = readonly AgentToolCall[] | ((model: CoreModel, claimed: ReadonlySet<string>) => readonly AgentToolCall[]);

/**
 * Build the calls into lines when the edit's turn comes and ask for them as
 * one edit: all or nothing, one step of undo.
 */
async function edit(binding: CoreGraphBinding, asked: Calls, label: string, batch: boolean, until?: Until): Promise<AppliedToolResult> {
    let built: ReturnType<typeof buildBatch> | null = null;
    let calls: readonly AgentToolCall[] = typeof asked === 'function' ? [] : asked;
    let over = false;
    const result = await binding.applyEdit((model, claimed) => {
        // Its turn came after the caller's deadline: nothing is asked for.
        if (until?.over()) {
            over = true;
            return null;
        }
        if (typeof asked === 'function') calls = asked(model, claimed);
        built = buildBatch(model, claimed, calls);
        if (built.lines?.length) until?.sent();
        return built.lines;
    }, label);
    const made = built as ReturnType<typeof buildBatch> | null;
    const name = batch ? 'batch_apply' : (calls[0]?.name ?? 'edit');
    if (over) return { ok: false, summary: `${name}: its turn came after the deadline, so nothing was applied.`, undo: NO_OP, data: { late: true } };
    if (!made) return { ok: false, summary: `${name}: ${result.reasons.join('; ') || 'the edit was not asked for'}`, undo: NO_OP };
    if (!made.lines) {
        const failed = made.status[made.status.length - 1]!;
        return {
            ok: false,
            summary: batch ? `batch_apply: call ${failed.index} (${failed.name}) cannot be done, so nothing was applied: ${failed.summary}` : failed.summary,
            undo: NO_OP,
            data: batch ? { status: made.status } : undefined,
        };
    }
    if (!result.ok && result.unknown) {
        // Lost on its way: some of it may be in the patch, so it is not "nothing was applied".
        return {
            ok: false,
            summary: `${name}: ${result.reasons.join('; ') || 'the connection to the engine went away'}, so some or all of it may have been applied; read get_graph before trying again.`,
            undo: NO_OP,
            data: { status: made.status, unknown: true, ops: result.lines, undo: result.undo },
        };
    }
    if (!result.ok) {
        const why = result.reasons.join('; ') || 'the engine refused the edit';
        return {
            ok: false,
            summary: `${name}: the engine refused it, so nothing was applied: ${why}`,
            undo: NO_OP,
            data: { status: made.status, refused: result.reasons, ops: result.lines },
        };
    }
    const summary = batch ? `batch_apply applied ${calls.length} call(s) as one edit (one Ctrl+Z).` : made.status[0]!.summary;
    const data: Record<string, unknown> = { ops: result.lines, undo: result.undo };
    if (batch) {
        data.status = made.status;
        data.postState = graphOf(binding.model());
    }
    if (made.nodeIds.length) data.nodeIds = made.nodeIds;
    const out: AppliedToolResult = { ok: true, summary, undo: NO_OP, data };
    if (!batch && made.nodeIds[0]) out.nodeId = made.nodeIds[0];
    return out;
}

async function emitPlan(binding: CoreGraphBinding, plan: WorkflowPlan): Promise<AppliedToolResult> {
    const validatorErrors = validateCorePlan(binding.model(), plan);
    if (!(plan.nodes ?? []).length && !(plan.wires ?? []).length) {
        return { ok: true, summary: 'emit_plan: the plan is empty.', undo: NO_OP, data: { status: [], validatorErrors, divergence: false, ids: {} } };
    }
    // The ids are chosen when the edit's turn comes, beside the names edits on their way have claimed.
    let ids: Record<string, string> = {};
    let steps = 0;
    const applied = await edit(binding, (model, claimed) => {
        const made = planCalls(model, plan, claimed);
        ids = made.ids;
        steps = made.calls.length;
        return made.calls;
    }, `Agent: plan of ${(plan.nodes ?? []).length} node(s)`, true);
    const data = { ...(applied.data as Record<string, unknown> | undefined), validatorErrors, ids, divergence: applied.ok === validatorErrors.length > 0 };
    return {
        ok: applied.ok,
        summary: applied.ok ? `emit_plan applied ${steps} step(s) for ${(plan.nodes ?? []).length} node(s) as one edit (one Ctrl+Z).` : applied.summary.replace(/^batch_apply/, 'emit_plan'),
        undo: NO_OP,
        data,
    };
}

// ---- write_node ------------------------------------------------------------------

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
async function writeNode(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<AppliedToolResult> {
    if (useCoreRemote.getState().status !== 'off') return { ok: false, summary: WRITE_OVER_LINK, undo: NO_OP };
    const write = writeKindFromApp();
    if (!write) return { ok: false, summary: WRITE_OFF_DESKTOP, undo: NO_OP };
    const language: KindLanguage | null = args.language === undefined || args.language === 'sig' ? 'sig' : args.language === 'rust' ? 'rust' : null;
    if (!language) return { ok: false, summary: `write_node: language is "sig" or "rust", not ${JSON.stringify(args.language)}.`, undo: NO_OP };
    const file = language === 'rust' ? 'kind.rs' : 'kind.sig';
    const asked = typeof args.name === 'string' ? args.name.trim() : '';
    const name = asked.startsWith(WRITTEN_PREFIX) ? asked.slice(WRITTEN_PREFIX.length) : asked;
    const kind = `${WRITTEN_PREFIX}${name}`;
    if (!WRITTEN_NAME.test(name) || kind.length > MOST_ID) {
        return { ok: false, summary: `write_node: a name is letters, digits, _, - and . (starting with a letter, a digit or _), at most ${MOST_ID - WRITTEN_PREFIX.length} long, not ${JSON.stringify(asked)}.`, undo: NO_OP };
    }
    if (typeof args.ports !== 'string' || typeof args.source !== 'string' || !args.source.trim()) {
        return { ok: false, summary: `write_node needs \`ports\` (its kind.oj: one port a line) and \`source\` (its ${file}).`, undo: NO_OP };
    }
    // The manifest names the kind itself: a `kind` line the agent wrote is replaced by this one.
    const body = args.ports.split('\n').filter((line) => !/^\s*kind\s/.test(line)).join('\n').trim();
    const ports = `kind ${kind}\n${body}\n`;
    const source = args.source.endsWith('\n') ? args.source : `${args.source}\n`;

    // Rust first needs the compiler: asked for once, and waited for within its own deadline.
    let built = true;
    if (language === 'rust') {
        const rust = await ensureRust(undefined, RUST_INSTALL_WAIT_MS);
        if (!rust.ok) return { ok: false, summary: `write_node: ${rust.summary}`, undo: NO_OP, data: { kind, rust: false } };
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
            return { ok: false, summary: `write_node: another write of ${kind} is still under way; read get_diagnostics before writing it again.`, undo: NO_OP, data: { kind } };
        }
        return await writeNodeNow(binding, write, { kind, ports, source, language, built }, end, (still) => {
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
}

async function writeNodeNow(
    binding: CoreGraphBinding,
    write: NonNullable<ReturnType<typeof writeKindFromApp>>,
    { kind, ports, source, language, built }: Writing,
    end: number,
    hold: (placing: Promise<unknown>) => void,
): Promise<AppliedToolResult> {
    const session = binding.session;
    const seconds = (language === 'rust' ? RUST_WRITE_VERDICT_MS : WRITE_VERDICT_MS) / 1000;
    const answer = built ? WRITTEN : WRITTEN_UNBUILT;
    // Unfenced, the engine has not built it before Allow: no "builds" said of it.
    const written = built ? 'was written and builds' : 'was written';
    const late = { ok: false, summary: `write_node: ${kind} was written, but the engine has not taken it within ${seconds} s; read get_diagnostics before writing it again.`, undo: NO_OP, data: { kind } } satisfies AppliedToolResult;
    // A problem the engine says of this kind that is not its build (its folder, its manifest).
    let other: string | null = null;
    // Its build failures are said here, not in a toast.
    const release = claimBuild(kind);
    const off = session.on('problem', (rest) => {
        if (!problemOf(rest) && new RegExp(`(^|[^A-Za-z0-9_.-])${kind.replace(/[.]/g, '\\.')}([^A-Za-z0-9_-]|$)`).test(rest)) other = rest;
    });
    try {
        // Linked while it waited (for the install, or another write of this kind): not written now.
        if (useCoreRemote.getState().status !== 'off') return { ok: false, summary: WRITE_OVER_LINK, undo: NO_OP, data: { kind } };
        const turn = beginWrite(kind);
        try {
            if ((await before(write(kind, ports, source, language), end)) === TIMED_OUT) {
                return { ok: false, summary: `write_node: the app has not said within ${seconds} s that ${kind} was written; read get_diagnostics before writing it again.`, undo: NO_OP, data: { kind } };
            }
        } catch (error) {
            return { ok: false, summary: `write_node: ${error instanceof Error ? error.message : String(error)}`, undo: NO_OP };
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
        if (other) return { ok: false, summary: `write_node: the engine said: ${other as string}`, undo: NO_OP, data: { kind } };
        if (!verdict || Date.now() >= end) return late;
        if (typeof verdict.problem === 'string') {
            if (language === 'rust' && NO_COMPILER.test(verdict.problem)) return { ok: false, summary: writtenForLater(kind), undo: NO_OP, data: { kind, built: false } };
            const error = buildError(verdict.problem);
            return { ok: false, summary: `write_node: ${kind} does not build: ${error.text}`, undo: NO_OP, data: { kind, error } };
        }
        // One node of it, where add_node puts one, unless the patch has one already.
        const model = binding.model();
        const there = [...model.patch.nodes].find(([, node]) => node.kind === kind)?.[0];
        if (there) return { ok: true, summary: answer, undo: NO_OP, nodeId: there, data: { kind, nodeId: there, placed: false } };
        const call = { name: 'add_node', args: { type: kind } } as AgentToolCall;
        // Placed within the deadline too: not asked for once it passed, and not waited on past it.
        let gaveUp = false;
        let sent = false;
        const placing = edit(binding, [call], labelOf(call), false, {
            over: () => gaveUp || Date.now() >= end,
            sent: () => {
                sent = true;
            },
        });
        hold(placing);
        const placed = await before(placing, end);
        if (placed === TIMED_OUT) {
            gaveUp = true;
            if (!sent) return { ok: false, summary: `write_node: ${kind} ${written}, but its node was not placed within ${seconds} s, and will not be; read get_graph before placing one.`, undo: NO_OP, data: { kind, placed: false } };
            return { ok: false, summary: `write_node: ${kind} ${written}, but the engine has not said within ${seconds} s whether it took its node, so it may or may not be in the patch; read get_graph before placing one.`, undo: NO_OP, data: { kind, unknown: true } };
        }
        if (!placed.ok) return { ...placed, summary: `write_node: ${kind} ${written}, but its node could not be placed: ${placed.summary}`, data: { kind, ...(placed.data as object | undefined) } };
        return { ...placed, summary: answer, data: { kind, placed: true, ...(placed.data as object | undefined) } };
    } finally {
        off();
        release();
    }
}

// ---- diagnostics ---------------------------------------------------------------

const PROBLEM_LOGS = 20;

/** Whether a text names a node: its id as a whole word (`lp`, `lp.cutoff`, `'lp'`), not inside another (`help`, `lpf`). */
function namesNode(text: string, id: string): boolean {
    const escaped = id.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
    return new RegExp(`(^|[^A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])`).test(text);
}

/** The engine's recent lines a person should know of: refusals, failures, problems, prints. */
function coreLogs(mentioning?: string) {
    const about = (e: { message: string; fields?: Record<string, unknown> }, id: string) => {
        // A line that says which node it is about is about that node only: `stopped: timed out` on `synth` is not about `out`.
        const node = e.fields?.node;
        if (typeof node === 'string' && node) return node === id || node.startsWith(`${id}.`) || node.startsWith(`${id}/`);
        return namesNode(e.message, id) || Object.values(e.fields ?? {}).some((v) => typeof v === 'string' && namesNode(v, id));
    };
    const entries = useLogStore.getState().entries.filter((e) => e.scope === 'core' && (!mentioning || about(e, mentioning)));
    return entries.slice(-PROBLEM_LOGS).reverse().map((e) => ({ ts: e.ts, level: e.level, message: e.message }));
}

async function diagnostics(binding: CoreGraphBinding): Promise<AppliedToolResult> {
    const session = binding.session;
    const env = gatherDiagnostics();
    const [audio, notes, plugins, check, missing] = await Promise.all([
        session.request('audio'),
        session.request('notes'),
        session.plugins(),
        session.check(),
        session.missingBlobs(),
    ]);
    const audioLine = audio.lines.find((l) => l.head === 'audio')?.rest ?? null;
    const inputLine = audio.lines.find((l) => l.head === 'input')?.rest ?? null;
    const notesLine = notes.lines.find((l) => l.head === 'notes')?.rest ?? null;
    const midi = notes.lines.filter((l) => l.head === 'midi').map((l) => l.rest);
    const model = binding.model();
    const data = {
        engine: 'core',
        status: useCoreRuntime.getState().status,
        version: env.version,
        channel: env.channel,
        platform: env.platform,
        // The device the patch plays on, as the engine says it (`audio off ...` when it plays on none).
        audio: audioLine,
        input: inputLine,
        notes: notesLine,
        midiInputs: midi,
        plugins: plugins?.plugins ?? null,
        latencyFrames: plugins?.latency ?? null,
        // `ok` when the patch file and the kinds on disk are what runs.
        filesInUse: check.ok,
        filesProblems: check.reasons,
        missingBlobs: missing?.map((m) => `${m.hash}${m.name ? `:${m.name}` : ''}`) ?? null,
        nodes: model.patch.nodes.size,
        unknownKinds: [...new Set([...model.patch.nodes.values()].map((n) => n.kind).filter((k) => !model.kinds.has(k)))],
        recentEngineLines: coreLogs(),
    };
    const sound = audioLine === null ? 'the engine did not say how it plays' : audioLine.startsWith('off') ? 'it plays on no sound card' : `it plays: ${audioLine.split(' played=')[0]}`;
    return { ok: true, summary: `OpenJammer ${env.version} on the core (${data.status}); ${sound}${check.ok ? '' : '; the files on disk are not what runs'}.`, undo: NO_OP, data };
}

async function nodeDiagnostics(binding: CoreGraphBinding, nodeId: string): Promise<AppliedToolResult> {
    const model = binding.model();
    const info = nodeInfo(model, nodeId);
    const recentLogs = coreLogs(nodeId);
    if (!info) return { ok: true, summary: `No node ${nodeId} is in the patch.`, undo: NO_OP, data: { nodeId, found: false, recentLogs } };
    const wiredIn: Record<string, string> = {};
    const wiredOut: string[] = [];
    for (const [to, from] of model.patch.wires) {
        if (splitRef(to)[0] === nodeId) wiredIn[splitRef(to)[1]] = from;
        if (splitRef(from)[0] === nodeId) wiredOut.push(`${splitRef(from)[1]} -> ${to}`);
    }
    const plugins = model.kinds.get(info.kind)?.plugin ? await binding.session.plugins() : null;
    const plugin = plugins?.plugins.find((p) => p.node === nodeId) ?? null;
    const failed = recentLogs.some((l) => /fail|stopped|silenced|crash/i.test(l.message));
    const reachesOut = reaches(model.patch.wires, nodeId, (id) => model.patch.nodes.get(id)?.kind === SINK_KIND);
    const data = { nodeId, found: true, ...info, wiredIn, wiredOut, reachesSoundOut: reachesOut, plugin, failed, recentLogs };
    const notes = [failed ? 'the engine reported it failing' : '', reachesOut || info.kind === SINK_KIND ? '' : `nothing it gives reaches an ${SINK_KIND}`].filter(Boolean);
    return { ok: true, summary: `Diagnosed ${nodeId} (${info.kind})${notes.length ? `: ${notes.join('; ')}` : ''}.`, undo: NO_OP, data };
}

function reaches(wires: ReadonlyMap<string, string>, from: string, found: (id: string) => boolean): boolean {
    const seen = new Set<string>();
    const stack = [from];
    while (stack.length) {
        const at = stack.pop()!;
        if (seen.has(at)) continue;
        seen.add(at);
        for (const [to, source] of wires) {
            if (splitRef(source)[0] !== at) continue;
            const next = splitRef(to)[0];
            if (found(next)) return true;
            stack.push(next);
        }
    }
    return false;
}

/** The meters an `audio.out` has, loudest first. */
const OUT_METERS = ['peak_left', 'peak_right'];
/** Value outputs that say how loud something is, in the order they are looked for. */
const LEVEL_OUTPUTS = ['peak', 'level', 'rms', 'value'];

/** Read a value output once: what a watch already holds, else a `watch` and an `unwatch`. */
async function readValue(binding: CoreGraphBinding, ref: string): Promise<string | null> {
    const session = binding.session;
    // A face watches it already: read what it holds, and leave its watch alone.
    if (session.watched.has(ref)) return session.values.get(ref) ?? null;
    const answer = await session.request(`watch ${ref}`);
    // A face may have started watching it meanwhile: its watch is the same, so it stays.
    if (!session.watched.has(ref)) void session.request(`unwatch ${ref}`);
    if (!answer.ok) throw new Error(answer.reasons.join('; ') || `${ref} cannot be watched`);
    const line = answer.lines.find((l) => l.head === 'value' && l.rest.startsWith(`${ref} `));
    return line ? line.rest.slice(ref.length + 1) : null;
}

/**
 * `get_signal` on the core: a value output read with `watch`. An `audio.out`
 * gives its peak meters; another node a level output of its own, or the
 * meters of the `audio.out` its sound reaches (`via`). `port` (new) names the
 * output to read.
 */
async function signal(binding: CoreGraphBinding, args: Record<string, unknown>): Promise<AppliedToolResult> {
    const nodeId = typeof args.nodeId === 'string' ? args.nodeId : '';
    const model = binding.model();
    const node = model.patch.nodes.get(nodeId);
    const kind = node ? model.kinds.get(node.kind) : undefined;
    if (!node || !kind) return { ok: true, summary: `No node ${nodeId} is in the patch.`, undo: NO_OP, data: { nodeId, peak: null, hasSignal: false } };
    const asked = typeof args.port === 'string' ? args.port : undefined;
    let refs: string[];
    let via: string | undefined;
    if (asked) {
        const port = kind.out.find((p) => p.name === asked);
        if (!port || port.flow !== 'value' || port.type !== 'number') {
            return { ok: false, summary: `get_signal: ${nodeId} has no number output '${asked}' to read (value outputs: ${kind.out.filter((p) => p.flow === 'value').map((p) => p.name).join(', ') || 'none'})`, undo: NO_OP };
        }
        refs = [`${nodeId}.${asked}`];
    } else if (node.kind === SINK_KIND) {
        refs = OUT_METERS.map((m) => `${nodeId}.${m}`);
    } else {
        const own = LEVEL_OUTPUTS.find((name) => kind.out.some((p) => p.name === name && p.flow === 'value' && p.type === 'number'));
        const out = own ? undefined : [...model.patch.nodes].find(([id, n]) => n.kind === SINK_KIND && reaches(model.patch.wires, nodeId, (at) => at === id))?.[0];
        if (own) refs = [`${nodeId}.${own}`];
        else if (out) {
            via = out;
            refs = OUT_METERS.map((m) => `${out}.${m}`);
        } else {
            return { ok: true, summary: `${nodeId} has no level output and reaches no ${SINK_KIND}, so there is nothing to measure: wire its sound to one.`, undo: NO_OP, data: { nodeId, peak: null, hasSignal: false } };
        }
    }
    const read = await Promise.all(refs.map((ref) => readValue(binding, ref)));
    // No reading is no number, not a zero.
    const numbers = read.filter((v): v is string => v !== null && v.trim() !== '').map(Number).filter((n) => Number.isFinite(n));
    const peak = numbers.length ? Math.max(0, ...numbers.map(Math.abs)) : null;
    const hasSignal = peak !== null && peak > SIGNAL_SILENCE_FLOOR;
    const at = via ? ` (at ${via}, the ${SINK_KIND} it reaches)` : '';
    const summary = peak === null
        ? `No reading from ${refs.join(', ')}.`
        : hasSignal
          ? `${nodeId} reads ${peak.toFixed(3)}${at}: it is making sound.`
          : `${nodeId} reads ~0${at} right now: silent, or between notes; probe again.`;
    return { ok: true, summary, undo: NO_OP, data: { nodeId, peak, hasSignal, read: Object.fromEntries(refs.map((ref, i) => [ref, read[i]])), ...(via ? { via } : {}) } };
}

/** The settings an agent may read and change on the core. */
export interface CoreSettingsPatch extends SettingsPatch {
    /** The output to play on, by a name from `outputs` (`default`, `null`). */
    outputDevice?: string;
    /** `off` only: opening a sound input is the person's own choice. */
    inputDevice?: string;
    /** How far the engine runs ahead of the card, in ms (3 to 2000). */
    latencyMs?: number;
}

async function settingsData(binding: CoreGraphBinding) {
    const session = binding.session;
    const [audio, input] = await Promise.all([session.audio(), session.input()]);
    await listDevices(session);
    const devices = useCoreAudioSettings.getState();
    return {
        engine: 'core',
        outputDevice: audio?.device ?? null,
        sampleRate: audio?.rate ?? null,
        latencyMs: audio?.askedMs ?? audio?.latencyMs ?? null,
        muted: audio?.muted ?? null,
        inputDevice: input?.device ?? null,
        outputs: devices.outputs.map((d) => d.name),
        inputs: devices.inputs.map((d) => d.name),
        themeId: getSavedThemeId(),
        defaultVelocity: useAudioStore.getState().defaultVelocity,
    };
}

async function settings(binding: CoreGraphBinding): Promise<AppliedToolResult> {
    const data = await settingsData(binding);
    const plays = data.outputDevice ? `plays on "${data.outputDevice}" at ${data.sampleRate} Hz, ${data.latencyMs} ms ahead` : 'plays on no sound card';
    return { ok: true, summary: `Settings: the engine ${plays}; theme "${data.themeId}".`, undo: NO_OP, data };
}

/**
 * `update_settings` on the core: the device, rate and latency the engine
 * plays at (moved while it runs, as the Settings panel moves it), the theme
 * and the default velocity. The old names still work: `outputDeviceId` is a
 * device name here, `latencyHint` and `lowLatencyMode` pick a latency.
 * Opening a sound input is refused: the microphone is the person's to open.
 */
async function updateSettings(binding: CoreGraphBinding, patch: CoreSettingsPatch): Promise<AppliedToolResult> {
    const session = binding.session;
    const applied: string[] = [];
    const refused: string[] = [];
    const audio = await session.audio();
    // The old key's null is the system's default device.
    const device = patch.outputDevice ?? ('outputDeviceId' in patch ? (patch.outputDeviceId ?? 'default') : undefined);
    const input = patch.inputDevice ?? patch.inputDeviceId ?? undefined;
    let latency = patch.latencyMs;
    if (latency === undefined && patch.lowLatencyMode !== undefined) latency = patch.lowLatencyMode ? LOW_LATENCY_MS : ENGINE_LATENCY_MS;
    if (latency === undefined && typeof patch.latencyHint === 'string' && patch.latencyHint in BUFFER_MS) latency = BUFFER_MS[patch.latencyHint as keyof typeof BUFFER_MS];
    if (latency === undefined && typeof patch.latencyHint === 'number') latency = Math.round(patch.latencyHint * 1000);
    const move = async (what: 'device' | 'input' | 'rate' | 'latency', value: string | number, key: string) => {
        if (await changeAudio(session, what, value)) applied.push(key);
        else refused.push(`${key}: ${useCoreAudioSettings.getState().refused ?? 'the engine refused it'}`);
    };
    if (device !== undefined && device !== null && device !== audio?.device) await move('device', device, 'outputDevice');
    if (input !== undefined && input !== null) {
        if (input === 'off') await move('input', 'off', 'inputDevice');
        else refused.push('inputDevice: opening a sound input is the person\'s own choice (Settings, Audio); the agent may only turn it off');
    }
    if (patch.sampleRate !== undefined && patch.sampleRate !== audio?.rate) await move('rate', patch.sampleRate, 'sampleRate');
    if (latency !== undefined && latency !== (audio?.askedMs ?? audio?.latencyMs)) await move('latency', latency, 'latencyMs');
    if (patch.themeId !== undefined && patch.themeId !== getSavedThemeId()) {
        const theme = getThemeById(patch.themeId);
        if (theme) {
            applyTheme(theme);
            saveThemeId(theme.id);
            applied.push('themeId');
        } else refused.push(`themeId: there is no theme '${patch.themeId}'`);
    }
    if (typeof patch.defaultVelocity === 'number' && patch.defaultVelocity !== useAudioStore.getState().defaultVelocity) {
        useAudioStore.getState().setDefaultVelocity(patch.defaultVelocity);
        applied.push('defaultVelocity');
    }
    const data = { applied, refused, settings: await settingsData(binding) };
    // Settings are not edits of the patch: Ctrl+Z does not take them back, so the answer says so.
    const summary = applied.length || refused.length
        ? [applied.length ? `Changed ${applied.join(', ')} (not in the undo history: change it back with update_settings).` : '', refused.length ? `Not changed: ${refused.join('; ')}.` : ''].filter(Boolean).join(' ')
        : 'update_settings: nothing to change.';
    return { ok: refused.length === 0, summary, undo: NO_OP, data: { ...data, undoable: false } };
}

// ---- the timeline --------------------------------------------------------------

const EMPTY_SONG: Arrangement = { name: 'Untitled song', tempoBpm: 120, ppq: 960, timeSignature: [4, 4], graph: { nodes: [], connections: [] }, tracks: [] };

/**
 * The timeline tools through the arrangement store, which follows the
 * engine's song. On the core a page with no song yet starts an empty one for
 * an edit, as the timeline's own "add a track" does; what the song cannot
 * hold on the core is said with every read.
 */
function timeline(call: AgentToolCall, binding: CoreGraphBinding): AppliedToolResult {
    if (call.name === 'edit_timeline') {
        const refused = notOnTheCore(call.args as EditTimelineArgs);
        if (refused) return { ok: false, summary: `edit_timeline: nothing was applied: ${refused}`, undo: NO_OP, data: { notOnTheCore: CORE_SONG_LACKS } };
    }
    const starting = call.name === 'edit_timeline' && !useArrangementStore.getState().arrangement;
    // Inside a step someone else holds open, the song joins that step instead.
    const ownStep = starting && !useHistoryStore.getState().open;
    if (starting) {
        // At the transport's tempo: a song at another would move the transport.
        const transport = firstTransport(binding.session.patch);
        const bpm = Number(transport ? binding.session.patch.nodes.get(transport)?.sets.get('bpm') : undefined);
        // The person's history stays: the new song and the edit are one step of it, which Ctrl+Z takes back whole.
        if (ownStep) useHistoryStore.getState().begin('Agent: edit timeline', 'arrangement');
        useArrangementStore.getState().setArrangement({ ...EMPTY_SONG, tempoBpm: Number.isFinite(bpm) && bpm > 0 ? bpm : EMPTY_SONG.tempoBpm }, { preserveHistory: true });
    }
    let result: AppliedToolResult | null = null;
    try {
        result = applyToolCall(call, null as never, registrarUnused, undefined, undefined, createArrangementPort());
    } finally {
        // An edit that did not apply takes the new song away again.
        if (ownStep) {
            if (result?.ok) useHistoryStore.getState().commit();
            else useHistoryStore.getState().abort();
        }
    }
    if (call.name === 'describe_arrangement' && result.data && typeof result.data === 'object') {
        result.data = { ...(result.data as object), core: { notOnTheCore: CORE_SONG_LACKS, automation: CORE_LANE_HINT } };
    }
    return result;
}

/** How an agent names what a lane moves on the core, said with every read of the song. */
const CORE_LANE_HINT = 'A lane moves its track\'s gain (ref "<track ref>:output:gain", value in dB) or pan (ref "<track ref>:output:pan", -1..1), or one unwired number input of a node: ref "<node>.<port>" with param 0. Play sets the value on the first frame of each block, over the value set by hand; Off gives the input back. A wired input is not moved: the wire wins.';

/** Timeline verbs the song on the core does not hold: they would answer ok and change nothing that plays. Every edit op is held. */
const VERBS_NOT_ON_CORE: Record<string, string> = {
    setClipEnvelope: CORE_SONG_LACKS.envelope,
};

/** Why an edit_timeline cannot be done on the core, for its first verb or op the song does not hold (inside a compound too), else null. */
function notOnTheCore(args: EditTimelineArgs | undefined): string | null {
    const verb = (verbs: readonly Verb[] | undefined): string | null => {
        for (const v of verbs ?? []) {
            if (v?.kind === 'compound') {
                const inner = verb(v.verbs);
                if (inner) return inner;
            } else if (v && Object.hasOwn(VERBS_NOT_ON_CORE, v.kind)) return `${v.kind}: ${VERBS_NOT_ON_CORE[v.kind]}`;
        }
        return null;
    };
    return verb(args?.verbs);
}

// ---- one run for the two ways a call arrives -----------------------------------

/**
 * In the desktop app a tool call reaches the page twice: streamed (the
 * transcript) and through the host bridge (whose answer the agent reads). On
 * the core both are answered by ONE run: whichever comes first starts it and
 * the other takes its result, so an edit is never applied twice and the agent
 * hears what the engine said. Both ways carry the call's id when Pi gave one,
 * and then only the run of that id answers; without an id on both sides, runs
 * pair by the call's content, in order, call for call.
 */
interface Run {
    key: string;
    id?: string;
    result: Promise<AppliedToolResult>;
    taken: Set<'stream' | 'bridge'>;
    at: number;
}

const runs: Run[] = [];
/** A run nobody took within this long is let go of (the other way never came). */
const RUN_KEPT_MS = 120_000;

function keyOf(call: AgentToolCall): string {
    return `${call.name}\u0000${stable(call.args ?? {})}`;
}

function stable(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable((value as Record<string, unknown>)[k])}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

/**
 * Answer a tool call that came `side`'s way: with the run the other way
 * started, or a new one. `id` is the call's id (Pi's `toolCallId`) when known.
 */
export function runCoreTool(call: AgentToolCall, side: 'stream' | 'bridge', binding: CoreGraphBinding, now = Date.now(), id?: string): Promise<AppliedToolResult> {
    while (runs.length && now - runs[0]!.at > RUN_KEPT_MS) runs.shift();
    const key = keyOf(call);
    // Two ids that differ are two calls, however alike: a call Pi aborted after
    // it was streamed leaves a run no bridge request takes, and it answers no other.
    const waiting = runs.find((run) => run.key === key && !run.taken.has(side) && (!id || !run.id || run.id === id));
    if (waiting) {
        waiting.taken.add(side);
        if (waiting.taken.size === 2) runs.splice(runs.indexOf(waiting), 1);
        return waiting.result;
    }
    const run: Run = { key, ...(id ? { id } : {}), result: applyCoreToolCall(call, binding), taken: new Set([side]), at: now };
    runs.push(run);
    return run.result;
}

/** For tests: forget the runs, and the write_node calls under way. */
export function _resetCoreToolRuns(): void {
    runs.length = 0;
    WRITING.clear();
}
