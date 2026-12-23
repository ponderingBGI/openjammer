/**
 * Pictures on the core, for the React app: reading what a picture output
 * holds (`pixels <node.port> <side>`, `core/README.md`), and what the Picture
 * card needs to know about a kind that makes pictures from words.
 *
 * A **generator** is any kind with a text input `prompt` and a picture output
 * `picture` (the contract in plan section 1). It may have `shape`, `take`,
 * `image` .. `image4` and `said`; a kind with `width` and `height` instead of
 * `shape` gets its sizes from the same three shapes. A kind with both (ComfyUI,
 * the images API) takes `width` and `height` as an exact size that wins over
 * the shape while either is set: the card reads its shape from them, and a
 * shape chosen on the card sets them back to 0. Nothing here knows a
 * generator by name except {@link familyOf}, which only names and draws it.
 *
 * A ComfyUI workflow (`kind.comfyui`) is one too, whatever it takes and makes:
 * its words are the input ComfyUI's own page would ask for, and there may be
 * none; what it makes may be a video, a sound or a text.
 *
 * Pure: no React, no session. The feed that keeps a picture fresh is
 * `corePictureFeed.ts`.
 */

import { HINTS } from '../hints';
import type { CoreDoc, CoreOp, Kind, KindPort, KindWorkflow, WorkflowHolds } from './protocol';
import { parseOp, splitRef } from './protocol';

/** A picture as the engine sent it: four bytes a pixel, rows from the top. */
export interface CorePicture {
    width: number;
    height: number;
    rgba: Uint8ClampedArray;
    /** A short fingerprint of the bytes, to tell a new picture from the same one again. */
    mark: string;
}

/** The longest side the card asks for: 320 px wide at twice the pixels, which the engine halves from 1024. */
export const CARD_SIDE = 640;

/** The longest side a thumbnail under a generic face asks for. */
export const THUMB_SIDE = 256;

function fingerprint(bytes: Uint8ClampedArray | Uint8Array): string {
    // FNV-1a over every byte: a 640 x 640 picture is 1.6 MB, about a millisecond.
    let hash = 0x811c9dc5;
    for (let i = 0; i < bytes.length; i++) {
        hash ^= bytes[i]!;
        hash = Math.imul(hash, 0x01000193);
    }
    return `${bytes.length}:${(hash >>> 0).toString(16)}`;
}

function decodeBase64(text: string): Uint8ClampedArray | null {
    try {
        const binary = atob(text);
        const bytes = new Uint8ClampedArray(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        return bytes;
    } catch {
        return null;
    }
}

/**
 * The picture in the rest of a `pixels` line (`gen.picture 640x427 <base64>`).
 * A picture never made (`0x0`) is `empty`; a line that does not add up is `null`.
 */
export function parsePixels(rest: string): CorePicture | 'empty' | null {
    const [, size, coded] = rest.trim().split(/\s+/);
    const match = /^(\d+)x(\d+)$/.exec(size ?? '');
    if (!match) return null;
    const width = Number(match[1]);
    const height = Number(match[2]);
    if (!width || !height) return 'empty';
    if (!coded) return null;
    const rgba = decodeBase64(coded);
    if (!rgba || rgba.length !== width * height * 4) return null;
    return { width, height, rgba, mark: fingerprint(rgba) };
}

// ---- generators ---------------------------------------------------------------

/** The ports of a generator the card knows, each when the kind has it. */
export interface Generator {
    /** The words; a workflow may take none. */
    prompt?: KindPort;
    /** It runs with no words said. */
    wordless: boolean;
    /** What it makes, shown in the card's frame, and what that is. */
    made: KindPort;
    holds: WorkflowHolds;
    shape?: KindPort;
    take?: KindPort;
    /** What Make bumps when the prompt is unchanged: `take`, else a `seed` (the plan: "take is the seed, where there is one"). */
    again?: KindPort;
    width?: KindPort;
    height?: KindPort;
    /** Beside `shape`: `width` and `height` as an exact size, 0 meaning "from the shape". */
    exact?: { width: KindPort; height: KindPort };
    said?: KindPort;
    /** The reference picture inputs, `image` first. */
    images: KindPort[];
    /** The inputs that take a sound, a video or another file. */
    files: KindPort[];
    /** A job: it runs when its inputs change, and has `busy` and `progress`. */
    job: boolean;
    /** The inputs the card draws itself (its sockets show only when wired). */
    drawn: ReadonlySet<string>;
}

const isText = (port: KindPort | undefined) => port?.flow === 'value' && port.type === 'text';
const isPicture = (port: KindPort | undefined) => port?.flow === 'value' && port.type === 'picture';
const isNumber = (port: KindPort | undefined) => port?.flow === 'value' && (port.type === 'number' || port.type === '' || port.type === undefined);

/** The outputs every job has beside its own: the card shows them as its wash and pill. */
export const JOB_OUTPUTS: ReadonlySet<string> = new Set(['busy', 'progress']);

/** Whether a kind makes pictures from words, and its ports if so. */
export function generatorOf(kind: Kind | undefined): Generator | null {
    if (!kind || kind.plugin) return null;
    if (kind.comfyui) return workflowGenerator(kind, kind.comfyui.sockets);
    const input = (name: string) => kind.in.find((port) => port.name === name);
    const prompt = input('prompt');
    const picture = kind.out.find((port) => port.name === 'picture');
    if (!isText(prompt) || !isPicture(picture)) return null;
    const shape = isText(input('shape')) ? input('shape') : undefined;
    const take = isNumber(input('take')) ? input('take') : undefined;
    const seed = isNumber(input('seed')) ? input('seed') : undefined;
    const width = !shape && isNumber(input('width')) && isNumber(input('height')) ? input('width') : undefined;
    const height = width ? input('height') : undefined;
    const exact = shape && isNumber(input('width')) && isNumber(input('height')) ? { width: input('width')!, height: input('height')! } : undefined;
    const said = kind.out.find((port) => port.name === 'said' && isText(port));
    const images = kind.in.filter((port) => /^image\d*$/.test(port.name) && isPicture(port));
    const again = take ?? seed;
    const drawn = new Set([prompt!.name, ...(shape ? [shape.name] : []), ...(again ? [again.name] : []), ...(width && height ? [width.name, height.name] : [])]);
    return {
        prompt: prompt!, wordless: false, made: picture!, holds: 'picture', files: [], shape, take, again, width, height, exact, said, images,
        job: kind.clock === 'job', drawn,
    };
}

/** What a card's frame can show of a workflow, best first: its other outputs are sockets only. */
const SHOWN: readonly WorkflowHolds[] = ['picture', 'video', 'sound', 'text', 'file'];

function workflowGenerator(kind: Kind, sockets: KindWorkflow['sockets']): Generator | null {
    const holds = (port: KindPort): WorkflowHolds => sockets?.out?.[port.name] ?? (port.type === 'picture' || port.type === 'text' ? port.type : 'file');
    const made = SHOWN.flatMap((each) => kind.out.find((port) => holds(port) === each) ?? [])[0];
    if (!made) return null;
    const prompt = kind.in.find((port) => port.name === sockets?.words);
    const take = kind.in.find((port) => port.name === 'take' && isNumber(port));
    return {
        prompt, wordless: true, made, holds: holds(made), take, again: take,
        images: kind.in.filter(isPicture),
        files: kind.in.filter((port) => port.type === 'bytes'),
        job: true, drawn: new Set([prompt, take].flatMap((port) => port?.name ?? [])),
    };
}

/**
 * Whether the card shows an input's socket when nothing is wired to it: only
 * the reference pictures and files, so one can always be wired in (and, next,
 * dropped). Everything else the card sets, or keeps under More.
 */
export function generatorShowsInput(generator: Generator, input: string): boolean {
    return [...generator.images, ...generator.files].some((port) => port.name === input);
}

/**
 * The inputs a kind keeps only so that a patch from before the generator
 * contract still loads and makes the same picture (each kind's README, "A
 * patch from before `shape`"). By kind and input name, never by node.
 */
export const OLD_PATCH_INPUTS: Readonly<Record<string, readonly string[]>> = {
    'picture.comfyui': ['seed', 'width', 'height'],
    'picture.openai': ['width', 'height'],
};

/** Whether `port` is an input of `kind` kept for older patches, and its node leaves it at its default. */
export function restingOldInput(kind: Kind, port: KindPort, values: Readonly<Record<string, unknown>>): boolean {
    if (!OLD_PATCH_INPUTS[kind.id]?.includes(port.name)) return false;
    const value = values[port.name];
    return value === undefined || value === null || value === port.default || (typeof port.default === 'number' && Number(value) === port.default);
}

/**
 * The inputs a generator keeps under More: all it has but those the card
 * draws and the pictures. With the node's `values`, an input kept for older
 * patches is left out while it is at its default, and shown once a patch sets it.
 */
export function moreInputs(kind: Kind, generator: Generator, values?: Readonly<Record<string, unknown>>): KindPort[] {
    const bound = values ? workflowBinds(kind, values) : null;
    return kind.in.filter((port) => !generator.drawn.has(port.name) && !generatorShowsInput(generator, port.name) && port.flow === 'value'
        && !(values && restingOldInput(kind, port, values))
        && !(bound && unboundInput(port.name, bound)));
}

/**
 * The `$` names a workflow's worker fills (`picture.comfyui`'s README, "Your
 * own workflow"), by the input that gives each. `size` gives the width and
 * height through the shape.
 */
const WORKFLOW_INPUTS: Readonly<Record<string, readonly string[]>> = {
    negative: ['negative'], checkpoint: ['checkpoint'], steps: ['steps'], cfg: ['cfg'], strength: ['strength'],
    seed: ['seed'], width: ['width'], height: ['height'], size: ['width', 'height'],
};

/**
 * The `$` names the workflow a node names says, when its kind lists that
 * workflow (`kind.workflows`, read from its `workflows/` folder); null for a
 * kind with none, or a node on the shipped ones (no `workflow` set).
 */
export function workflowBinds(kind: Kind, values: Readonly<Record<string, unknown>>): ReadonlySet<string> | null {
    const name = values.workflow;
    if (typeof name !== 'string' || !name.trim() || !kind.workflows) return null;
    const said = Object.prototype.hasOwnProperty.call(kind.workflows, name.trim()) ? kind.workflows[name.trim()] : undefined;
    return Array.isArray(said) ? new Set(said) : null;
}

/**
 * Whether a card offers the three shapes: a generator with a shape or a
 * size, unless the workflow its node names binds neither `$width` nor
 * `$height`, when a shape would change nothing (and More has no size row).
 */
export function takesShape(kind: Kind, generator: Generator, values: Readonly<Record<string, unknown>>): boolean {
    if (!generator.shape && !(generator.width && generator.height)) return false;
    const bound = workflowBinds(kind, values);
    return !bound || !unboundInput('size', bound);
}

/** Whether an input only fills `$` names a workflow does not say: then More has no row for it. Inputs that fill none (server, wait, workflow) always have one. */
function unboundInput(port: string, bound: ReadonlySet<string>): boolean {
    const fills = WORKFLOW_INPUTS[port];
    return Boolean(fills && !fills.some((name) => bound.has(name)));
}

/** Nodes whose prompt field takes the keys once their card is drawn: a card just made from a dropped workflow. */
const focusWanted = new Set<string>();

/** Ask the card of `storeId` to take the keys in its prompt field when it is drawn. */
export function askPromptFocus(storeId: string): void {
    focusWanted.add(storeId);
}

/** Whether the card of `storeId` was asked to take the keys; asked once. */
export function takePromptFocus(storeId: string): boolean {
    return focusWanted.delete(storeId);
}

// ---- shape ----------------------------------------------------------------------

export type Shape = 'square' | 'wide' | 'tall';
export const SHAPES: readonly Shape[] = ['square', 'wide', 'tall'];

const round64 = (n: number) => Math.max(64, Math.round(n / 64) * 64);
const clampTo = (port: KindPort | undefined, n: number) => Math.min(port?.max ?? n, Math.max(port?.min ?? n, n));

/**
 * The width and height a kind with those inputs gets for a shape: its default
 * size is the short side, and the long side is half as long again (OpenAI's
 * 1024 gives 1536 x 1024; ComfyUI's 512 gives 768 x 512), on a 64 px grid.
 */
export function shapeSize(generator: Generator, shape: Shape): { width: number; height: number } | null {
    const { width, height } = generator;
    if (!width || !height) return null;
    const base = Math.max(Number(width.default) || 512, Number(height.default) || 512);
    const long = round64(base * 1.5);
    const [w, h] = shape === 'square' ? [base, base] : shape === 'wide' ? [long, base] : [base, long];
    return { width: clampTo(width, w), height: clampTo(height, h) };
}

/** The shape a size is closest to. */
export function shapeOfSize(width: number, height: number): Shape {
    if (!(width > 0 && height > 0)) return 'square';
    const ratio = width / height;
    return ratio > 1.15 ? 'wide' : ratio < 1 / 1.15 ? 'tall' : 'square';
}

/** The shape a `shape` input's text means: the three words, or `W:H`. */
export function shapeOfText(text: string): Shape | null {
    const word = text.trim().toLowerCase();
    if ((SHAPES as readonly string[]).includes(word)) return word as Shape;
    const ratio = /^(\d+(?:\.\d+)?)\s*[:x]\s*(\d+(?:\.\d+)?)$/.exec(word);
    return ratio ? shapeOfSize(Number(ratio[1]), Number(ratio[2])) : null;
}

/** The proportions of the frame for a shape, width over height, while there is no picture yet. */
export function shapeRatio(shape: Shape): number {
    return shape === 'wide' ? 3 / 2 : shape === 'tall' ? 2 / 3 : 1;
}

/** The seconds a job has run, as its pill says them: `42 s`, then `1:05` from a minute on. */
export function formatSeconds(seconds: number): string {
    const whole = Math.max(0, Math.floor(seconds));
    if (whole < 60) return `${whole} s`;
    const hours = Math.floor(whole / 3600);
    const minutes = Math.floor((whole % 3600) / 60);
    const rest = String(whole % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
}

// ---- failure ----------------------------------------------------------------------

export type FailureKind = 'grant' | 'signin' | 'limit' | 'away' | 'failed';

/** What the pill says for each failure: two or three words. */
export const FAILURE_WORDS: Readonly<Record<FailureKind, string>> = {
    grant: 'Not allowed yet',
    signin: 'Not signed in',
    limit: 'Limit reached',
    away: 'ComfyUI is not open',
    failed: 'Failed',
};

/**
 * Which failure an engine's reason is, read loosely: the grant refusal's own
 * words first, then a limit (a quota, HTTP 429), then a sign-in (a key, a
 * login, HTTP 401). Anything else is "Failed", with the reason on hover.
 */
export function failureKind(reason: string): FailureKind {
    const text = reason.toLowerCase();
    if (/oj grant|not allowed|allow it with/.test(text)) return 'grant';
    if (/comfyui is not running/.test(text)) return 'away';
    if (/\b429\b|quota|usage limit|rate limit|limit reached|too many requests|exceeded/.test(text)) return 'limit';
    if (/\b401\b|\b403\b|sign(?:ed)? ?in|log ?in\b|login|api[_ ]?key|refused the key|unauthori[sz]ed|credential|not authenticated/.test(text)) return 'signin';
    return 'failed';
}

/**
 * The engine's reason without the parts the card already says: the node
 * (`node 'gen' failed a job: `) and that a worker said it (`the worker failed: `).
 */
export function failureReason(text: string): string {
    return text
        .replace(/^node '[^']*' (?:failed a job|was silenced): /, '')
        .replace(/^the worker failed: /, '')
        .trim();
}

/** Whether an engine `failed` line is about a node. */
export function failureOf(text: string, node: string): boolean {
    return text.startsWith(`node '${node}' `);
}

/**
 * The command that allows a kind's worker on this computer, as the engine
 * says it (`allow it with: oj grant <kind>`), with the patch when the app
 * knows where it is (the desktop app's engine). `null` when the reason names none.
 */
export function grantCommand(reason: string, kind?: string, patch?: string): string | null {
    const named = /oj grant (\S+)/.exec(reason)?.[1]?.replace(/[.,;:]$/, '') ?? kind;
    if (!named) return null;
    const where = patch ? ` ${/\s/.test(patch) ? `"${patch}"` : patch}` : '';
    return `oj grant ${named}${where}`;
}

// ---- generator families --------------------------------------------------------

/** The glyphs the generator mark draws (`CorePictureCard.tsx`). */
export type FamilyGlyph = 'chat' | 'spark' | 'graph' | 'cloud' | 'frame';

export interface Family {
    /** What the person knows it as (plan decision 3: ChatGPT, Gemini, ComfyUI). */
    name: string;
    glyph: FamilyGlyph;
}

const FAMILIES: ReadonlyArray<{ test: RegExp; family: Family }> = [
    { test: /codex|chatgpt/, family: { name: 'ChatGPT', glyph: 'chat' } },
    { test: /banana|gemini|antigravity/, family: { name: 'Gemini', glyph: 'spark' } },
    { test: /comfy/, family: { name: 'ComfyUI', glyph: 'graph' } },
    { test: /openai|images/, family: { name: 'Images API', glyph: 'cloud' } },
];

/** The family a generator kind belongs to, by its id; another kind is named by the last part of its id. */
export function familyOf(kindId: string): Family {
    const id = kindId.toLowerCase();
    const found = FAMILIES.find((entry) => entry.test.test(id));
    if (found) return found.family;
    const tail = kindId.split('.').pop() || kindId;
    return { name: tail.charAt(0).toUpperCase() + tail.slice(1), glyph: 'frame' };
}

/** How a person knows an outside service a kind names on a `sends` line (`openai`); another is named by its own word. */
const SERVICE_NAMES: Readonly<Record<string, string>> = {
    openai: 'OpenAI',
    comfyui: 'a ComfyUI server',
    google: 'Google',
    gemini: 'Google',
    anthropic: 'Anthropic',
    replicate: 'Replicate',
    stability: 'Stability AI',
};

/** The name of an outside service, as a person knows it. */
export function serviceName(service: string): string {
    return SERVICE_NAMES[service] ?? service;
}

/**
 * Where a kind sends what it is given, and whether a run uses a plan, as the
 * generator mark's hover says it ("Sends to OpenAI. Uses your plan."), from
 * the kind's `sends` and `costs` (`oj kinds --json`). Null when it says neither.
 */
export function outsideOf(kind: Pick<Kind, 'sends' | 'costs'> & { id?: string }): string | null {
    const sends = (kind.sends ?? []).map(serviceName);
    const parts: string[] = [];
    if (sends.length) parts.push(HINTS.pictureSends.hint.replace('{service}', sends.join(' and ')));
    if (kind.costs) parts.push(costsHint(kind.id));
    return parts.length ? parts.join(' ') : null;
}

/**
 * What a run costs, as the mark's hover says it: a plan's limit (ChatGPT,
 * Gemini), money for each picture (an images API), or the person's own
 * hardware's time (ComfyUI), which still counts as a run.
 */
function costsHint(kindId: string | undefined): string {
    const glyph = kindId ? familyOf(kindId).glyph : null;
    if (glyph === 'cloud') return HINTS.pictureCostsPaid.hint;
    if (glyph === 'graph') return HINTS.pictureCostsCounted.hint;
    return HINTS.pictureCosts.hint;
}

/**
 * What Allow says on hover, in one short line: what runs, where it sends, what
 * it uses (the kind's `needs`, `sends` and `costs`).
 */
export function allowHint(kind: Pick<Kind, 'id' | 'needs' | 'sends' | 'costs'>): string {
    const programs = (kind.needs ?? []).filter((need) => need.startsWith('program ')).map((need) => need.slice('program '.length).trim());
    const runs = HINTS.pictureAllow.hint.replace('{program}', programs.length ? programs.join(' and ') : 'a program');
    const outside = outsideOf(kind);
    return outside ? `${runs} ${outside}` : runs;
}

/** What a person calls a generator: a workflow by its own name, another by its service's. */
export const generatorName = (kind: Kind): string => kind.comfyui?.title || familyOf(kind.id).name;

/**
 * The generators a Picture can be made with, by name: each makes a picture
 * from words, and a workflow is one the person saved (a ComfyUI blueprint is
 * a tool, added by its name).
 */
export function generatorKinds(kinds: Iterable<Kind>): Kind[] {
    const swaps = (kind: Kind) => {
        const generator = generatorOf(kind);
        return Boolean(generator?.prompt) && generator?.holds === 'picture' && (!kind.comfyui || Boolean(kind.comfyui.file));
    };
    return [...kinds]
        .filter(swaps)
        .sort((a, b) => generatorName(a).localeCompare(generatorName(b)) || a.id.localeCompare(b.id));
}

// ---- where a picture comes from --------------------------------------------------

/**
 * The nodes whose edits reach a picture, each with the inputs of it that do:
 * null for all of them (a node upstream), or the few named (a group whose
 * inputs lead to it inside, of which only those count).
 */
export type Feeders = Map<string, ReadonlySet<string> | null>;

/** Whether an edit of `port` on `node` (null: the node as a whole) reaches what `feeders` feed. */
function feeds(feeders: Feeders, node: string, port: string | null): boolean {
    const ports = feeders.get(node);
    return ports !== undefined && (ports === null || port === null || ports.has(port));
}

/**
 * Every node whose inputs reach those of `start`, near or far, through the
 * patch's wires: a node by name counts with all its inputs, a {@link Feeders}
 * with only the inputs it names.
 */
export function upstreamOf(patch: CoreDoc, start: string | Feeders): Feeders {
    const found: Feeders = typeof start === 'string' ? new Map([[start, null]]) : new Map(start);
    const todo = [...found.keys()];
    while (todo.length) {
        const at = todo.pop()!;
        for (const [to, from] of patch.wires) {
            const [node, port] = splitRef(to);
            if (node !== at || !feeds(found, node, port)) continue;
            const source = splitRef(from)[0];
            if (found.get(source) !== null) {
                found.set(source, null);
                todo.push(source);
            }
        }
    }
    return found;
}

/** A level a picture's node is in or inside of: the kind whose inside it is (null: the patch itself), and the nodes there whose edits reach the picture. */
export interface PictureLevel {
    kind: string | null;
    feeders: Feeders;
}

/**
 * Where the edits that reach the picture of `node` are made. `node` is a
 * node's id on the canvas: `g/gen` is `gen` inside the node `g`. Its own
 * level comes first (edits of it there come as `inside <kind>` lines), then
 * each level around it that leads into it, through the inputs of the group
 * that lead to it inside. Nothing when an inside on the way is not read.
 */
export function pictureLevels(patch: CoreDoc, kinds: ReadonlyMap<string, Kind>, insides: ReadonlyMap<string, { patch: CoreDoc }>, node: string): PictureLevel[] {
    const names = node.split('/');
    const docs: Array<{ kind: string | null; patch: CoreDoc }> = [{ kind: null, patch }];
    for (const name of names.slice(0, -1)) {
        const kind = docs[docs.length - 1]!.patch.nodes.get(name)?.kind;
        const inside = kind === undefined ? undefined : insides.get(kind);
        if (!kind || !inside) return [];
        docs.push({ kind, patch: inside.patch });
    }
    const levels: PictureLevel[] = [];
    let start: Feeders = new Map([[names[names.length - 1]!, null]]);
    for (let at = docs.length - 1; at >= 0; at--) {
        const level = docs[at]!;
        const feeders = upstreamOf(level.patch, start);
        levels.push({ kind: level.kind, feeders });
        if (level.kind === null) break;
        // The group's inputs that lead to a node that feeds it, inside.
        const leading = (kinds.get(level.kind)?.in ?? []).filter((port) => refsFeed(feeders, port.inside ?? [])).map((port) => port.name);
        if (!leading.length) break;
        start = new Map([[names[at - 1]!, new Set(leading)]]);
    }
    return levels;
}

function refsFeed(feeders: Feeders, refs: readonly string[]): boolean {
    return refs.some((ref) => {
        const dot = ref.lastIndexOf('.');
        return dot > 0 && feeds(feeders, ref.slice(0, dot), ref.slice(dot + 1));
    });
}

/** Whether an op told at a level (`kind` null for the patch, else the kind whose inside it changed) reaches the picture. */
export function opReaches(levels: readonly PictureLevel[], kind: string | null, op: { op: string; id?: string; ref?: string; to?: string }): boolean {
    const about = nodeOfOp(op);
    if (!about) return false;
    const ref = op.id ? undefined : (op.ref ?? op.to);
    const port = ref ? ref.slice(ref.lastIndexOf('.') + 1) : null;
    return levels.some((level) => level.kind === kind && feeds(level.feeders, about, port));
}

/**
 * Whether a line told of a kind's inside (`inside <kind> <line>`) reaches the
 * picture: an op inside, or an input of the group put in place or taken away
 * that leads to a node that feeds it. `kinds` as they were when it was told.
 */
export function insideReaches(levels: readonly PictureLevel[], kinds: ReadonlyMap<string, Kind>, kind: string, line: string): boolean {
    const level = levels.find((l) => l.kind === kind);
    if (!level || line.startsWith('layout ')) return false;
    if (line.startsWith('in ')) {
        const arrow = line.lastIndexOf(' -> ');
        return arrow >= 0 && refsFeed(level.feeders, line.slice(arrow + 4).trim().split(/\s+/));
    }
    const removed = /^remove in (\S+)$/.exec(line);
    if (removed) return refsFeed(level.feeders, kinds.get(kind)?.in.find((port) => port.name === removed[1])?.inside ?? []);
    if (/^(out|remove) /.test(line)) return false;
    let op: CoreOp | null = null;
    try {
        op = parseOp(line);
    } catch {
        return false;
    }
    return op !== null && opReaches(levels, kind, op as { op: string; id?: string; ref?: string; to?: string });
}

/** The node an op is about (`set gen.prompt ...` is about `gen`), or null. */
export function nodeOfOp(op: { op: string; id?: string; ref?: string; to?: string }): string | null {
    if (op.id) return op.id;
    const ref = op.ref ?? op.to;
    if (!ref) return null;
    try {
        return splitRef(ref)[0];
    } catch {
        return null;
    }
}

/** Whether a node's card says its failures itself, so a toast need not (`CoreStatusHost`). */
const SAYS_ITS_FAILURES = new Map<string, number>();

/** A card on screen that says its node's failures: call the returned function when it leaves. */
export function claimFailures(node: string): () => void {
    SAYS_ITS_FAILURES.set(node, (SAYS_ITS_FAILURES.get(node) ?? 0) + 1);
    return () => {
        const left = (SAYS_ITS_FAILURES.get(node) ?? 1) - 1;
        if (left > 0) SAYS_ITS_FAILURES.set(node, left);
        else SAYS_ITS_FAILURES.delete(node);
    };
}

/** The nodes whose card is swapping their generator now: the card says a refusal of it itself. */
const SWAPPING = new Set<string>();

/** Note that a card swaps a node's kind until the returned function is called. */
export function claimSwap(node: string): () => void {
    SWAPPING.add(node);
    return () => SWAPPING.delete(node);
}

/** Whether a card is swapping a node's kind now (`CoreStatusHost` then shows no toast for its refusal). */
export function swapping(node: string | undefined): boolean {
    return node !== undefined && SWAPPING.has(node);
}

/** Whether a card on screen says a node's failures. */
export function failuresClaimed(node: string | undefined): boolean {
    return node !== undefined && SAYS_ITS_FAILURES.has(node);
}

// ---- Allow, from the app ---------------------------------------------------------

/**
 * **Allow in the app.** A worker kind runs a program on this computer, so the
 * engine runs it only once the person allowed it. In the desktop app the page
 * asks the app (`core_allow_worker`), which shows the system's own dialog,
 * built from `oj grant --show --json`, and writes the grant on a yes: the
 * page names only the kind and the patch its engine serves, and can neither
 * draw nor answer that dialog (`src-tauri/src/core_engine/allow.rs`).
 * Elsewhere (a browser tab, the page's own engine) this is null, and the card
 * offers the `oj grant` command to copy instead. It resolves to what came of
 * it: `'yes'`, the person said yes to that dialog; `'already'`, allowed
 * before any dialog (a terminal, another window), so no yes was given here;
 * `'no'`. The engine then says `allowed <kind>` and the kinds are read again.
 * It rejects with the reason when allowing failed (a changed version, the
 * locked trust mode, the engine gone).
 */
export type AllowSaid = 'yes' | 'already' | 'no';
export type AllowWorker = (kind: string, patch: string) => Promise<AllowSaid>;

let allowWorker: AllowWorker | null = null;

/** Give the card a way to allow a worker from the app (the desktop app, once the core can record it), or take it away. */
export function setAllowWorker(allow: AllowWorker | null): void {
    allowWorker = allow;
}

/** The way to allow a worker from the app, or null when only the command can. */
export function allowWorkerFromApp(): AllowWorker | null {
    return allowWorker;
}
