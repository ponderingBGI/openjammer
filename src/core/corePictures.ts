/**
 * Pictures on the core, for the React app: reading what a picture output
 * holds (`pixels <node.port> <side>`, `core/README.md`), and what the Picture
 * card needs to know about a kind that makes pictures from words.
 *
 * A **generator** is any kind with a text input `prompt` and a picture output
 * `picture` (the contract in plan section 1). It may have `shape`, `take`,
 * `image` .. `image4` and `said`; a kind with `width` and `height` instead of
 * `shape` gets its sizes from the same three shapes. Nothing here knows a
 * generator by name except {@link familyOf}, which only names and draws it.
 *
 * Pure: no React, no session. The feed that keeps a picture fresh is
 * `corePictureFeed.ts`.
 */

import { HINTS } from '../hints';
import type { CoreDoc, Kind, KindPort } from './protocol';
import { splitRef } from './protocol';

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
    prompt: KindPort;
    picture: KindPort;
    shape?: KindPort;
    take?: KindPort;
    /** What Make bumps when the prompt is unchanged: `take`, else a `seed` (the plan: "take is the seed, where there is one"). */
    again?: KindPort;
    width?: KindPort;
    height?: KindPort;
    said?: KindPort;
    /** The reference picture inputs, `image` first. */
    images: KindPort[];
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
    const input = (name: string) => kind.in.find((port) => port.name === name);
    const prompt = input('prompt');
    const picture = kind.out.find((port) => port.name === 'picture');
    if (!isText(prompt) || !isPicture(picture)) return null;
    const shape = isText(input('shape')) ? input('shape') : undefined;
    const take = isNumber(input('take')) ? input('take') : undefined;
    const seed = isNumber(input('seed')) ? input('seed') : undefined;
    const width = !shape && isNumber(input('width')) && isNumber(input('height')) ? input('width') : undefined;
    const height = width ? input('height') : undefined;
    const said = kind.out.find((port) => port.name === 'said' && isText(port));
    const images = kind.in.filter((port) => /^image\d*$/.test(port.name) && isPicture(port));
    const again = take ?? seed;
    const drawn = new Set([prompt!.name, ...(shape ? [shape.name] : []), ...(again ? [again.name] : []), ...(width && height ? [width.name, height.name] : [])]);
    return {
        prompt: prompt!, picture: picture!, shape, take, again, width, height, said, images,
        job: kind.clock === 'job', drawn,
    };
}

/**
 * Whether the card shows an input's socket when nothing is wired to it: only
 * the reference pictures, so a picture can always be wired in (and, next,
 * dropped). Everything else the card sets, or keeps under More.
 */
export function generatorShowsInput(generator: Generator, input: string): boolean {
    return generator.images.some((port) => port.name === input);
}

/** The inputs a generator keeps under More: all it has but those the card draws and the pictures. */
export function moreInputs(kind: Kind, generator: Generator): KindPort[] {
    return kind.in.filter((port) => !generator.drawn.has(port.name) && !generator.images.includes(port) && port.flow === 'value');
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

export type FailureKind = 'grant' | 'signin' | 'limit' | 'failed';

/** What the pill says for each failure: two or three words. */
export const FAILURE_WORDS: Readonly<Record<FailureKind, string>> = {
    grant: 'Not allowed yet',
    signin: 'Not signed in',
    limit: 'Limit reached',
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
export function outsideOf(kind: Pick<Kind, 'sends' | 'costs'>): string | null {
    const sends = (kind.sends ?? []).map(serviceName);
    const parts: string[] = [];
    if (sends.length) parts.push(HINTS.pictureSends.hint.replace('{service}', sends.join(' and ')));
    if (kind.costs) parts.push(HINTS.pictureCosts.hint);
    return parts.length ? parts.join(' ') : null;
}

/** Every generator kind the engine has, the given one first, then by family name. */
export function generatorKinds(kinds: Iterable<Kind>): Kind[] {
    return [...kinds]
        .filter((kind) => generatorOf(kind) !== null)
        .sort((a, b) => familyOf(a.id).name.localeCompare(familyOf(b.id).name) || a.id.localeCompare(b.id));
}

// ---- where a picture comes from --------------------------------------------------

/** Every node a node's inputs come from, near or far, through the patch's wires. */
export function upstreamOf(patch: CoreDoc, node: string): Set<string> {
    const found = new Set<string>([node]);
    const todo = [node];
    while (todo.length) {
        const at = todo.pop()!;
        for (const [to, from] of patch.wires) {
            if (splitRef(to)[0] !== at) continue;
            const source = splitRef(from)[0];
            if (!found.has(source)) {
                found.add(source);
                todo.push(source);
            }
        }
    }
    return found;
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

// ---- Allow, from the app (a later step) -------------------------------------------

/**
 * **The seam for Allow in the app.** Today only `oj grant` in a terminal
 * allows a worker, so a generator that is not allowed shows the command and
 * Copy. Plan section 3 (step 3) gives the core a request that records the
 * person's yes from the desktop app, outside the page: once it exists, the
 * desktop app sets this, and the card shows an Allow button that calls it
 * instead of the command. It resolves to whether the kind is now allowed.
 */
export type AllowWorker = (kind: string) => Promise<boolean>;

let allowWorker: AllowWorker | null = null;

/** Give the card a way to allow a worker from the app (the desktop app, once the core can record it), or take it away. */
export function setAllowWorker(allow: AllowWorker | null): void {
    allowWorker = allow;
}

/** The way to allow a worker from the app, or null when only the command can. */
export function allowWorkerFromApp(): AllowWorker | null {
    return allowWorker;
}
