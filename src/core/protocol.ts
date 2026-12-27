/**
 * The core's lines, as text: the codec every client of `oj serve` shares.
 *
 * A patch and a layout are both lists of the same ops (`node`, `del`,
 * `wire`, `unwire`, `set`, `unset`, and on a patch `kind`, which gives a node
 * another kind in its place), and the engine speaks one line per answer
 * or event. Nothing here is guessed: the grammar follows `core/README.md`
 * ("A patch", "The engine as a service", "Where things are: the layout") and
 * the reference client `core/canvas/canvas.js`, whose `words`, `apply` and
 * `hear` this module mirrors so the two editors read a line the same way.
 *
 * Pure and dependency-free: no React, no store, no socket.
 */

/** A constant as the core writes it: a number, a colour, a text, or stored bytes named by hash. */
export type CoreConst =
    | { type: 'number'; value: number }
    | { type: 'colour'; value: [number, number, number, number] }
    | { type: 'text'; value: string }
    /** An input told to hold nothing (`Const::Nothing` in `oj-core/src/text.rs`). */
    | { type: 'nothing' }
    /** Bytes kept outside the patch, named by SHA-256: `blob:<hash>[:name]`. */
    | { type: 'blob'; hash: string; name: string };

/** One op, with constants kept as the exact text the engine wrote. */
export type CoreOp =
    | { op: 'node'; id: string; kind: string; sets: Array<[port: string, value: string]> }
    | { op: 'del'; id: string }
    | { op: 'wire'; from: string; to: string }
    | { op: 'unwire'; to: string }
    | { op: 'set'; ref: string; value: string }
    | { op: 'unset'; ref: string }
    /**
     * `kind <id> <kind>`: the node keeps its id, place, and the values and
     * wires the new kind has room for. The engine says what it dropped as
     * `unset` and `unwire` ops right after, so a client needs no kinds to
     * follow it (`apply` in `canvas.js`).
     */
    | { op: 'kind'; id: string; kind: string };

/** A node of a patch or a layout: its kind and the constants set on it. */
export interface CoreNode {
    kind: string;
    sets: Map<string, string>;
}

/**
 * A patch or a layout as a client holds it. `wires` is keyed by the INPUT a
 * wire leads to, because the core allows one wire per input: the key is the
 * wire's identity.
 */
export interface CoreDoc {
    nodes: Map<string, CoreNode>;
    wires: Map<string, string>;
}

/** One port of a kind, as `kinds` describes it (`oj kinds --json`). */
export interface KindPort {
    name: string;
    flow: 'stream' | 'value' | 'event';
    type: string;
    default?: number | [number, number, number, number] | string | null;
    min?: number;
    max?: number;
    unit?: string;
    /** What it chooses among: of a number the place in the list is the value, of a text the word is. `['off', 'on']` is a switch. */
    choices?: string[];
    /** How far apart the values of a number are that mean something: 1 for one that counts. */
    step?: number;
    /** An output that gives no value but a movement: the input it goes into is moved around what that is set to. */
    offset?: boolean;
    /** For a number input: what is wired into it turns the input that the kind's `offset` output goes to. */
    own?: boolean;
    formats?: string[];
    as?: string;
    /**
     * An input that follows an output of the patch's one node of another kind
     * when nothing is wired or set into it, as `<kind>.<output>`: `audio.click`'s
     * `click` follows `ctl.transport.click`.
     */
    from?: string;
    fail?: 'zero' | 'hold' | 'bypass';
    /**
     * Of a kind made of a patch: where the port leads inside it, as
     * `node.port` of the patch inside (an input may lead to several).
     */
    inside?: string[];
}

/** A kind, as one `kind <json>` line describes it. */
export interface Kind {
    id: string;
    dir: string | null;
    in: KindPort[];
    out: KindPort[];
    clock?: 'own' | 'job';
    /** An effect: its input `on` takes it out of the sound and puts it back in. */
    switched?: boolean;
    patch?: boolean;
    converts?: [string, string, string];
    worker?: string;
    needs?: string[];
    /** The outside services a worker kind sends its inputs to (`sends openai`). */
    sends?: string[];
    /** `attempt` when each run of a worker kind is worth counting: it uses a plan's limit or costs money. */
    costs?: 'attempt';
    allowed?: boolean;
    /** A written kind (`made.<name>`, a `kind.sig` beside the patch): it runs only once `allowed`. */
    written?: boolean;
    /** A written kind's version as the engine last read it: the SHA-256 (hex) of its `kind.oj`, a NUL and its `kind.sig`. */
    texts?: string;
    /** Why that version of a written kind does not build, as the compiler says it: `kind.sig line 2, column 37: ...`. */
    problem?: string;
    /** A `limit time` in seconds, when the manifest says one. */
    time?: number;
    /** A `limit memory` in MiB, when the manifest says one. */
    memory?: number;
    /** A plugin found on this computer (`clap.<id>`, `vst3.<maker>.<name>`, `au.<maker>.<name>`), or one the patch keeps a copy of. */
    plugin?: KindPlugin;
    /** Shipped with Openjammer: in the engine's shipped folder, or a host kind that is not a plugin. An older engine says nothing. */
    shipped?: boolean;
    /** Named in the pins beside the patch the engine serves. */
    pinned?: boolean;
    /** The add-on it belongs to; a kind of the project's own, or a written one, has none. */
    addon?: string;
    /** Of a kind that is a ComfyUI workflow: what this computer's ComfyUI says of it. */
    comfyui?: KindWorkflow;
}

/** What a socket of a ComfyUI workflow holds, where its type alone does not say. */
export type WorkflowHolds = 'picture' | 'sound' | 'video' | 'file' | 'text' | 'choice' | 'number' | 'whole' | 'switch';

/** A ComfyUI workflow that is a kind (`core/docs/pictures.md`, "Your ComfyUI workflows as nodes"). */
export interface KindWorkflow {
    /** Its name in ComfyUI. */
    title: string;
    /** The file it is there; none for a blueprint, or a copy a patch brought along. */
    file?: string | null;
    /** The nodes and models it needs that ComfyUI does not have. */
    missing?: string[];
    /** The words each choice has, by input. */
    choices?: Record<string, string[]>;
    /** The input that says what to make, and what each socket holds. */
    sockets?: { words?: string | null; in?: Record<string, WorkflowHolds>; out?: Record<string, WorkflowHolds> };
}

/** What `kinds` says of a plugin kind. */
export interface KindPlugin {
    /** `clap`, `vst3` or `au`. */
    format: string;
    id: string;
    name: string;
    vendor: string;
    instrument: boolean;
    /** False when the plugin is not on this computer: the node is a stub made from the patch's copy. */
    installed: boolean;
    /** What the plugin says it is, in CLAP's words (`audio-effect`, `reverb`, `synthesizer`), a VST3's categories and an AU's type put in them too. An older engine says none. */
    features?: string[];
}

/** An add-on, as one `addon <json>` line describes it (`core/docs/addons.md`, "Add-ons"). */
export interface Addon {
    id: string;
    title: string;
    says: string;
    on: boolean;
    /** On from the first run. */
    start: boolean;
    /** Always on: it cannot be removed. */
    stays: boolean;
    /** It needs the desktop app: a page cannot add it. */
    desktop: boolean;
    kinds: string[];
    /** The plugin formats it brings (`clap`, `vst3`, `au`). */
    plugins: string[];
    /** The part of the app it brings that is no node (`timeline`). */
    surface: string | null;
    /** The files it opens: `into` is the `<kind>.<input>` that takes the bytes, or `plugin`, `workflow` or `song`; `like` what the file must also look like inside. */
    opens: Array<{ ending: string; into: string; like: string | null }>;
    /** What its kinds ask to reach outside themselves, as `needs` of a {@link Kind}. */
    needs: string[];
}

/** A line the engine said, split at its first space. */
export interface ServerLine {
    head: string;
    rest: string;
}

const OPS = new Set(['node', 'del', 'wire', 'unwire', 'set', 'unset', 'kind']);

/** Whether a line (after an optional `layout ` prefix) is an op. */
export function isOpLine(line: string): boolean {
    const first = line.trimStart().split(/\s/, 1)[0] ?? '';
    return OPS.has(first);
}

/**
 * The most ops one `ops` or `song ops` request holds, and the most bytes
 * (UTF-8) they take: as the engine bounds them (`MOST_OPS` and `MOST_BYTES`
 * in `core/oj-timeline/src/host.rs`). More is sent in several requests.
 */
export const SONG_OPS_MOST = 4096;
export const SONG_OPS_BYTES = 512 * 1024;

/**
 * How many lines of a long edit are asked for ahead of their answers, where
 * each goes by itself (places, and a song's; ops of the patch go many in one
 * request, see {@link PATCH_OPS_MOST}). A page makes each on the audio thread,
 * between two blocks: few ahead keeps few between two of them.
 */
export const EDIT_LINES_AHEAD = 4;

/** These are asked for line by line: the page reads what a group is now between two of them. */
const CHANGES_GROUPS = /^(group|ungroup|inside) /;

/** How many lines of an edit are asked for ahead of their answers. */
export const linesAhead = (lines: readonly string[]) => (lines.some((line) => CHANGES_GROUPS.test(line)) ? 1 : EDIT_LINES_AHEAD);

/** How many bytes `text` takes in UTF-8. */
function utf8Length(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        // A surrogate pair is one character of four bytes; a lone one is written as three.
        else if (code >= 0xd800 && code < 0xdc00 && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
            bytes += 4;
            i++;
        } else bytes += 3;
    }
    return bytes;
}

/**
 * Song ops (without `song ` in front) in the groups `song ops` requests carry:
 * in order, each group within `most` ops and
 * {@link SONG_OPS_BYTES} bytes as `a; b; c`. An op too long for a request
 * of its own is a group of its own, for the engine to refuse.
 */
export function songOpGroups(ops: readonly string[], most = SONG_OPS_MOST): string[][] {
    const groups: string[][] = [];
    let group: string[] = [];
    let bytes = 0;
    for (const op of ops) {
        const size = utf8Length(op);
        if (group.length && (group.length >= most || bytes + 2 + size > SONG_OPS_BYTES)) {
            groups.push(group);
            group = [];
            bytes = 0;
        }
        bytes += (group.length ? 2 : 0) + size;
        group.push(op);
    }
    if (group.length) groups.push(group);
    return groups;
}

/** The request for one group of song ops: `song <op>` for one, as it always was; `song ops <op>; <op>; ...` for more. */
export function songOpsRequest(ops: readonly string[]): string {
    return ops.length === 1 ? `song ${ops[0]}` : `song ops ${ops.join('; ')}`;
}

/**
 * How many ops of the patch one `ops` request of a page holds. A page makes
 * them on the audio thread, between two blocks, and checks the patch once for
 * them all: measured in Node with a hundred tracks (2,012 ops, up to 700
 * nodes), a request took at most 3.5 ms with 128, and 14 ms with all in one.
 */
export const PATCH_OPS_MOST = 128;

/**
 * The lines of an edit in the requests that ask for them, in order: ops of the
 * patch that follow each other together, and every other line by itself.
 */
export function editRequests(lines: readonly string[]): string[][] {
    const requests: string[][] = [];
    for (let at = 0; at < lines.length; ) {
        let end = at;
        while (end < lines.length && isOpLine(lines[end]!)) end++;
        if (end === at) requests.push([lines[end++]!]);
        else requests.push(...songOpGroups(lines.slice(at, end), PATCH_OPS_MOST));
        at = end;
    }
    return requests;
}

/** The ops of an `ops` or a `song ops` request (what follows that word), split at each `;` outside a text in quotes, as the engine splits them. */
export function splitOps(text: string): string[] {
    const ops: string[] = [];
    let quoted = false;
    let escaped = false;
    let from = 0;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (escaped) escaped = false;
        else if (c === '\\' && quoted) escaped = true;
        else if (c === '"') quoted = !quoted;
        else if (c === ';' && !quoted) {
            ops.push(text.slice(from, i).trim());
            from = i + 1;
        }
    }
    ops.push(text.slice(from).trim());
    return ops;
}

/** An empty patch or layout. */
export function emptyDoc(): CoreDoc {
    return { nodes: new Map(), wires: new Map() };
}

/** A deep copy, so a projection can be built from a snapshot. */
export function cloneDoc(doc: CoreDoc): CoreDoc {
    const nodes = new Map<string, CoreNode>();
    for (const [id, node] of doc.nodes) nodes.set(id, { kind: node.kind, sets: new Map(node.sets) });
    return { nodes, wires: new Map(doc.wires) };
}

/**
 * The words of a line. A text in double quotes is one word, quotes and
 * escapes kept, spaces and all — exactly `words` in `canvas.js`.
 */
export function words(line: string): string[] {
    const out: string[] = [];
    const len = line.length;
    let start = -1;
    let quoted = false;
    for (let i = 0; i < len; i++) {
        const c = line.charCodeAt(i);
        if (quoted) {
            if (c === 92) { // '\\'
                i++;
            } else if (c === 34) { // '"'
                quoted = false;
            }
        } else if (c === 34) { // '"'
            if (start < 0) start = i;
            quoted = true;
        } else if (c === 32 || c === 9) { // ' ' or '\t'
            if (start >= 0) {
                out.push(line.slice(start, i));
                start = -1;
            }
        } else if (start < 0) {
            start = i;
        }
    }
    if (start >= 0) out.push(line.slice(start));
    return out;
}

/** What a line is about: the input it sets, with the level that is on (`p.gain`, `inside wrap p.gain`), or all of it. Two that set the same input are about one thing. */
export function aimOf(line: string): string {
    return /^((?:inside \S+ |song |layout )?)(?:un)?set (\S+)/.exec(line)?.slice(1).join('') ?? line;
}

/** `node.port` in two: a node's id may hold dots, a port's name does not. */
export function splitRef(ref: string): [node: string, port: string] {
    const dot = ref.lastIndexOf('.');
    if (dot <= 0 || dot === ref.length - 1) throw new Error(`expected <node>.<port>, found '${ref}'`);
    return [ref.slice(0, dot), ref.slice(dot + 1)];
}

/** Write a text the way a patch quotes it (`\"`, `\\`, `\n`). */
export function quoteText(text: string): string {
    return `"${text.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`;
}

/** Read a quoted text back. A word without quotes is returned as it is. */
export function unquoteText(word: string): string {
    if (!word.startsWith('"')) return word;
    return word.slice(1, -1).replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c));
}

/**
 * A number as a patch writes it: plain decimal, never `1e-7` or `NaN`. Seven
 * significant digits is what an `f32` constant holds, so a turned knob does not
 * write noise into the file.
 */
export function formatNumber(value: number): string {
    if (!Number.isFinite(value)) throw new Error(`not a finite number: ${value}`);
    if (Object.is(value, -0) || value === 0) return '0';
    const rounded = Number(value.toPrecision(7));
    const plain = String(rounded);
    if (!/e/i.test(plain)) return plain;
    // Very small or very large: write it out without an exponent.
    return rounded.toFixed(Math.min(20, Math.max(0, 7 - Math.floor(Math.log10(Math.abs(rounded)))))).replace(/\.?0+$/, '');
}

/** Read a constant from the text a patch holds for it. */
export function parseConst(text: string): CoreConst {
    if (text.startsWith('"')) return { type: 'text', value: unquoteText(text) };
    if (text === 'nothing') return { type: 'nothing' };
    if (text.startsWith('blob:')) {
        const match = /^blob:([0-9a-f]{64})(?::([A-Za-z0-9._-]+))?$/.exec(text);
        if (!match) throw new Error(`not a blob: ${text}`);
        return { type: 'blob', hash: match[1]!, name: match[2] ?? '' };
    }
    if (text.includes(',')) {
        const parts = text.split(',').map(Number);
        if ((parts.length === 3 || parts.length === 4) && parts.every(Number.isFinite)) {
            return { type: 'colour', value: [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1] };
        }
        throw new Error(`not a colour: ${text}`);
    }
    const value = Number(text);
    if (text.trim() === '' || !Number.isFinite(value)) throw new Error(`not a constant: ${text}`);
    return { type: 'number', value };
}

/** Write a constant as a patch holds it. */
export function printConst(value: CoreConst): string {
    switch (value.type) {
        case 'number':
            return formatNumber(value.value);
        case 'colour':
            // Written as the engine writes it: an opaque colour has three parts.
            return (value.value[3] === 1 ? value.value.slice(0, 3) : value.value).map(formatNumber).join(',');
        case 'nothing':
            return 'nothing';
        case 'text':
            return quoteText(value.value);
        case 'blob':
            return value.name ? `blob:${value.hash}:${value.name}` : `blob:${value.hash}`;
    }
}

/** Whether two constants are the same, however their numbers are written. */
export function sameConst(a: string | undefined, b: string | undefined): boolean {
    if (a === b) return true;
    if (a === undefined || b === undefined) return false;
    let x: CoreConst;
    let y: CoreConst;
    try {
        x = parseConst(a);
        y = parseConst(b);
    } catch {
        return false;
    }
    if (x.type === 'number' && y.type === 'number') return Math.fround(x.value) === Math.fround(y.value);
    if (x.type === 'colour' && y.type === 'colour') return x.value.every((c, i) => Math.fround(c) === Math.fround(y.value[i]!));
    if (x.type === 'text' && y.type === 'text') return x.value === y.value;
    return false;
}

/** Parse one op. Empty lines and comments give `null`; anything else that is not an op throws. */
export function parseOp(line: string): CoreOp | null {
    const hash = line.trimStart().startsWith('#');
    if (hash) return null;
    const w = words(line);
    if (w.length === 0) return null;
    const bad = () => new Error(`not an op: ${line}`);
    switch (w[0]) {
        case 'node': {
            if (w.length < 3) throw bad();
            const sets: Array<[string, string]> = [];
            for (let i = 3; i < w.length; i++) {
                const word = w[i]!;
                const at = word.indexOf('=');
                if (at <= 0) throw bad();
                sets.push([word.slice(0, at), word.slice(at + 1)]);
            }
            return { op: 'node', id: w[1]!, kind: w[2]!, sets };
        }
        case 'del':
            if (w.length !== 2) throw bad();
            return { op: 'del', id: w[1]! };
        case 'wire':
            if (w.length !== 4 || w[2] !== '->') throw bad();
            return { op: 'wire', from: w[1]!, to: w[3]! };
        case 'unwire':
            if (w.length !== 2) throw bad();
            return { op: 'unwire', to: w[1]! };
        case 'set':
            if (w.length < 3) throw bad();
            return { op: 'set', ref: w[1]!, value: w.length === 3 ? w[2]! : w.slice(2).join(' ') };
        case 'unset':
            if (w.length !== 2) throw bad();
            return { op: 'unset', ref: w[1]! };
        case 'kind':
            if (w.length !== 3) throw bad();
            return { op: 'kind', id: w[1]!, kind: w[2]! };
        default:
            throw bad();
    }
}

/** Print one op as the engine takes it. */
export function printOp(op: CoreOp): string {
    switch (op.op) {
        case 'node':
            return [`node ${op.id} ${op.kind}`, ...op.sets.map(([port, value]) => `${port}=${value}`)].join(' ');
        case 'del':
            return `del ${op.id}`;
        case 'wire':
            return `wire ${op.from} -> ${op.to}`;
        case 'unwire':
            return `unwire ${op.to}`;
        case 'set':
            return `set ${op.ref} ${op.value}`;
        case 'unset':
            return `unset ${op.ref}`;
        case 'kind':
            return `kind ${op.id} ${op.kind}`;
    }
}

/** Take one op into a patch or a layout, as the engine did (`apply` in `canvas.js`). */
export function applyOp(doc: CoreDoc, op: CoreOp): void {
    if (op.op === 'wire' || op.op === 'unwire' || op.op === 'del') readers.delete(doc);
    switch (op.op) {
        case 'node':
            doc.nodes.set(op.id, { kind: op.kind, sets: new Map(op.sets) });
            break;
        case 'del':
            doc.nodes.delete(op.id);
            for (const [to, from] of doc.wires) {
                if (splitRef(to)[0] === op.id || splitRef(from)[0] === op.id) doc.wires.delete(to);
            }
            break;
        case 'wire':
            doc.wires.set(op.to, op.from);
            break;
        case 'unwire':
            doc.wires.delete(op.to);
            break;
        case 'set': {
            const [node, port] = splitRef(op.ref);
            doc.nodes.get(node)?.sets.set(port, op.value);
            break;
        }
        case 'unset': {
            const [node, port] = splitRef(op.ref);
            doc.nodes.get(node)?.sets.delete(port);
            break;
        }
        case 'kind': {
            // What the new kind has no room for comes as unset and unwire ops after.
            const node = doc.nodes.get(op.id);
            if (node) node.kind = op.kind;
            break;
        }
    }
}

const readers = new WeakMap<CoreDoc, Map<string, Map<string, string[]>>>();

/**
 * Who reads each node's outputs: by node, then by output (`node.port`), the
 * nodes wired from it. Kept until an op changes the wires, because every card
 * asks at every change of the canvas. For a document that only {@link applyOp}
 * changes, as a session's do.
 */
export function readersOf(doc: CoreDoc): ReadonlyMap<string, ReadonlyMap<string, readonly string[]>> {
    let all = readers.get(doc);
    if (all) return all;
    readers.set(doc, (all = new Map()));
    // A wire is keyed by the input it leads to.
    for (const [to, from] of doc.wires) {
        const [node] = splitRef(from);
        let outputs = all.get(node);
        if (!outputs) all.set(node, (outputs = new Map()));
        const list = outputs.get(from);
        if (list) list.push(splitRef(to)[0]);
        else outputs.set(from, [splitRef(to)[0]]);
    }
    return all;
}

/** Build a document from op lines (a patch file, or the `is`/`at` lines of an answer). */
export function docFromLines(lines: Iterable<string>): CoreDoc {
    const doc = emptyDoc();
    for (const line of lines) {
        const op = parseOp(line);
        if (op) applyOp(doc, op);
    }
    return doc;
}

/** Split a line the engine said into its head and the rest. */
export function parseServerLine(line: string): ServerLine {
    const gap = line.indexOf(' ');
    return gap < 0 ? { head: line, rest: '' } : { head: line.slice(0, gap), rest: line.slice(gap + 1) };
}

/** Read a `kind <json>` answer line. A line that is not a kind gives `null`. */
export function parseKind(json: string): Kind | null {
    try {
        const kind = JSON.parse(json) as Kind;
        if (typeof kind?.id !== 'string' || !Array.isArray(kind.in) || !Array.isArray(kind.out)) return null;
        return kind;
    } catch {
        return null;
    }
}

/** Whether a value read from JSON is an add-on, whole. */
export function isAddon(value: unknown): value is Addon {
    const a = value as Partial<Addon> | null;
    const words = (list: unknown) => Array.isArray(list) && list.every((word) => typeof word === 'string');
    return (
        typeof a === 'object' &&
        a !== null &&
        [a.id, a.title, a.says].every((text) => typeof text === 'string') &&
        [a.on, a.start, a.stays, a.desktop].every((flag) => typeof flag === 'boolean') &&
        [a.kinds, a.plugins, a.needs].every(words) &&
        (a.surface === null || typeof a.surface === 'string') &&
        Array.isArray(a.opens) &&
        a.opens.every((o) => typeof o?.ending === 'string' && typeof o.into === 'string' && (o.like === null || typeof o.like === 'string'))
    );
}

/** Read an `addon <json>` answer line. A line that is not an add-on gives `null`. */
export function parseAddon(json: string): Addon | null {
    try {
        const addon: unknown = JSON.parse(json);
        return isAddon(addon) ? addon : null;
    } catch {
        return null;
    }
}

/** A `value <node.port> <value>` event, split. */
export function parseValueLine(rest: string): { ref: string; value: string } {
    const at = rest.indexOf(' ');
    return at < 0 ? { ref: rest, value: '' } : { ref: rest.slice(0, at), value: rest.slice(at + 1) };
}
