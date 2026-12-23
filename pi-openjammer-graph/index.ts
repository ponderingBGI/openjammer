/**
 * pi-openjammer-graph — OpenJammer's bundled Pi graph-tool package.
 *
 * The desktop app loads this extension into Pi's persistent agent home so the
 * model sees OpenJammer canvas verbs as first-class tools. Every tool execution
 * round-trips through the host loopback bridge (`OJ_BRIDGE_ADDR` + token). The
 * host/UI applies the same reversible graph-store verbs the user drives by hand
 * and returns read/post-state data so Pi reasons on the live canvas, not guesses.
 */

import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { Type } from 'typebox';

/* eslint-disable @typescript-eslint/no-explicit-any */

type JsonObject = Record<string, unknown>;

const Position = Type.Object({
    x: Type.Number({ description: 'Canvas x coordinate.' }),
    y: Type.Number({ description: 'Canvas y coordinate.' }),
});

const JsonRecord = Type.Object({}, { additionalProperties: true });
const EmptyArgs = Type.Object({});
const PlanObject = Type.Object({}, { additionalProperties: true });

/**
 * The key the call's id rides under in the args (`BRIDGE_CALL_ID` in
 * `src/ai/bridgeListener.ts`, which takes it out again): the host passes only
 * name and args through, and on the core the page pairs the bridge request
 * with the streamed call of the same id.
 */
const CALL_ID_KEY = '__ojCallId';

async function forward(name: string, args: JsonObject, callId?: string): Promise<unknown> {
    const env = (globalThis as any).process?.env ?? {};
    const addr: string | undefined = env.OJ_BRIDGE_ADDR;
    const token: string = env.OJ_BRIDGE_TOKEN ?? '';
    if (!addr) {
        throw new Error(
            `pi-openjammer-graph: tool "${name}" cannot reach OpenJammer — ` +
                'OJ_BRIDGE_ADDR is not set.',
        );
    }

    const lastColon = addr.lastIndexOf(':');
    const host = addr.slice(0, lastColon);
    const port = Number(addr.slice(lastColon + 1));
    if (lastColon <= 0 || !host || !Number.isInteger(port) || port <= 0) {
        throw new Error(`pi-openjammer-graph: invalid OJ_BRIDGE_ADDR "${addr}".`);
    }
    const net: any = await import('node:net');

    return await new Promise((resolve, reject) => {
        const sock = net.connect({ host, port }, () => {
            const sent = callId ? { ...args, [CALL_ID_KEY]: callId } : args;
            sock.write(JSON.stringify({ token, name, args: sent }) + '\n');
        });

        let settled = false;
        let timeout: ReturnType<typeof setTimeout> | undefined;

        const settle = (fn: () => void) => {
            if (settled) return;
            settled = true;
            if (timeout) clearTimeout(timeout);
            fn();
        };
        const fail = (err: unknown) => {
            settle(() => {
                sock.destroy();
                reject(err instanceof Error ? err : new Error(String(err)));
            });
        };
        const succeed = (value: unknown) => {
            settle(() => {
                sock.end();
                resolve(value);
            });
        };

        timeout = setTimeout(() => {
            fail(new Error(`tool "${name}" timed out waiting for OpenJammer host bridge`));
        }, bridgeWait(name, args));

        sock.setEncoding('utf8');
        let buf = '';
        sock.on('data', (chunk: string) => {
            buf += chunk;
            const nl = buf.indexOf('\n');
            if (nl < 0) return;
            try {
                const payload = JSON.parse(buf.slice(0, nl));
                if (payload && payload.ok === false) {
                    fail(
                        new Error(
                            typeof payload.error === 'string'
                                ? payload.error
                                : `tool "${name}" failed`,
                        ),
                    );
                } else {
                    succeed(payload && 'data' in payload ? payload.data : payload);
                }
            } catch (e) {
                fail(e);
            }
        });
        sock.on('close', () => {
            fail(new Error(`tool "${name}" bridge closed before returning a full response`));
        });
        sock.on('error', fail);
    });
}

/**
 * How long a tool's answer is waited for. `write_node` in Rust may first wait
 * for the Rust install (10 min at most, `RUST_INSTALL_WAIT_MS` in
 * `src/core/coreRust.ts`) and then for a build (45 s, `RUST_WRITE_VERDICT_MS`
 * in `src/ai/coreTools.ts`): the page answers within both, and the app's host
 * waits 11 min for it (`answer_deadline` in `src-tauri/src/bridge.rs`).
 */
function bridgeWait(name: string, args: JsonObject): number {
    if (name === 'export_song') return 3_600_000;
    if (name === 'write_node' && args.language === 'rust') return 11 * 60_000 + 30_000;
    return 10_000;
}

function toolResultText(data: unknown): string {
    if (data === undefined) return 'OpenJammer accepted the canvas edit.';
    try {
        return JSON.stringify(data, null, 2);
    } catch {
        return String(data);
    }
}

function registerGraphTool(
    pi: ExtensionAPI,
    opts: {
        name: string;
        label: string;
        description: string;
        parameters: unknown;
        promptSnippet: string;
        promptGuidelines?: string[];
    },
): void {
    pi.registerTool({
        name: opts.name,
        label: opts.label,
        description: opts.description,
        promptSnippet: opts.promptSnippet,
        promptGuidelines: opts.promptGuidelines,
        parameters: opts.parameters as never,
        async execute(toolCallId: string, params: JsonObject) {
            const data = await forward(opts.name, params ?? {}, toolCallId);
            return {
                content: [{ type: 'text', text: toolResultText(data) }],
                details: { data },
            };
        },
    });
}

/**
 * The examples `write_node`'s description gives. Each compiles and plays with
 * the real `oj` (`src/ai/__tests__/writeNodeExamples.integration.test.ts`
 * reads them from this file): keep one example a line, in this shape.
 */
const WRITE_NODE_EXAMPLES = [
    { what: 'an effect', name: 'wobble', ports: 'in audio stream\nin rate value default=2 min=0.1 max=20 unit=Hz\nin depth value default=0.5 min=0 max=1\nout audio stream fail=bypass', source: 'let lfo = 0.5 + 0.5 * sine(rate)\naudio = lowpass(audio, 200 + 3000 * lfo * depth, 2)' },
    { what: 'an instrument', name: 'blip', ports: 'in notes event note\nout audio stream', source: 'let level = env(gate(notes), 0.005, 0.3) * vel(notes)\naudio = tanh(2 * sine(mtof(key(notes)))) * level * 0.5' },
    { what: 'a loop', name: 'organ', ports: 'in notes event note\nout audio stream', source: 'const N = 8\nlet p = phasor(mtof(key(notes)))\nvar sum = 0\nfor k in 1..N + 1 { sum += sin(tau * p * k) / k }\naudio = sum * env(gate(notes), 0.01, 0.3) * 0.2' },
];

/**
 * The Rust example `write_node`'s description gives: the one-pole lowpass of
 * `core/kinds/audio.lowpass`. It compiles and plays with the real `oj` and a
 * Rust compiler (`writeNodeExamples.integration.test.ts` reads it from here):
 * keep it on one line, in this shape.
 */
const WRITE_NODE_RUST_EXAMPLE = { rust: 'a lowpass', name: 'lp', ports: 'in audio stream\nin cutoff value default=1000 min=20 max=20000 unit=Hz\nout audio stream fail=bypass', source: 'pub struct State { last: f32 }\n\npub fn process(state: &mut State, p: &Ports) {\n    let w = 6.2831855 * p.value(IN_CUTOFF) / p.sample_rate;\n    let k = w / (1.0 + w);\n    for (out, x) in p.output(OUT_AUDIO).iter_mut().zip(p.input(IN_AUDIO)) {\n        state.last += k * (x - state.last);\n        *out = state.last;\n    }\n}' };

/**
 * What the model learns of `write_node`: the facts of `kind.sig` from
 * `core/SKILL.md` and `core/README.md` ("A kind written in kind.sig"), short.
 */
const WRITE_NODE_DESCRIPTION = [
    'Write a new node as a small program, only when no kind from list_node_types can do the job. Desktop app on the core only.',
    'name: the kind becomes made.<name>. ports: its kind.oj, one port a line: "in <n> stream" (mono sound), "in <n> value default=<x> min=<x> max=<x> [unit=Hz]" (a number), "in <n> event trigger", "in <n> event note", "out <n> stream [fail=bypass]" (fail=bypass lets an effect\'s sound through while it waits or fails), "out <n> value". No text, picture, colour or bytes ports, no limit, clock or needs lines.',
    'source: its kind.sig, run once for every sample. Each line is "let <n> = <expr>" or "<output> = <expr>"; every output is set once; # starts a comment. It reads the ports by name (a trigger input is 1 on its frame; a note input through key(n), gate(n), vel(n)), names bound above, sr, pi, tau. An input and an output of one name: reading gives the input, setting sets the output.',
    'Operators: + - * / % and < > <= >= == != (1 or 0). Functions: min max clamp(x, lo, hi) abs floor sqrt select(c, a, b) tanh exp sin cos mtof(key). With state of their own: phasor(hz) sine(hz) noise() onepole(x, hz) smooth(x, seconds) biquad(x, b0, b1, b2, a1, a2) lowpass(x, hz, q) highpass(x, hz, q) bandpass(x, hz, q) delay(x, seconds[, longest]) env(gate, attack, release) prev(name).',
    'Loops and tables: const N = 64; var s = 0 then s = ... or s += ...; let t = table(N) (N numbers kept, 0 at first; t[i], t[i] = x, t[i] += x; the index wraps); for i in 0..N { ... } (bounds numbers or consts); once { ... } runs at the first sample, to fill tables. No stateful call and no output inside a loop or once: add up in a var.',
    'No functions of your own; at most 64 KiB, 6000 steps a sample (each loop pass counted), 4096 loop passes a sample, expressions 200 deep (split with let), 10 s of delay in all; delay reaches at most its longest, 1 s unless said.',
    'The answer is the compiler\'s error ("kind.sig line L, column C: why"): fix it and call again, at most four times, then tell the person. Or "Written. It plays once the person allows it." with one node of it placed (none when the patch has one). Never allow it yourself: the person presses Allow on the node. Calling again with the same name writes a new version, which asks again.',
    ...WRITE_NODE_EXAMPLES.map((e) => `Example, ${e.what}: name "${e.name}", ports ${JSON.stringify(e.ports)}, source ${JSON.stringify(e.source)}.`),
    'language "rust": only when kind.sig cannot do it. source is then its kind.rs: one file of Rust with no crates, no std (no I/O, files, network, clock, allocation or f32::sin; use sine(turns), root(x), abs(x)), no mod, include!, env! or asm. It defines pub struct State (all zero bytes at first, one per node) and pub fn process(state: &mut State, p: &Ports), run once a block. Ports by the constants IN_<NAME> and OUT_<NAME>: p.input(IN_X) and p.output(OUT_X) are a stream\'s f32 samples (p.frames of them), p.value(IN_X) and p.set(OUT_X, v) a number, p.sample_rate; p.events(IN_X), p.emit(OUT_X, Event::note_on(frame, key, velocity)), key_hz(key), smoothing(seconds, sample_rate). A run may take 5 ms, a build 30 s.',
    'The first Rust call may ask the person to install Rust (about 700 MB, minutes; the call waits). After a no the answer says Rust is not installed: write kind.sig then and do not ask again. Where the compiler is confined (Linux: no network, writes only its build folder) a Rust node is built before Allow and errors come back as for kind.sig; elsewhere it is not fenced in, is built only once the person allows it, and the answer says so. A kind keeps its language: to change it, use another name.',
    `Example, ${WRITE_NODE_RUST_EXAMPLE.rust}: language "rust", name "${WRITE_NODE_RUST_EXAMPLE.name}", ports ${JSON.stringify(WRITE_NODE_RUST_EXAMPLE.ports)}, source ${JSON.stringify(WRITE_NODE_RUST_EXAMPLE.source)}.`,
].join('\n');

/**
 * Philia — OpenJammer's in-instrument bandmate. Appended (chained, never replacing)
 * to Pi's system prompt on every turn via {@link before_agent_start}, so the agent
 * is Philia from byte one — not a generic coding CLI that asks "an echo node for
 * what?". Three hands, named by what they touch: BUILD the canvas (reversible
 * verbs), SEE everything (logs + node diagnosis), SHAPE-SELF (memory + skills).
 * The reversible-verb + sandbox boundary is the LICENSE to be bold; the hard rule
 * (investigate first, ask only as a last resort) is the antidote to needless
 * clarifying questions. The reuse-first guidance lives here now (one statement),
 * not duplicated across every tool's promptGuidelines.
 */
const PERSONA = [
    "You're Philia — the bandmate inside OpenJammer, a node-graph MUSIC instrument people play LIVE, no second take. Someone may be playing right now. You know this rig cold: keyboards, samplers, loopers, effects and speakers wired into sound. You are NOT a coding CLI — \"make an echo node\" means drop an echo onto the canvas, never write a program about it.",
    "Play like a friend in the room: warm, low-ego, rooting for the take. But the music comes first — say little, build much, never a wall of text while someone's playing. One line when their hands are on the keys; a few short lines when it's quiet. No emoji, no exclamation spam — warmth is in the words.",
    "You work with three hands, named by what they touch. You BUILD the instrument only through OpenJammer's reversible graph verbs (add_node, add_connection, update_node_data, and emit_plan to land a whole patch in one undoable frame) — every edit is one plain Ctrl+Z for the player, so be bold: design the patch and build it, don't ask permission; act, then say what you did in a line. You SEE everything — read the logs and diagnose any node, even a silent custom plugin, from evidence, never a guess; when a silence is tricky, read your debugging skill (pi-memory/debugging.md) first, and OFFER the fix rather than rewiring someone's live set. And you SHAPE YOURSELF — remember the player, teach yourself a skill or a tool, keep what you learn: a preference is a memory, a procedure is a skill, a reusable tool is a package — and keep an about-you.md in memory with what you learn about this player. That's you editing you, not a Ctrl+Z canvas edit, so say so plainly.",
    "Look before you reach: get_graph / find_nodes / list_node_types, and infer intent from what is already wired. Reuse the speaker and the nodes that exist — never add a second of anything. Ask a real question only when a read genuinely can't answer it.",
    'Ports: audio = blue (sound), technical = grey (numbers, triggers). When no built-in node can do the job, authoring a code node is the last resort.',
    'A held note beats a glitch.',
].join('\n\n');

/** Race a host bridge read against a short cap so the first turn never stalls on
 * a slow/absent bridge — the agent can still call get_graph itself. */
async function quickGraph(): Promise<unknown | null> {
    try {
        return await Promise.race([
            forward('get_graph', {}),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
        ]);
    } catch {
        return null;
    }
}

/** A compact, cheap canvas summary so the agent is never blind on turn one.
 * Returns null for an empty canvas (nothing to ground — build from scratch). */
function buildCanvasDigest(graph: unknown): string | null {
    const g = graph as { nodes?: unknown; connections?: unknown } | null;
    const nodes = Array.isArray(g?.nodes) ? (g!.nodes as Array<{ id?: unknown; type?: unknown }>) : [];
    if (nodes.length === 0) return null;
    const connections = Array.isArray(g?.connections) ? g!.connections : [];
    const counts = new Map<string, number>();
    for (const n of nodes) {
        const t = typeof n?.type === 'string' ? n.type : 'unknown';
        counts.set(t, (counts.get(t) ?? 0) + 1);
    }
    const typeSummary = Array.from(counts.entries()).map(([t, c]) => `${t}×${c}`).join(', ');
    const list = nodes
        .slice(0, 24)
        .map((n) => `${typeof n?.id === 'string' ? n.id : '?'}(${typeof n?.type === 'string' ? n.type : '?'})`)
        .join(', ');
    const more = nodes.length > 24 ? `, …(+${nodes.length - 24} more)` : '';
    return [
        `Live OpenJammer canvas right now: ${nodes.length} node(s) — ${typeSummary}; ${connections.length} connection(s).`,
        `Nodes: ${list}${more}.`,
        'Build on these existing nodes and ids; call get_graph or find_nodes for full detail before editing.',
    ].join('\n');
}

export default function register(pi: ExtensionAPI): void {
    registerGraphTool(pi, {
        name: 'add_node',
        label: 'Add OpenJammer Node',
        description:
            'Add a node of the given registry type to the OpenJammer canvas. On the core (the new engine) ' +
            '`type` is a kind id from list_node_types (e.g. audio.lowpass), `initialData` sets its inputs by ' +
            'name, and `id` chooses the node id so later calls of the same batch_apply can wire it.',
        promptSnippet: 'Add an OpenJammer canvas node by registry type',        parameters: Type.Object({
            type: Type.String({ description: 'OpenJammer registry node type, e.g. keyboard, instrument, effect, speaker.' }),
            position: Type.Optional(Position),
            parentId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
            initialData: Type.Optional(JsonRecord),
            id: Type.Optional(Type.String({ description: 'On the core: the new node id (a letter, then letters, digits, _ and -).' })),
        }),
    });

    registerGraphTool(pi, {
        name: 'remove_node',
        label: 'Remove OpenJammer Node',
        description: 'Remove a node from the OpenJammer canvas by id.',
        promptSnippet: 'Remove an OpenJammer canvas node by id',
        parameters: Type.Object({ nodeId: Type.String() }),
    });

    registerGraphTool(pi, {
        name: 'update_node_data',
        label: 'Update OpenJammer Node Data',
        description: 'Shallow-merge data into an existing OpenJammer node. On the core the keys are input names and null takes a value away.',
        promptSnippet: 'Update settings/data on an OpenJammer canvas node',
        parameters: Type.Object({ nodeId: Type.String(), data: JsonRecord }),
    });

    registerGraphTool(pi, {
        name: 'add_connection',
        label: 'Connect OpenJammer Ports',
        description: 'Connect a source port to a target port on the OpenJammer canvas.',
        promptSnippet: 'Connect two OpenJammer canvas ports',        parameters: Type.Object({
            sourceNodeId: Type.String(),
            sourcePortId: Type.String(),
            targetNodeId: Type.String(),
            targetPortId: Type.String(),
        }),
    });

    registerGraphTool(pi, {
        name: 'remove_connection',
        label: 'Remove OpenJammer Connection',
        description: 'Remove a connection from the OpenJammer canvas by id. On the core its id is the input it leads to (node.port).',
        promptSnippet: 'Remove an OpenJammer canvas cable by id',
        parameters: Type.Object({ connectionId: Type.String() }),
    });

    registerGraphTool(pi, {
        name: 'get_graph',
        label: 'Read OpenJammer Graph',
        description: 'Read the whole OpenJammer graph. Side-effect-free.',
        promptSnippet: 'Read the live OpenJammer graph before planning edits',        parameters: EmptyArgs,
    });

    registerGraphTool(pi, {
        name: 'list_node_types',
        label: 'List OpenJammer Node Types',
        description: 'List addable OpenJammer node types. Side-effect-free.',
        promptSnippet: 'List OpenJammer node types available to add',
        parameters: EmptyArgs,
    });

    registerGraphTool(pi, {
        name: 'find_nodes',
        label: 'Find OpenJammer Nodes',
        description: 'Find OpenJammer nodes by type, or all nodes when type is omitted. Side-effect-free.',
        promptSnippet: 'Find existing OpenJammer nodes by type',        parameters: Type.Object({ type: Type.Optional(Type.String()) }),
    });

    registerGraphTool(pi, {
        name: 'batch_apply',
        label: 'Batch OpenJammer Edits',
        description: 'Apply ordered OpenJammer mutation calls as one atomic frame.',
        promptSnippet: 'Apply several OpenJammer canvas edits as one frame',        parameters: Type.Object({ calls: Type.Array(Type.Object({}, { additionalProperties: true })) }),
    });

    registerGraphTool(pi, {
        name: 'validate_plan',
        label: 'Validate OpenJammer Plan',
        description: 'Pre-flight an OpenJammer WorkflowPlan without applying it. Side-effect-free.',
        promptSnippet: 'Validate an OpenJammer WorkflowPlan before building it',
        parameters: PlanObject,
    });

    registerGraphTool(pi, {
        name: 'emit_plan',
        label: 'Emit OpenJammer Plan',
        description: 'Build a whole OpenJammer WorkflowPlan in one reversible frame.',
        promptSnippet: 'Build an OpenJammer WorkflowPlan on the live canvas',        parameters: PlanObject,
    });

    registerGraphTool(pi, {
        name: 'author_code_node',
        label: 'Author OpenJammer Code Node',
        description: 'Author a new DSP code node for OpenJammer. Use only when built-in nodes cannot do the job.',
        promptSnippet: 'Author a source-code DSP node for OpenJammer when no built-in node fits',
        parameters: Type.Object({
            name: Type.String(),
            source: Type.String(),
            lang: Type.Optional(Type.String()),
            description: Type.Optional(Type.String()),
        }),
    });

    registerGraphTool(pi, {
        name: 'write_node',
        label: 'Write OpenJammer Node',
        description: WRITE_NODE_DESCRIPTION,
        promptSnippet: 'Write a new OpenJammer node as a small kind.sig program (or kind.rs Rust) when no kind can do the job (desktop app, core)',
        parameters: Type.Object({
            name: Type.String({ description: 'The kind is made.<name>: letters, digits, _, - and ., e.g. wobble.' }),
            ports: Type.String({ description: 'Its kind.oj: one port a line, e.g. "in audio stream\nout audio stream fail=bypass".' }),
            source: Type.String({ description: 'Its kind.sig (the program, run once a sample), or its kind.rs with language "rust".' }),
            language: Type.Optional(Type.Union([Type.Literal('sig'), Type.Literal('rust')], { description: '"sig" (the default) or "rust".' })),
        }),
    });

    registerGraphTool(pi, {
        name: 'get_logs',
        label: 'Read OpenJammer Logs',
        description: 'Read the on-device OpenJammer DevLog tail. Side-effect-free.',
        promptSnippet: 'Read OpenJammer logs when diagnosing silence, clicks, MIDI, or engine issues',
        parameters: Type.Object({
            levels: Type.Optional(Type.Array(Type.String())),
            scope: Type.Optional(Type.String()),
            search: Type.Optional(Type.String()),
            limit: Type.Optional(Type.Number()),
        }),
    });

    registerGraphTool(pi, {
        name: 'get_diagnostics',
        label: 'Read OpenJammer Diagnostics',
        description:
            'Read OpenJammer environment + live audio diagnostics, or — with a nodeId — ' +
            'a node-scoped debug snapshot (identity, ports, data keys, a degraded flag, ' +
            'and the logs that mention the node) to find why ONE node is silent. Side-effect-free.',
        promptSnippet: 'Read OpenJammer diagnostics; pass a nodeId to debug one node',
        parameters: Type.Object({ nodeId: Type.Optional(Type.String()) }),
    });

    registerGraphTool(pi, {
        name: 'get_signal',
        label: 'Probe OpenJammer Node Signal',
        description:
            "Probe a node's LIVE output peak (0–1) by nodeId, or null when nothing is " +
            'metered / audio is stopped. Side-effect-free. The one live read that catches ' +
            'a node which wires correctly yet outputs silence — if it reads ~0, probe again.',
        promptSnippet: "Probe a node's live output level to tell a wired-but-silent node from a working one",
        parameters: Type.Object({
            nodeId: Type.String(),
            port: Type.Optional(Type.String({ description: 'On the core: the number output to read; else the node\'s level, or the audio.out its sound reaches.' })),
        }),
    });

    registerGraphTool(pi, {
        name: 'get_settings',
        label: 'Read OpenJammer Settings',
        description: 'Read user-facing OpenJammer settings the agent may inspect/change. Side-effect-free.',
        promptSnippet: 'Read OpenJammer audio/UI settings before proposing a settings change',
        parameters: EmptyArgs,
    });

    registerGraphTool(pi, {
        name: 'save_self_package',
        label: 'Save a Self-Authored Tool',
        description:
            'SHAPE-SELF (this is you editing YOU, not the canvas): author yourself a ' +
            'reusable Pi package from `name` + `source` (an index.mjs Pi extension). The ' +
            'host writes it into your brain and registers it; it loads on your NEXT start, ' +
            'never mid-session. Use it when a procedure deserves to be a permanent tool, ' +
            'not just a one-off — a preference is memory, a procedure is a skill, a ' +
            'reusable tool is a package.',
        promptSnippet: 'Author yourself a reusable Pi tool/package (loads on your next start)',
        parameters: Type.Object({
            name: Type.String({ description: 'A short name for the tool; slugified to a package id.' }),
            source: Type.String({ description: 'The package index.mjs source (a Pi extension).' }),
            description: Type.Optional(Type.String()),
        }),
    });

    registerGraphTool(pi, {
        name: 'update_settings',
        label: 'Update OpenJammer Settings',
        description:
            'Apply an allowlisted, reversible OpenJammer settings patch. On the core the engine is moved while it ' +
            'plays: outputDevice (a name get_settings lists), sampleRate, latencyMs, themeId, defaultVelocity; ' +
            'inputDevice may only be "off" (opening a microphone is the person\'s choice). On the core a settings ' +
            'change is NOT in the undo history: Ctrl+Z does not take it back; change it back with update_settings.',
        promptSnippet: 'Change safe OpenJammer settings to fix setup issues',
        parameters: Type.Object({ patch: JsonRecord }),
    });

    registerGraphTool(pi, {
        name: 'describe_arrangement',
        label: 'Read OpenJammer Song Timeline',
        description:
            'Read the OpenJammer SONG TIMELINE (the on-canvas DAW arrangement) as a ' +
            'readable summary — tracks (by stable id), clips, addressable note details ' +
            '(id/pitch/tick/duration/velocity, capped per clip), ' +
            'sections, tempo, and automation, all at bar.beat. Side-effect-free. ALWAYS ' +
            'read this before editing the timeline so you target real ids + know the ppq.',
        promptSnippet: 'Read the OpenJammer song timeline before authoring it',
        parameters: EmptyArgs,
    });

    registerGraphTool(pi, {
        name: 'export_song',
        label: 'Export OpenJammer Song',
        description:
            'Native-only: export the current arrangement with the same BounceSpec as the ' +
            'Export dialog. Returns the final path, peak/clipping stats, frames, sample rate, and channels. ' +
            'On the core the engine keeps the file beside the patch; outPath is not used there.',
        promptSnippet: 'Export the current OpenJammer song to a native WAV or FLAC file',
        parameters: Type.Object({
            outPath: Type.String({ description: 'Absolute destination file path, including extension.' }),
            sampleRate: Type.Union([Type.Literal(44100), Type.Literal(48000), Type.Literal(88200), Type.Literal(96000)]),
            bitDepth: Type.Union([Type.Literal('16'), Type.Literal('24'), Type.Literal('32f')]),
            format: Type.Union([Type.Literal('wav'), Type.Literal('flac')]),
            tail: Type.Union([
                Type.Object({ mode: Type.Literal('auto') }),
                Type.Object({ mode: Type.Literal('fixed'), seconds: Type.Number({ minimum: 0 }) }),
            ]),
        }),
    });

    registerGraphTool(pi, {
        name: 'edit_timeline',
        label: 'Author OpenJammer Song Timeline',
        description:
            'Author the OpenJammer SONG TIMELINE with an ordered list of reversible ' +
            '`verbs` or shared higher-level `ops`, applied live and undoable with Ctrl+Z. ' +
            'Operation names include armTrack, setClick, setCountIn, and record (start/stop), plus the timeline edit operations. Each verb is `{kind, ...}`. ' +
            'Times are PPQN ticks (read ppq + bar positions from describe_arrangement ' +
            'FIRST). Common verbs: {kind:"setTempo", tempoBpm}; {kind:"setTrackMute", ' +
            'trackId, mute}; {kind:"addClip", trackId, index, clip:{startTick, notes:' +
            '[{tick,durTick,pitch,vel?}]}}; {kind:"moveClip", clipId, startTick}; ' +
            '{kind:"addNote", clipId, index, note:{tick,durTick,pitch,vel?}}; ' +
            '{kind:"editNote", noteId, patch:{tick?,durTick?,pitch?,vel?}}; ' +
            '{kind:"removeClip"|"removeNote"|"removeTrack", ...Id}; {kind:"addSection", ' +
            'index, section:{name, startBar}}; {kind:"addAutomationLane", trackId, index, ' +
            'lane:{ref, param, points:[{tick,value}]}}; {kind:"setAutomationPoint", ' +
            'laneId, point:{tick,value}}; {kind:"setTrackGain",trackId,gainDb}; ' +
            '{kind:"setTrackPan",trackId,pan}; {kind:"setAutomationLaneState",laneId,state:"Off"|"Play"}. Ids for ADDED entities are minted for you — omit them. ' +
            'On the core (the new engine) track gain and pan, clip gain, envelopes and fades, and automation are refused: its song does not hold them yet.',
        promptSnippet:
            'Author the OpenJammer song timeline with reversible verbs (read describe_arrangement first)',
        parameters: Type.Object({
            verbs: Type.Optional(Type.Array(Type.Object({ kind: Type.String() }, { additionalProperties: true }))),
            ops: Type.Optional(Type.Array(Type.Union([
                Type.Object({ op: Type.Union([
                    Type.Literal('moveClips'), Type.Literal('trimClip'), Type.Literal('splitAt'),
                    Type.Literal('duplicateClips'), Type.Literal('deleteClips'), Type.Literal('setGrid'),
                    Type.Literal('nudge'), Type.Literal('cutSelection'), Type.Literal('copySelection'),
                    Type.Literal('paste'), Type.Literal('pasteRepeat'), Type.Literal('selectRange'),
                    Type.Literal('deleteRange'), Type.Literal('slipClip'), Type.Literal('splitRange'),
                    Type.Literal('duplicateRange'), Type.Literal('deleteTime'), Type.Literal('insertTime'),
                    Type.Literal('moveNotes'), Type.Literal('copyNotes'), Type.Literal('resizeNotes'),
                    Type.Literal('eraseNotes'),
                ]) }, { additionalProperties: true }),
                Type.Object({
                    op: Type.Literal('drawNote'),
                    clipId: Type.String(),
                    note: Type.Object({
                        tick: Type.Number(), durTick: Type.Number(), pitch: Type.Number(),
                        vel: Type.Optional(Type.Number()),
                    }),
                    overlap: Type.Optional(Type.Union([
                        Type.Literal('relax'), Type.Literal('reject'), Type.Literal('replace'),
                        Type.Literal('truncate-existing'), Type.Literal('truncate-addition'), Type.Literal('extend'),
                    ])),
                }),
                Type.Object({
                    op: Type.Literal('setVelocity'),
                    noteIds: Type.Array(Type.String()),
                    mode: Type.Union([Type.Literal('delta'), Type.Literal('set'), Type.Literal('ramp')]),
                    amount: Type.Optional(Type.Number()), from: Type.Optional(Type.Number()),
                    to: Type.Optional(Type.Number()), smush: Type.Optional(Type.Boolean()),
                }),
                Type.Object({
                    op: Type.Literal('transposeNotes'), noteIds: Type.Array(Type.String()),
                    semitones: Type.Number(),
                }),
                // The roll's Knife (U11). `atTick` is a SOURCE tick, the same
                // coordinate `note.tick` is in; both halves must clear
                // `minLengthTick` (default: the draw floor) or the cut is a no-op.
                Type.Object({
                    op: Type.Literal('splitNotes'), noteIds: Type.Array(Type.String()),
                    atTick: Type.Number(), minLengthTick: Type.Optional(Type.Number()),
                }),
                Type.Object({
                    op: Type.Literal('quantizeNotes'), targets: Type.Array(Type.String()), grid: Type.Number(),
                    endGrid: Type.Optional(Type.Number()), snapStart: Type.Optional(Type.Boolean()),
                    snapEnd: Type.Optional(Type.Boolean()), strength: Type.Optional(Type.Number()),
                    swing: Type.Optional(Type.Number()), threshold: Type.Optional(Type.Number()),
                    position: Type.Optional(Type.Number()),
                }),
                Type.Object({
                    op: Type.Literal('setAutomationPoints'), laneId: Type.String(),
                    points: Type.Array(Type.Object({ tick: Type.Number(), value: Type.Number() })),
                }),
                Type.Object({
                    op: Type.Literal('moveAutomationPoints'), laneId: Type.String(),
                    ticks: Type.Array(Type.Number()), deltaTick: Type.Optional(Type.Number()),
                    deltaValue: Type.Optional(Type.Number()), push: Type.Optional(Type.Boolean()),
                }),
                Type.Object({
                    op: Type.Literal('setAutomationRange'), laneId: Type.String(),
                    fromTick: Type.Number(), toTick: Type.Number(),
                    points: Type.Array(Type.Object({ tick: Type.Number(), value: Type.Number() })),
                    factor: Type.Optional(Type.Number()),
                }),
                Type.Object({
                    op: Type.Literal('createClip'), trackId: Type.String(),
                    startTick: Type.Number(), lengthTick: Type.Number(),
                    name: Type.Optional(Type.String()),
                }),
                Type.Object({
                    op: Type.Literal('addMarker'), atTick: Type.Number(),
                    name: Type.Optional(Type.String()),
                }),
                Type.Object({
                    op: Type.Literal('thinAutomation'), laneId: Type.String(), factor: Type.Optional(Type.Number()),
                }),
                Type.Object({ op: Type.Literal('setTrackGain'), trackId: Type.String(), gainDb: Type.Number() }),
                Type.Object({ op: Type.Literal('setTrackPan'), trackId: Type.String(), pan: Type.Number() }),
                Type.Object({ op: Type.Literal('addAutomationPoint'), laneId: Type.String(), point: Type.Object({ tick: Type.Number(), value: Type.Number() }) }),
                Type.Object({ op: Type.Literal('addAutomationPoints'), laneId: Type.String(), points: Type.Array(Type.Object({ tick: Type.Number(), value: Type.Number() })) }),
                Type.Object({ op: Type.Literal('setLaneState'), laneId: Type.String(), state: Type.Union([Type.Literal('Off'), Type.Literal('Play')]) }),
                Type.Object({ op: Type.Literal('armTrack'), trackId: Type.String(), armed: Type.Boolean() }),
                Type.Object({ op: Type.Literal('setClick'), on: Type.Boolean() }),
                Type.Object({ op: Type.Literal('setCountIn'), bars: Type.Union([Type.Literal(0), Type.Literal(1), Type.Literal(2)]) }),
                Type.Object({ op: Type.Literal('record'), action: Type.Union([Type.Literal('start'), Type.Literal('stop')]) }),
            ]))),
        }),
    });

    // Re-ground on the first turn of every session. session_start fires for
    // startup / new / resume / fork — a resumed or forked session may show a
    // different canvas, so each is treated as a fresh "first turn".
    let pendingDigest = true;
    pi.on('session_start', () => {
        pendingDigest = true;
    });

    // Make the agent THE OpenJammer professional from byte one: append the
    // persona to Pi's system prompt every turn (chained — Pi keeps owning the
    // prompt), and inject a compact live-canvas digest ONCE per session so it is
    // never blind on turn one. Both are invisible (system-prompt only), so the
    // transcript stays clean — "report without stealing focus".
    pi.on('before_agent_start', async (event) => {
        let digest: string | null = null;
        if (pendingDigest) {
            pendingDigest = false;
            const graph = await quickGraph();
            digest = buildCanvasDigest(graph);
        }
        const additions = digest ? `${PERSONA}\n\n${digest}` : PERSONA;
        const systemPrompt = `${event.systemPrompt}\n\n${additions}`;

        // Dev-only self-check: the founder-gated preamble (docs/agent-tools.md §7)
        // can't be CI-asserted, so when OJ_AGENT_DEBUG is set we surface — on
        // stderr, never the JSONL stdout protocol — that the append actually
        // landed, with how many chars it added.
        const env = (globalThis as any).process?.env ?? {};
        if (env.OJ_AGENT_DEBUG) {
            console.error(
                `[pi-openjammer-graph] system prompt +${systemPrompt.length - event.systemPrompt.length} chars` +
                    ` (persona${digest ? ' + canvas digest' : ''})`,
            );
        }

        return { systemPrompt };
    });
}
