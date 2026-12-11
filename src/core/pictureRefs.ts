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
 * inputs each came from (`core/README.md`, "A node's earlier results"). Going
 * back to one sets those inputs again: a text, a number, a shape as written;
 * a picture input that a `picture.file` gave (`via.<port>=<node>.file:blob:<hash>`)
 * by setting that node's file, or by a new `picture.file` when it is gone.
 * The engine then answers from what it kept, and no job runs.
 */

import type { CoreModel } from './projection';
import { deleteLines, freeName, nodeSize, positionOf, emptyOverlay } from './projection';
import type { Position } from '../engine/types';
import type { Generator } from './corePictures';
import type { Kind } from './protocol';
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
export const refBase = (gen: string) => `${gen}_ref`;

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
 * when the card made it and nothing else reads it.
 */
export function removeReferenceLines(model: CoreModel, gen: string, port: string): string[] {
    const to = `${gen}.${port}`;
    const from = model.patch.wires.get(to);
    if (!from) return [];
    const source = splitRef(from)[0];
    const readers = [...model.patch.wires.values()].filter((wire) => splitRef(wire)[0] === source).length;
    if (madeByCard(model, gen, source) && readers === 1) return deleteLines(model, [source]);
    return [`unwire ${to}`];
}

// ---- files ---------------------------------------------------------------------------

/** What a `picture.file` reads. */
const PHOTO_TYPES = /^image\/(png|jpeg|pjpeg)$/;
const PHOTO_ENDINGS = /\.(png|jpe?g)$/i;

/** Whether a file is a photo a `picture.file` can read (by its type, or its name when the type is not said). */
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
}

/** Read the rest of a `result` line (after `result `); null when it does not add up. */
export function parseTake(rest: string): Take | null {
    const [node, key, ...more] = words(rest.trim());
    if (!node || !key) return null;
    const take: Take = { node, key, at: 0, kind: '', inputs: new Map(), outputs: new Map(), via: new Map(), picture: null };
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
    const made = /^picture:([0-9a-f]{64}):\d+x\d+$/.exec(take.outputs.get('picture') ?? '');
    take.picture = made ? made[1]! : null;
    return take;
}

/** The takes of a `results` answer, newest first (the engine's order), that made a picture. */
export function takesOf(lines: ReadonlyArray<{ head: string; rest: string }>): Take[] {
    return lines.filter((line) => line.head === 'result').map((line) => parseTake(line.rest)).filter((take): take is Take => take !== null && take.picture !== null);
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

/** What an input of a node holds as written: its constant, else its kind's default. */
function heldValue(model: CoreModel, node: string, kind: Kind | undefined, port: string): string | undefined {
    const set = model.patch.nodes.get(node)?.sets.get(port);
    if (set !== undefined) return set;
    const spec = kind?.in.find((p) => p.name === port);
    if (!spec || spec.default === undefined) return undefined;
    if (typeof spec.default === 'number') return formatNumber(spec.default);
    if (typeof spec.default === 'string') return spec.type === 'text' ? `"${spec.default}"` : spec.default;
    return undefined;
}

const isPictureValue = (value: string) => value.startsWith('picture:');
const blobOf = (constant: string | undefined) => /^blob:([0-9a-f]{64})/.exec(constant ?? '')?.[1] ?? null;

/** Why going back to a take would make a new picture rather than bring the kept one, or null when it would not. */
export type TakeGone = 'photo' | null;

/**
 * Whether a take can be brought back for free here: every photo it was made
 * from must still be beside the patch (`here`: the hashes `blobs` lists as
 * here or shared). A `via` inside a group (`box/photo`) is left alone.
 */
export function takeGone(take: Take, here: ReadonlySet<string>): TakeGone {
    for (const via of take.via.values()) {
        if (via.node.includes('/')) continue;
        if (!here.has(via.hash)) return 'photo';
    }
    return null;
}

/**
 * The picture inputs of a take that going back cannot set again: a picture
 * (not `picture:-`) that no `picture.file` at this level gave (another
 * generator's, or a photo inside a group). Going back is free only when
 * each holds the same picture now: `from` is what is wired there now
 * (`node.port`), or null when nothing is. An input a port of the group the
 * card is in feeds (`outside`) is always one: `from` is then what feeds the
 * port, as a store ref.
 */
export function unsureInputs(
    take: Take,
    model: CoreModel,
    gen: string,
    kind: Kind | undefined,
    outside: ReadonlyMap<string, string | null> = new Map(),
): Array<{ port: string; hash: string; from: string | null; outside?: true }> {
    const unsure: Array<{ port: string; hash: string; from: string | null; outside?: true }> = [];
    for (const [port, value] of take.inputs) {
        if (kind?.in.find((p) => p.name === port)?.type !== 'picture') continue;
        const hash = /^picture:([0-9a-f]{64}):/.exec(value)?.[1];
        if (!hash) continue;
        // Fed by a port of the group: what feeds that port, one level up (a store ref).
        if (outside.has(port)) {
            unsure.push({ port, hash, from: outside.get(port) ?? null, outside: true });
            continue;
        }
        const via = take.via.get(port);
        if (via && !via.node.includes('/')) continue;
        unsure.push({ port, hash, from: model.patch.wires.get(`${gen}.${port}`) ?? null });
    }
    return unsure;
}

/**
 * Whether a node holds now what a take was made from: its texts and numbers
 * (those no wire drives), and the files of the photos it came from. The
 * newest such take is the one shown, ringed in the strip.
 */
export function takeIsCurrent(take: Take, model: CoreModel, gen: string, kind: Kind | undefined): boolean {
    for (const [port, value] of take.inputs) {
        if (model.patch.wires.has(`${gen}.${port}`)) {
            const via = take.via.get(port);
            if (via) {
                const source = splitRef(model.patch.wires.get(`${gen}.${port}`)!)[0];
                // The photo's file decides, not its name: going back may have wired in a new photo with that file.
                const photo = model.patch.nodes.get(source);
                if (photo?.kind !== PHOTO_KIND || blobOf(photo.sets.get(PHOTO_FILE)) !== via.hash) return false;
            }
            continue;
        }
        if (isPictureValue(value)) {
            // Made with a picture this input no longer has.
            if (value !== 'picture:-') return false;
            continue;
        }
        if (value.includes(':') && !value.startsWith('"')) continue;
        if (!same(value, heldValue(model, gen, kind, port))) return false;
    }
    return true;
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
 * picture inputs a port of the group the card is in feeds, left alone.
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
        if (spec.type === 'picture') {
            // Fed by a port of the group the card is in: what feeds it is outside, not set from here.
            if (fed.has(port)) continue;
            const via = take.via.get(port);
            if (via) {
                // A node inside a group is not set from here.
                if (via.node.includes('/')) continue;
                const node = model.patch.nodes.get(via.node);
                // A photo something else reads too keeps its file: another card's reference is not changed from here.
                const sharedElsewhere = [...model.patch.wires].some(([input, source]) => input !== to && splitRef(source)[0] === via.node);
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
            continue;
        }
        if (!same(value, heldValue(model, gen, kind, port))) lines.push(`set ${to} ${value}`);
    }
    return lines;
}
