/**
 * Reference pictures and takes for the Picture card, as patch lines. Pure: no
 * React, no session; the flows that ask the engine are `corePhotos.ts`.
 *
 * **Reference slots.** A generator's picture inputs (`image` .. `image4`) are
 * drawn as one row of small slots: the filled ones in port order, then one
 * empty slot (the first free input) until all are used. A photo dropped or
 * pasted on the card becomes a real `picture.file` node on the canvas, to the
 * left of the card, wired into the free input. A node the card made is named
 * after it (`<gen>_ref`, `<gen>_ref2`): taking its slot away deletes it too,
 * when nothing else reads it.
 *
 * **Takes.** `results <node>` lists what a node made, newest first, with the
 * inputs each came from (`core/docs/service.md`, "A node's earlier results"). Going
 * back to one sets those inputs again: a text, a number, a shape as written;
 * a picture input that a `picture.file` gave (`via.<port>=<node>.file:blob:<hash>`)
 * by setting that node's file, or by a new `picture.file` when it is gone.
 * The engine then answers from what it kept, and no job runs.
 */

import type { CoreModel } from './projection';
import { deleteLines, freeName, nodeSize, positionOf, emptyOverlay } from './projection';
import type { Position } from '../engine/types';
import type { Generator } from './corePictures';
import type { Kind, KindPort } from './protocol';
import { formatNumber, splitRef, unquoteText, words } from './protocol';

/** The host kind that reads a PNG or JPEG kept beside the patch. */
export const PHOTO_KIND = 'picture.file';

/** The input of a `picture.file` that names its file, and its outputs. */
export const PHOTO_FILE = 'file';
export const PHOTO_PICTURE = 'picture';
export const PHOTO_SAID = 'said';

// ---- slots ---------------------------------------------------------------------------

/**
 * One slot of the row: the picture input it is, and what is wired into it
 * (`node.port` at the card's level), or null. `outside`: a port of the group
 * the card is in feeds it, and `from` is then the store ref of what is wired
 * into that port (`g/photo.picture` one level up), or null when nothing is.
 */
export interface ReferenceSlot {
    port: string;
    from: string | null;
    outside?: true;
}

/**
 * The row of slots a generator shows: the inputs wired, in port order, then
 * the first free one (`free`), or none when all are used. `driven` is what a
 * wire drives, by input (`CORE_DRIVEN_KEY`).
 */
export function referenceSlots(
    generator: Pick<Generator, 'images'>,
    driven: Readonly<Record<string, string>>,
    outside: ReadonlyMap<string, string | null> = new Map(),
): { filled: ReferenceSlot[]; free: string | null } {
    const filled = generator.images.flatMap((port): ReferenceSlot[] => {
        if (driven[port.name]) return [{ port: port.name, from: driven[port.name]! }];
        return outside.has(port.name) ? [{ port: port.name, from: outside.get(port.name) ?? null, outside: true }] : [];
    });
    const free = generator.images.find((port) => !driven[port.name] && !outside.has(port.name))?.name ?? null;
    return { filled, free };
}

/**
 * The first picture input of a generator that no wire leads to, in the patch
 * as it is now, nor a port of the group it is in (`fed`); null when all are used.
 */
export function freeImageInput(model: CoreModel, gen: string, generator: Pick<Generator, 'images'>, fed: ReadonlySet<string> = new Set()): string | null {
    return generator.images.find((port) => !model.patch.wires.has(`${gen}.${port.name}`) && !fed.has(port.name))?.name ?? null;
}

/** The base of the names of the photo nodes a card makes for a generator. */
const refBase = (gen: string) => `${gen}_ref`;

/** Whether a node is a photo the card of `gen` made (`gen_ref`, `gen_ref2`, ...). */
export function madeByCard(model: CoreModel, gen: string, id: string): boolean {
    const base = refBase(gen);
    return model.patch.nodes.get(id)?.kind === PHOTO_KIND && (id === base || new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\d+$`).test(id));
}

/** The gap between a photo the card made and the card, and between two such photos. */
const GAP_X = 60;
const GAP_Y = 16;

/**
 * Where a new photo for `gen` goes: to the left of the card, at its top, or
 * under the photos already there, never on another card. `at` reads where a
 * node is drawn (the canvas's own positions, for nodes the page laid out).
 */
export function referencePlace(model: CoreModel, gen: string, at: (id: string) => Position | undefined = (id) => positionOf(model, emptyOverlay(), id)): Position {
    const card = at(gen) ?? { x: 0, y: 0 };
    const size = nodeSize(model, PHOTO_KIND);
    const x = card.x - size.width - GAP_X;
    const boxes = [...model.patch.nodes.keys()].filter((id) => id !== gen).map((id) => {
        const p = at(id) ?? { x: 0, y: 0 };
        const s = nodeSize(model, model.patch.nodes.get(id)!.kind, id);
        return { x: p.x, y: p.y, w: s.width, h: s.height };
    });
    const hits = (y: number) => boxes.find((b) => x < b.x + b.w + GAP_Y && b.x < x + size.width + GAP_Y && y < b.y + b.h + GAP_Y && b.y < y + size.height + GAP_Y);
    let y = card.y;
    // Down past whatever is there, at most a hundred steps (a crowded paper still gets a place).
    for (let step = 0; step < 100; step++) {
        const hit = hits(y);
        if (!hit) break;
        y = hit.y + hit.h + GAP_Y;
    }
    return { x: Math.round(x), y: Math.round(y) };
}

/**
 * The lines that make a photo node for a generator: the node, reading
 * `constant` (`blob:<hash>:<name>`), and its place. Wired in a second step
 * once its picture is read (`corePhotos.ts`).
 */
export function photoNodeLines(model: CoreModel, claimed: ReadonlySet<string>, gen: string, constant: string, place: Position): { id: string; lines: string[] } {
    const id = freeName(model, refBase(gen), claimed);
    return { id, lines: [`node ${id} ${PHOTO_KIND} ${PHOTO_FILE}=${constant}`, `layout node ${id} place x=${Math.round(place.x)} y=${Math.round(place.y)}`] };
}

/** Wire a node's picture into a generator's input, replacing what was there. */
export function wireLines(model: CoreModel, from: string, to: string): string[] {
    return [...(model.patch.wires.has(to) ? [`unwire ${to}`] : []), `wire ${from} -> ${to}`];
}

/**
 * The lines that take a slot away: the wire into it, and the photo behind it
 * when it is one the card made and this slot is all it is for. A name alone
 * proves neither (a patch may hold a `gen_ref` someone made), so the photo
 * goes only when all of these hold: it is a `picture.file` named as the card
 * names its photos; this slot is the only thing that reads it (no other
 * wire, and no output of the group it is in leads from it: `leads`, the
 * nodes the group's outputs come from); nothing is wired into it; and it
 * stands where the card puts its photos, in the column left of the card at
 * or below its top (`at`, where a node is drawn). Else only the wire goes.
 */
export function removeReferenceLines(
    model: CoreModel,
    gen: string,
    port: string,
    leads: ReadonlySet<string> = new Set(),
    at: (id: string) => Position | undefined = (id) => positionOf(model, emptyOverlay(), id),
): string[] {
    const to = `${gen}.${port}`;
    const from = model.patch.wires.get(to);
    if (!from) return [];
    const source = splitRef(from)[0];
    const readers = [...model.patch.wires.values()].filter((wire) => splitRef(wire)[0] === source).length;
    const fedInto = [...model.patch.wires.keys()].some((input) => splitRef(input)[0] === source);
    if (madeByCard(model, gen, source) && readers === 1 && !leads.has(source) && !fedInto && standsBeside(model, gen, source, at)) return deleteLines(model, [source]);
    return [`unwire ${to}`];
}

/** Whether a photo stands where the card of `gen` puts the photos it makes: its column, at or below the card's top. */
function standsBeside(model: CoreModel, gen: string, photo: string, at: (id: string) => Position | undefined): boolean {
    const card = at(gen);
    const place = at(photo);
    if (!card || !place) return false;
    const column = card.x - nodeSize(model, PHOTO_KIND).width - GAP_X;
    return Math.abs(place.x - Math.round(column)) <= 1 && place.y >= card.y - 1;
}

// ---- files ---------------------------------------------------------------------------

/** What becomes a `picture.file`: what it reads, and what `asStill` makes a PNG of. */
const PHOTO_TYPES = /^image\/(png|p?jpeg|webp|avif|gif|bmp|hei[cf])$/;
const PHOTO_ENDINGS = /\.(png|jpe?g|webp|avif|gif|bmp|hei[cf])$/i;

/** The same for a file picker. */
export const PHOTO_ACCEPT = '.png,.jpg,.jpeg,.webp,.avif,.gif,.bmp,.heic,.heif';

/** Whether a file is such a photo (by its type, or its name when the type is not said). */
export function isPhotoFile(file: Pick<File, 'type' | 'name'>): boolean {
    return PHOTO_TYPES.test(file.type) || (!file.type && PHOTO_ENDINGS.test(file.name));
}

/** The photos among some files, or among what a drag or a paste carries. */
export function photoFiles(files: Iterable<File> | ArrayLike<File> | null | undefined): File[] {
    return files ? Array.from(files as ArrayLike<File>).filter(isPhotoFile) : [];
}

/** The name a pasted picture gets (a paste has none, or `image.png`). */
export function photoName(file: Pick<File, 'name' | 'type'>): string {
    if (file.name && file.name !== 'image.png') return file.name;
    return file.type === 'image/jpeg' ? 'pasted.jpg' : 'pasted.png';
}

// ---- takes -------------------------------------------------------------------------------

/** A picture input that a `picture.file` gave: the node and the file it read. */
export interface Via {
    node: string;
    hash: string;
}

/** One earlier result of a node, as `results` says it. */
export interface Take {
    node: string;
    key: string;
    /** Unix seconds. */
    at: number;
    kind: string;
    /** Each input as written in the line: a text quoted, a number, a picture as `picture:<hash>:<w>x<h>` or `picture:-`. */
    inputs: Map<string, string>;
    outputs: Map<string, string>;
    via: Map<string, Via>;
    /** The hash of the picture it made, for `pixels <hash>` and `results keep`; null when it made none. */
    picture: string | null;
    /** The hash of the first video, sound or other file it made; null when it made none. */
    file: string | null;
}

/** Read the rest of a `result` line (after `result `); null when it does not add up. */
export function parseTake(rest: string): Take | null {
    const [node, key, ...more] = words(rest.trim());
    if (!node || !key) return null;
    const take: Take = { node, key, at: 0, kind: '', inputs: new Map(), outputs: new Map(), via: new Map(), picture: null, file: null };
    for (const word of more) {
        const eq = word.indexOf('=');
        if (eq <= 0) continue;
        const name = word.slice(0, eq);
        const value = word.slice(eq + 1);
        if (name === 'at') take.at = Number(value) || 0;
        else if (name === 'kind') take.kind = value;
        else if (name.startsWith('in.')) take.inputs.set(name.slice(3), value);
        else if (name.startsWith('out.')) take.outputs.set(name.slice(4), value);
        else if (name.startsWith('via.')) {
            const found = /^(.+)\.file:blob:([0-9a-f]{64})$/.exec(value);
            if (found) take.via.set(name.slice(4), { node: found[1]!, hash: found[2]! });
        }
    }
    const first = (what: RegExp) => [take.outputs.get('picture') ?? '', ...take.outputs.values()].flatMap((value) => what.exec(value)?.[1] ?? [])[0] ?? null;
    take.picture = first(/^picture:([0-9a-f]{64}):\d+x\d+$/);
    take.file = first(/^bytes:([0-9a-f]{64}):\d+$/);
    return take;
}

/** The takes of a `results` answer, newest first (the engine's order), that made a picture or a file. */
export function takesOf(lines: ReadonlyArray<{ head: string; rest: string }>): Take[] {
    return lines.filter((line) => line.head === 'result').map((line) => parseTake(line.rest)).filter((take): take is Take => take !== null && (take.picture !== null || take.file !== null));
}

/**
 * The take Make asks for when the words and shape are the same: one past the
 * node's own and every take it made before (a take already made would be
 * answered from what was kept, and make no new picture), back to the least
 * past the most the port takes.
 */
export function nextTake(now: number, takes: readonly Take[], port: { name: string; min?: number; max?: number }): number {
    const used = takes.map((take) => Number(take.inputs.get(port.name))).filter((value) => Number.isFinite(value));
    const next = Math.floor(Math.max(now, ...used)) + 1;
    return next > (port.max ?? Infinity) ? (port.min ?? 0) : next;
}

/** The words a take was made from, as the field shows them. */
export function takeWords(take: Take, port = 'prompt'): string {
    const written = take.inputs.get(port);
    return written ? unquoteText(written) : '';
}

/** Whether two values written as in a patch say the same: numbers by value, texts by their words. */
function same(a: string | undefined, b: string | undefined): boolean {
    if (a === b) return true;
    if (a === undefined || b === undefined) return false;
    const [x, y] = [Number(a), Number(b)];
    if (a.trim() !== '' && b.trim() !== '' && Number.isFinite(x) && Number.isFinite(y)) return x === y;
    return unquoteText(a) === unquoteText(b);
}

/** A port's default as a patch writes it, or undefined when it has none to write. */
export function writtenDefault(spec: Pick<KindPort, 'default' | 'type'> | undefined): string | undefined {
    if (!spec || spec.default === undefined || spec.default === null) return undefined;
    if (typeof spec.default === 'number') return formatNumber(spec.default);
    if (typeof spec.default === 'string') return spec.type === 'text' ? `"${spec.default}"` : spec.default;
    return undefined;
}

/** What an input of a node holds as written: its constant, else its kind's default. */
function heldValue(model: CoreModel, node: string, kind: Kind | undefined, port: string): string | undefined {
    const set = model.patch.nodes.get(node)?.sets.get(port);
    if (set !== undefined) return set;
    return writtenDefault(kind?.in.find((p) => p.name === port));
}

const blobOf = (constant: string | undefined) => /^blob:([0-9a-f]{64})/.exec(constant ?? '')?.[1] ?? null;

/**
 * A take as seen from the level its node is at (`holder`: the group the
 * node is inside, or null). The engine names a `via` node from the top of
 * the patch (`g/photo` for a photo inside `g`): one at the node's own level
 * becomes its local id (`photo`), which going back sets; one at any other
 * level is marked as not set from here by a leading `/` (`/photo`, `/h/x`).
 */
export function localTake(take: Take, holder: string | null): Take {
    if (holder === null) return take;
    const via = new Map<string, Via>();
    for (const [port, one] of take.via) {
        const rest = one.node.startsWith(`${holder}/`) ? one.node.slice(holder.length + 1) : null;
        via.set(port, { ...one, node: rest !== null && !rest.includes('/') ? rest : `/${one.node}` });
    }
    return { ...take, via };
}

/** Whether a `via` names a photo at the node's own level (after `localTake`): one going back can set. */
const ownVia = (via: Via | undefined): via is Via => Boolean(via && !via.node.includes('/'));

/**
 * Why going back to a take would make a new picture rather than bring the
 * kept one, or null when it would not: `photo`, a photo it was made from is
 * no longer beside the patch; `changed`, an input going back cannot set
 * holds something else now than the take was made from (or cannot be known
 * exactly), or the node is of another kind now.
 */
export type TakeGone = 'photo' | 'changed' | null;

/**
 * Whether every file going back would set is still beside the patch (`here`:
 * the hashes `blobs` lists as here or shared): a photo the take was made from
 * at the node's own level, and a `bytes` input set back from its blob. A
 * `via` at another level is not set from here: `fixedInputs` compares it.
 */
export function takeGone(take: Take, here: ReadonlySet<string>, kind?: Kind): TakeGone {
    for (const via of take.via.values()) {
        if (!ownVia(via)) continue;
        if (!here.has(via.hash)) return 'photo';
    }
    for (const port of kind?.in ?? []) {
        const bytes = port.type === 'bytes' ? /^bytes:([0-9a-f]{64}):\d+$/.exec(take.inputs.get(port.name) ?? '') : null;
        if (bytes && !here.has(bytes[1]!)) return 'photo';
    }
    return null;
}

/**
 * Where an input of a node inside a group gets what it holds from, through
 * the group's ports, as far up as they lead: the output wired into the
 * outermost port that leads to it (`wire`, a store ref), or a value set on
 * a group (or its port's default; the outermost one wins, as the engine
 * puts it in), or `none`: nothing feeds the port (a picture is then empty,
 * a value is the node's own), or `unknown`: a level on the way not read yet.
 */
export type OutsideSource = { wire: string } | { value: string } | { none: true } | { unknown: true };

/** An exact identity to read of an output now: its hash (`hash <ref>`) or its value (`watch <ref>`). */
export interface NowRead {
    ref: string;
    how: 'hash' | 'value';
}

/** Where an input going back cannot set gets what it holds now. */
type FixedSource = { out: NowRead } | { value: string } | { empty: true } | { unknown: true };

/** An input of a take that going back cannot set, what the take was made from (`was`, as the line writes it), and where it gets its value now. */
interface FixedInput {
    port: string;
    type: string;
    was: string;
    source: FixedSource;
}

const HASHED = /^(\w+):([0-9a-f]{64}):\d+(x\d+)?$/;
/** A take's value that names bytes by their hash (`picture:<hash>:<w>x<h>`, `bytes:<hash>:<n>`, a long `text:<hash>:<n>`), or `-` for none. */
const hashOfWas = (was: string): string | null => (/^\w+:-$/.test(was) ? '-' : HASHED.exec(was)?.[2] ?? null);

/** What to read of an output for a take's input: a hash for bytes and pictures and a long text, the value otherwise. */
const readOf = (ref: string, type: string, was: string): NowRead => ({ ref, how: type === 'picture' || type === 'bytes' || HASHED.test(was) ? 'hash' : 'value' });

/**
 * The inputs of a take that going back cannot set, with where each gets its
 * value now: an input a wire drives (another generator's picture, a wired
 * text or number), a picture no photo at the node's own level gave, an
 * input a port of the group the node is in feeds (`outside`), and a long
 * text the line holds only by its hash. Going back costs nothing only when
 * each holds now exactly what the take was made from (`judgeTake`).
 * `holder` is the node's level, for the store refs of what is wired.
 */
export function fixedInputs(
    take: Take,
    model: CoreModel,
    gen: string,
    kind: Kind | undefined,
    holder: string | null = null,
    outside: ReadonlyMap<string, OutsideSource> = new Map(),
): FixedInput[] {
    const fixed: FixedInput[] = [];
    const at = (ref: string) => (holder ? `${holder}/${ref}` : ref);
    for (const [port, was] of take.inputs) {
        const spec = kind?.in.find((p) => p.name === port);
        if (!spec) continue;
        const blobby = spec.type === 'picture' || spec.type === 'bytes';
        const from = outside.get(port);
        if (from && ('wire' in from || 'value' in from || 'unknown' in from || blobby)) {
            const source: FixedSource = 'wire' in from ? { out: readOf(from.wire, spec.type, was) } : 'value' in from ? { value: from.value } : 'unknown' in from ? { unknown: true } : { empty: true };
            fixed.push({ port, type: spec.type, was, source });
            continue;
        }
        const wired = model.patch.wires.get(`${gen}.${port}`);
        if (spec.type === 'picture') {
            // A photo at this level, or a reference the take was made without: going back sets it.
            if (ownVia(take.via.get(port)) || was === 'picture:-') continue;
            fixed.push({ port, type: spec.type, was, source: wired ? { out: readOf(at(wired), spec.type, was) } : { empty: true } });
            continue;
        }
        if (wired) {
            fixed.push({ port, type: spec.type, was, source: { out: readOf(at(wired), spec.type, was) } });
            continue;
        }
        // A long text the line names by its hash only: it cannot be written back, nor compared here.
        if (spec.type !== 'bytes' && HASHED.test(was)) fixed.push({ port, type: spec.type, was, source: { unknown: true } });
    }
    return fixed;
}

/** A number as an input of `spec` reads it: held to its range, as the engine clamps a value before the kind sees it. */
function clamped(value: string, spec: { min?: number; max?: number } | undefined): string {
    const n = Number(value);
    if (value.trim() === '' || !Number.isFinite(n) || !spec) return value;
    const held = Math.min(spec.max ?? Infinity, Math.max(spec.min ?? -Infinity, n));
    return held === n ? value : String(held);
}

/**
 * Whether going back to a take costs nothing, from what was read now:
 * `now` holds, by `how:ref`, the hash (`-` for none) or the value an output
 * holds; a read missing (refused, an engine that cannot say) is not known,
 * and the take is `changed` rather than guessed. Null: the kept result
 * answers.
 */
export function judgeTake(take: Take, kind: Kind | undefined, fixed: readonly FixedInput[], now: ReadonlyMap<string, string | null>, here: ReadonlySet<string>): TakeGone {
    if (kind && take.kind && take.kind !== kind.id) return 'changed';
    const gone = takeGone(take, here, kind);
    if (gone) return gone;
    for (const input of fixed) {
        const { source, was } = input;
        if ('unknown' in source) return 'changed';
        if ('empty' in source) {
            if (!/^\w+:-$/.test(was)) return 'changed';
            continue;
        }
        if ('value' in source) {
            if (hashOfWas(was) !== null || !same(was, source.value)) return 'changed';
            continue;
        }
        const read = now.get(`${source.out.how}:${source.out.ref}`);
        if (read === undefined || read === null) return 'changed';
        if (source.out.how === 'hash') {
            if (hashOfWas(was) !== read) return 'changed';
            continue;
        }
        const spec = kind?.in.find((p) => p.name === input.port);
        if (!same(was, input.type === 'number' ? clamped(read, spec) : read)) return 'changed';
    }
    return null;
}

/**
 * Whether a node holds now what a take was made from, as far as the patch
 * says: going back would ask for nothing. What going back cannot set is
 * `judgeTake`'s (a take it finds `changed` is not the one shown). The newest
 * such take is the one shown, ringed in the strip.
 */
export function takeIsCurrent(take: Take, model: CoreModel, gen: string, kind: Kind | undefined, fed: ReadonlySet<string> = new Set()): boolean {
    if (kind && take.kind && take.kind !== kind.id) return false;
    return goBackLines(take, model, new Set(), gen, kind, new Map(), () => ({ x: 0, y: 0 }), fed).length === 0;
}

/**
 * The lines that go back to a take, as one edit: each input set to what it
 * was, and for each picture input a `picture.file` gave, that node's file
 * (checked to be a `picture.file` at the top of the patch), or a new photo
 * node wired in its place when it is gone. A picture input the take was made
 * without, that a wire fills now, is let go. Null when nothing changes.
 *
 * `names` gives the name a photo's file is known by (`blobs`), for the
 * constant to read well; `place` where a new photo node goes; `fed` the
 * inputs a port of the group the card is in feeds, left alone; `leads` the
 * nodes an output of that group leads from, read outside it (a photo one
 * leads from keeps its file, as one another wire reads does). The take is
 * seen from the node's level (`localTake`). What it cannot set is checked
 * before (`fixedInputs`, `judgeTake`).
 */
export function goBackLines(
    take: Take,
    model: CoreModel,
    claimed: ReadonlySet<string>,
    gen: string,
    kind: Kind | undefined,
    names: ReadonlyMap<string, string> = new Map(),
    place: (n: number) => Position = (n) => {
        const first = referencePlace(model, gen);
        return { x: first.x, y: first.y + n * (nodeSize(model, PHOTO_KIND).height + GAP_Y) };
    },
    fed: ReadonlySet<string> = new Set(),
    leads: ReadonlySet<string> = new Set(),
): string[] {
    const lines: string[] = [];
    const made = new Set(claimed);
    const fileConstant = (hash: string) => (names.get(hash) ? `blob:${hash}:${names.get(hash)}` : `blob:${hash}`);
    let fresh = 0;
    for (const [port, value] of take.inputs) {
        const spec = kind?.in.find((p) => p.name === port);
        if (!spec) continue;
        const to = `${gen}.${port}`;
        const wired = model.patch.wires.get(to);
        // Fed by a port of the group the card is in: what feeds it is outside, not set from here.
        if (fed.has(port)) continue;
        if (spec.type === 'picture') {
            const via = take.via.get(port);
            if (via) {
                // A node at another level is not set from here (`localTake`).
                if (!ownVia(via)) continue;
                // Wired already from a photo holding that file (going back made a new one): nothing to change.
                const [wiredNode, wiredPort] = wired ? splitRef(wired) : [null, null];
                const wiredPhoto = wiredNode ? model.patch.nodes.get(wiredNode) : undefined;
                if (wiredPort === PHOTO_PICTURE && wiredPhoto?.kind === PHOTO_KIND && blobOf(wiredPhoto.sets.get(PHOTO_FILE)) === via.hash) continue;
                const node = model.patch.nodes.get(via.node);
                // A photo something else reads too keeps its file: another card's reference, or what an output of the group shows, is not changed from here.
                const sharedElsewhere = leads.has(via.node) || [...model.patch.wires].some(([input, source]) => input !== to && splitRef(source)[0] === via.node);
                const keepsFile = blobOf(node?.sets.get(PHOTO_FILE)) === via.hash;
                if (node?.kind === PHOTO_KIND && (keepsFile || !sharedElsewhere)) {
                    if (blobOf(node.sets.get(PHOTO_FILE)) !== via.hash) lines.push(`set ${via.node}.${PHOTO_FILE} ${fileConstant(via.hash)}`);
                    if (wired !== `${via.node}.${PHOTO_PICTURE}`) lines.push(...wireLines(model, `${via.node}.${PHOTO_PICTURE}`, to));
                } else {
                    // Gone, no longer a photo, or read elsewhere too: a new one, wired where it was.
                    const id = freeName(model, refBase(gen), made);
                    made.add(id);
                    const at = place(fresh++);
                    lines.push(`node ${id} ${PHOTO_KIND} ${PHOTO_FILE}=${fileConstant(via.hash)}`, `layout node ${id} place x=${Math.round(at.x)} y=${Math.round(at.y)}`, ...wireLines(model, `${id}.${PHOTO_PICTURE}`, to));
                }
            } else if (value === 'picture:-' && wired) {
                lines.push(`unwire ${to}`);
            }
            continue;
        }
        // An input a wire drives is not set: its source says what it is.
        if (wired) continue;
        if (spec.type === 'bytes') {
            const bytes = /^bytes:([0-9a-f]{64}):\d+$/.exec(value);
            const constant = bytes ? fileConstant(bytes[1]!) : null;
            if (constant && blobOf(model.patch.nodes.get(gen)?.sets.get(port)) !== bytes![1]) lines.push(`set ${to} ${constant}`);
            // Made with none: what is set now is let go.
            else if (value === 'bytes:-' && model.patch.nodes.get(gen)?.sets.has(port)) lines.push(`unset ${to}`);
            continue;
        }
        // A long text the line names by its hash only cannot be written back (`fixedInputs` holds such a take back).
        if (HASHED.test(value)) continue;
        // An input that follows another node's output when not set (`from=`) is set, so it holds the take's value.
        const followed = Boolean(spec.from) && !model.patch.nodes.get(gen)?.sets.has(port);
        if (followed || !same(value, heldValue(model, gen, kind, port))) lines.push(`set ${to} ${value}`);
    }
    return lines;
}
