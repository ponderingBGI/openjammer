/**
 * Photos and takes on the core, as the Picture card and the canvas ask for
 * them: a file sent beside the patch as a kept blob (`keep` + `blob` lines,
 * `CoreSession.keepBlob`) and read by a `picture.file` node; a slot taken
 * away; a take gone back to, kept as a PNG (`results keep`), or dragged out.
 * The lines are made in `pictureRefs.ts`; every change is one step of undo.
 *
 * **A reference in two edits, one step.** The photo node is added first, not
 * recorded, and wired only once its picture is read: a file the engine
 * cannot read is taken away again and nothing is wired, so a generator never
 * runs with a picture that is not there. The wire is recorded with the node
 * (`applyEdit`'s `prior`), so one Ctrl+Z takes both back.
 */

import { toast } from 'sonner';
import type { CoreGraphBinding } from './coreGraph';
import { inWebCore } from './coreSwitch';
import { HINTS } from '../hints';
import type { CoreSession } from './CoreSession';
import { BLOB_MAX, blobName, sha256Hex } from './coreLive';
import { fetchBlob } from './coreSamples';
import { claimFailures, failureOf, parsePixels, type CorePicture, type Generator } from './corePictures';
import { splitRef, type Kind } from './protocol';
import { scopeOf, splitStoreId } from './coreGroups';
import { addNodeLines, type CoreModel } from './projection';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import type { Position } from '../engine/types';
import {
    photoFiles,
    freeImageInput,
    goBackLines,
    photoName,
    photoNodeLines,
    PHOTO_FILE,
    PHOTO_KIND,
    PHOTO_PICTURE,
    referencePlace,
    removeReferenceLines,
    takesOf,
    unsureInputs,
    wireLines,
    type Take,
} from './pictureRefs';

/** A take dragged out of the strip: `{"node":"gen","picture":"<hash>"}`. */
export const TAKE_DRAG_TYPE = 'application/x-oj-take';
/** A filled slot dragged to another generator: `{"from":"gen_ref.picture","node":"gen"}`. */
export const SLOT_DRAG_TYPE = 'application/x-oj-picture-ref';

/** What became of a photo: read and in place, or why not, in the engine's words. */
export type PhotoOutcome = { ok: true; node?: string } | { ok: false; why: string };

/** The level a node is at and its id there (`g/gen` is `gen` inside `g`). */
function levelOf(storeId: string): { holder: string | null; local: string } {
    return splitStoreId(storeId);
}

/** The patch at a level as the engine last answered it (a group's inside for `holder`), or null when not read yet. */
export function levelModel(binding: Pick<CoreGraphBinding, 'model' | 'session'>, holder: string | null): CoreModel | null {
    return scopeOf(binding.model(), binding.session.insides ?? new Map(), holder)?.model ?? null;
}

/**
 * The picture inputs of a generator (`local`, at the level inside `holder`)
 * that a port of the group it is in feeds, each with the store ref of what
 * is wired into that port one level up, or null when nothing is. Empty at
 * the top of the patch.
 */
export function fedFromOutside(
    session: Pick<CoreSession, 'kinds' | 'patch' | 'layout'> & { insides?: CoreSession['insides'] },
    holder: string | null,
    local: string,
    generator: Pick<Generator, 'images'>,
): Map<string, string | null> {
    const fed = new Map<string, string | null>();
    if (holder === null) return fed;
    const root: CoreModel = { kinds: session.kinds, patch: session.patch, layout: session.layout };
    const insides = session.insides ?? new Map();
    const level = scopeOf(root, insides, holder);
    const group = level?.kind ? session.kinds.get(level.kind) : undefined;
    const { holder: above, local: groupNode } = splitStoreId(holder);
    const outer = scopeOf(root, insides, above);
    for (const port of group?.in ?? []) {
        for (const to of port.inside ?? []) {
            const [node, input] = splitRef(to);
            if (node !== local || !generator.images.some((image) => image.name === input)) continue;
            const from = outer?.model.patch.wires.get(`${groupNode}.${port.name}`);
            fed.set(input, from ? storeIdOf(above, from) : null);
        }
    }
    return fed;
}

/** The picture inputs a port of the group fed, as `freeImageInput` and `goBackLines` take them. */
const fedHere = (binding: Pick<CoreGraphBinding, 'session'>, holder: string | null, local: string, generator: Pick<Generator, 'images'>) =>
    new Set(fedFromOutside(binding.session, holder, local, generator).keys());

/** Why a photo is not taken: every picture input is in use. */
const ALL_IN_USE = 'every reference is in use';

/** The id the canvas knows a node by, at a level. */
const storeIdOf = (holder: string | null, local: string) => (holder ? `${holder}/${local}` : local);

/** Where a node is drawn on the canvas now (also a node the page laid out). */
function drawnAt(holder: string | null): (id: string) => Position | undefined {
    return (id) => useGraphStore.getState().nodes.get(storeIdOf(holder, id))?.position;
}

/**
 * Send a photo beside the patch: its bytes as a kept blob. Resolves to the
 * constant a `picture.file` reads it by (`blob:<hash>:<name>`), or why not.
 */
export async function sendPhoto(session: CoreSession, file: File): Promise<{ constant: string } | { why: string }> {
    if (file.size > BLOB_MAX) return { why: 'larger than a photo may be (256 MiB)' };
    const bytes = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!bytes) return { why: 'the file could not be read' };
    const hash = await sha256Hex(bytes);
    const answer = await session.keepBlob(hash, bytes);
    if (!answer.ok) return { why: answer.reasons.join('; ') || 'the engine did not keep it' };
    return { constant: `blob:${hash}:${blobName(photoName(file))}` };
}

/** The engine's reason a photo cannot be read, without the node it names. */
const whyNot = (text: string) => text.replace(/^node '[^']*' (?:cannot read its file: )?/, '');

/** How often, and how long, a photo being read is asked after. */
const READ_EVERY_MS = 120;
const READ_AT_MOST_MS = 120_000;

/**
 * Wait for a `picture.file` to read its file: its picture there, or the
 * engine's one line why not (`failed node '<id>' cannot read its file: <why>`).
 */
export function photoRead(binding: CoreGraphBinding, id: string, atMost = READ_AT_MOST_MS, heard: readonly string[] = []): Promise<PhotoOutcome> {
    return new Promise((resolve) => {
        // Said already, before this was asked (a small file is read as the edit lands).
        const early = heard.find((text) => failureOf(text, id));
        if (early) return resolve({ ok: false, why: whyNot(early) });
        let done = false;
        let timer: ReturnType<typeof setTimeout> | null = null;
        const finish = (outcome: PhotoOutcome) => {
            if (done) return;
            done = true;
            off();
            if (timer) clearTimeout(timer);
            resolve(outcome);
        };
        const off = binding.onNotice((notice) => {
            if (notice.level !== 'failed' || !failureOf(notice.text, id)) return;
            finish({ ok: false, why: whyNot(notice.text) });
        });
        const started = Date.now();
        const ask = async () => {
            if (done) return;
            const answer = await binding.session.request(`pixels ${id}.${PHOTO_PICTURE} 8`);
            if (done) return;
            const line = answer.lines.find((l) => l.head === 'pixels');
            const picture = answer.ok && line ? parsePixels(line.rest) : null;
            if (picture && picture !== 'empty') return finish({ ok: true, node: id });
            if (answer.gone) return finish({ ok: false, why: 'the engine went away' });
            if (!answer.ok) return finish({ ok: false, why: answer.reasons.join('; ') || 'the photo is gone' });
            if (Date.now() - started > atMost) return finish({ ok: false, why: 'the photo took too long to read' });
            timer = setTimeout(() => void ask(), READ_EVERY_MS);
        };
        void ask();
    });
}

/**
 * A photo as a reference of a generator (`gen`, a store id): sent beside
 * the patch, a `picture.file` node made to the left of the card, read, then
 * wired into `port` (or the first free picture input). One step of undo.
 * `sent` is told once the bytes are beside the patch.
 */
export async function addReference(binding: CoreGraphBinding, gen: string, generator: Pick<Generator, 'images'>, file: File, port?: string): Promise<PhotoOutcome> {
    const { holder, local } = levelOf(gen);
    // No input left to take it: nothing is sent or made.
    const now = levelModel(binding, holder);
    const fed = fedHere(binding, holder, local, generator);
    if (now && !(port && !now.patch.wires.has(`${local}.${port}`) && !fed.has(port)) && !freeImageInput(now, local, generator, fed)) return { ok: false, why: ALL_IN_USE };
    const sent = await sendPhoto(binding.session, file);
    if ('why' in sent) return { ok: false, why: sent.why };
    let id = '';
    const label = 'Add reference';
    // What fails from the moment the node is asked for: a small file is read as the edit lands, before its answer.
    const heard: string[] = [];
    const stopHearing = binding.onNotice((notice) => {
        if (notice.level === 'failed') heard.push(notice.text);
    });
    const made = await binding.applyEdit((model, claimed) => {
        const photo = photoNodeLines(model, claimed, local, sent.constant, referencePlace(model, local, drawnAt(holder)));
        id = photo.id;
        return photo.lines;
    }, label, { record: false, holder });
    if (!made.ok || !id) {
        stopHearing();
        return { ok: false, why: made.reasons.join('; ') || 'the engine refused the photo' };
    }
    const photoId = storeIdOf(holder, id);
    // The card says what the photo could not be: no toast.
    const release = claimFailures(photoId);
    const takeBack = () => binding.applyEdit(() => [...made.undo], label, { record: false });
    try {
        const read = await photoRead(binding, photoId, READ_AT_MOST_MS, heard);
        stopHearing();
        if (!read.ok) {
            await takeBack();
            return read;
        }
        let into: string | null = null;
        const wired = await binding.applyEdit((model) => {
            into = port && !model.patch.wires.has(`${local}.${port}`) && !fed.has(port) ? port : freeImageInput(model, local, generator, fed);
            if (!into || !model.patch.nodes.has(id)) return null;
            return wireLines(model, `${id}.${PHOTO_PICTURE}`, `${local}.${into}`);
        }, label, { holder, together: true, prior: { lines: made.lines, undo: made.undo } });
        // Refused, no input left (another flow took the last), or the photo deleted meanwhile (another page):
        // nothing was wired and no step recorded, and the photo is taken back.
        if (!wired.ok || !wired.lines.length) {
            await takeBack();
            return { ok: false, why: wired.reasons.join('; ') || (into ? 'the photo is gone' : ALL_IN_USE) };
        }
        return { ok: true, node: photoId };
    } finally {
        stopHearing();
        release();
    }
}

/** Take a slot away: its wire, and the photo behind it when the card made it and nothing else reads it. One step. */
export async function removeReference(binding: CoreGraphBinding, gen: string, port: string): Promise<boolean> {
    const { holder, local } = levelOf(gen);
    const result = await binding.applyEdit((model) => removeReferenceLines(model, local, port), 'Remove reference', { holder, together: true });
    return result.ok;
}

/** Wire a picture output (`node.port`, at the same level) into a generator's free picture input. One step. */
export async function wireReference(binding: CoreGraphBinding, gen: string, generator: Pick<Generator, 'images'>, from: string): Promise<boolean> {
    const { holder, local } = levelOf(gen);
    const fed = fedHere(binding, holder, local, generator);
    const result = await binding.applyEdit((model) => {
        const port = freeImageInput(model, local, generator, fed);
        return port && !from.startsWith(`${local}.`) ? wireLines(model, from, `${local}.${port}`) : null;
    }, 'Add reference', { holder });
    return result.ok && result.lines.length > 0;
}

/** Give a photo node another file: sent, then set, one step. Resolves once the engine took it (reading goes on after). */
export async function replacePhoto(binding: CoreGraphBinding, node: string, file: File): Promise<PhotoOutcome> {
    const sent = await sendPhoto(binding.session, file);
    if ('why' in sent) return { ok: false, why: sent.why };
    const ok = await binding.setInput(node, PHOTO_FILE, sent.constant, 'Replace photo');
    return ok ? { ok: true, node } : { ok: false, why: 'the engine refused the photo' };
}

/** Whether the page was told once that its engine reads no photos. */
let toldNoPhotos = false;

/**
 * Photos dropped on the empty canvas: a Photo node each where they were let
 * go, stacked. The engine in a page reads no photo yet: there nothing is
 * made, and the person is told why once, in a few words. Resolves to the ids made.
 */
export async function dropPhotosOnCanvas(binding: CoreGraphBinding, files: Iterable<File> | ArrayLike<File>, at: Position): Promise<string[]> {
    const photos = photoFiles(files);
    if (!photos.length) return [];
    if (inWebCore()) {
        if (!toldNoPhotos) {
            toldNoPhotos = true;
            toast.warning(HINTS.photoWeb.hint, { id: 'core-photo-web', description: HINTS.photoWeb.explain, duration: 6000 });
        }
        return [];
    }
    const sent: string[] = [];
    for (const file of photos) {
        const one = await sendPhoto(binding.session, file);
        if ('constant' in one) sent.push(one.constant);
    }
    if (!sent.length) return [];
    // One gesture, one edit and one step of undo, at the level the canvas shows.
    const holder = useCanvasNavigationStore.getState().currentViewNodeId;
    const ids: string[] = [];
    const result = await binding.applyEdit((model, claimed) => {
        const taken = new Set(claimed);
        ids.length = 0;
        return sent.flatMap((constant, n) => {
            const { id, lines } = addNodeLines(model, PHOTO_KIND, { x: at.x, y: at.y + n * 256 }, new Map(), taken);
            taken.add(id);
            ids.push(id);
            lines[0] += ` ${PHOTO_FILE}=${constant}`;
            return lines;
        });
    }, 'Add photos', { holder });
    return result.ok ? ids.map((id) => storeIdOf(holder, id)) : [];
}

/** Forget that the page was told (tests). */
export function _forgetToldForTests(): void {
    toldNoPhotos = false;
}

// ---- takes ---------------------------------------------------------------------------

/** A node's takes, newest first (`results <node> <count>`), with a picture each. */
export async function fetchTakes(session: Pick<CoreSession, 'request'>, node: string, count: number): Promise<Take[] | null> {
    const answer = await session.request(`results ${node} ${Math.max(1, Math.min(64, Math.round(count)))}`);
    if (!answer.ok) return null;
    return takesOf(answer.lines);
}

/** The files beside the patch (or in the shared folder) by hash, with the name each is known by. */
export async function filesHere(session: Pick<CoreSession, 'blobs'>): Promise<Map<string, string>> {
    const list = await session.blobs();
    return new Map((list ?? []).filter((blob) => blob.where !== 'missing').map((blob) => [blob.hash, blob.name]));
}

/** Thumbnails of takes this session asked for, by hash: a result's picture never changes. */
const thumbs = new WeakMap<object, Map<string, Promise<CorePicture | null>>>();

/** The thumbnail of a take's picture (`pixels <hash> <side>`), asked once a session. */
export function takeThumb(session: Pick<CoreSession, 'request'>, hash: string, side = 96): Promise<CorePicture | null> {
    let kept = thumbs.get(session);
    if (!kept) thumbs.set(session, (kept = new Map()));
    const key = `${hash}:${side}`;
    let found = kept.get(key);
    if (!found) {
        found = session.request(`pixels ${hash} ${side}`).then((answer) => {
            const line = answer.lines.find((l) => l.head === 'pixels');
            const picture = answer.ok && line ? parsePixels(line.rest) : null;
            if (!picture || picture === 'empty') {
                kept!.delete(key);
                return null;
            }
            return picture;
        });
        kept.set(key, found);
    }
    return found;
}

/** What going back to a take came to: changed, already there, refused, or not possible for free (`gone`). */
export type BackOutcome = 'changed' | 'same' | 'refused' | 'gone';

/** The side the pictures of a take's inputs are compared at: enough to tell two pictures apart. */
const SAME_SIDE = 32;

/** A picture read small, as a mark to compare (`pixels <what> <side>`), or null. */
async function markOf(session: Pick<CoreSession, 'request'>, what: string): Promise<string | null> {
    const answer = await session.request(`pixels ${what} ${SAME_SIDE}`);
    const line = answer.lines.find((l) => l.head === 'pixels');
    const picture = answer.ok && line ? parsePixels(line.rest) : null;
    return picture && picture !== 'empty' ? `${picture.width}x${picture.height}:${picture.mark}` : null;
}

/**
 * Go back to a take, as ONE edit sent at once (its lines land between the
 * same two blocks, so the job sees one change and the kept result answers).
 * A picture input the edit cannot set again (another generator's picture, a
 * photo inside a group) must hold the take's picture now; when it does not,
 * nothing is asked (it would be a new job, paid) and it resolves to `gone`.
 */
export async function goBackToTake(binding: CoreGraphBinding, gen: string, kind: Kind | undefined, take: Take, names: ReadonlyMap<string, string>): Promise<BackOutcome> {
    const { holder, local } = levelOf(gen);
    const now = levelModel(binding, holder);
    const images = { images: (kind?.in ?? []).filter((port) => port.type === 'picture') };
    const outside = fedFromOutside(binding.session, holder, local, images);
    for (const input of now ? unsureInputs(take, now, local, kind, outside) : []) {
        if (!input.from) return 'gone';
        const [was, is] = await Promise.all([markOf(binding.session, input.hash), markOf(binding.session, input.outside ? input.from : storeIdOf(holder, input.from))]);
        if (!was || was !== is) return 'gone';
    }
    const fed = new Set(outside.keys());
    const result = await binding.applyEdit((model, claimed) => {
        const lines = goBackLines(take, model, claimed, local, kind, names, (n) => {
            const first = referencePlace(model, local, drawnAt(holder));
            return { x: first.x, y: first.y + n * 256 };
        }, fed);
        return lines.length ? lines : null;
    }, 'Back to a take', { holder, together: true });
    return !result.ok ? 'refused' : result.lines.length ? 'changed' : 'same';
}

/** How long a take being kept beside the patch is waited for. */
const KEEP_AT_MOST_MS = 60_000;

/**
 * Keep a take's picture beside the patch as a PNG (`results keep <hash>`).
 * Resolves to the blob it lies in (`kept <blob> <hash>`), or null.
 */
export function keepTake(session: Pick<CoreSession, 'request' | 'on'>, hash: string): Promise<string | null> {
    return new Promise((resolve) => {
        let done = false;
        const finish = (blob: string | null) => {
            if (done) return;
            done = true;
            off();
            clearTimeout(timer);
            resolve(blob);
        };
        const off = session.on('kept', (blob, from) => {
            if (from === hash) finish(blob);
        });
        const timer = setTimeout(() => finish(null), KEEP_AT_MOST_MS);
        void session.request(`results keep ${hash}`).then((answer) => {
            if (!answer.ok) finish(null);
        });
    });
}

/**
 * A take's picture as the bytes of a PNG file, to save: kept beside the patch
 * first (`results keep`), then read back (`fetch`). Null when the engine
 * would not keep it or does not give it.
 */
export async function takeFile(session: CoreSession, hash: string): Promise<Uint8Array | null> {
    const blob = await keepTake(session, hash);
    return blob ? fetchBlob(session, blob) : null;
}

/** A take dragged onto the canvas: kept as a PNG, then a `picture.file` at the drop point, one step. Resolves to its id, or null. */
export async function dropTakeOnCanvas(binding: CoreGraphBinding, hash: string, at: Position): Promise<string | null> {
    const blob = await keepTake(binding.session, hash);
    if (!blob) return null;
    return binding.addKind(PHOTO_KIND, at, new Map(), new Map([[PHOTO_FILE, `blob:${blob}:take.png`]]));
}

/** A take dragged onto a generator's slots: kept as a PNG, then a photo node beside that card wired into its free slot, one step. */
export async function takeToReference(binding: CoreGraphBinding, gen: string, generator: Pick<Generator, 'images'>, hash: string): Promise<boolean> {
    const blob = await keepTake(binding.session, hash);
    if (!blob) return false;
    const { holder, local } = levelOf(gen);
    const fed = fedHere(binding, holder, local, generator);
    const result = await binding.applyEdit((model, claimed) => {
        const port = freeImageInput(model, local, generator, fed);
        if (!port) return null;
        const photo = photoNodeLines(model, claimed, local, `blob:${blob}:take.png`, referencePlace(model, local, drawnAt(holder)));
        return [...photo.lines, `wire ${photo.id}.${PHOTO_PICTURE} -> ${local}.${port}`];
    }, 'Add reference', { holder, together: true });
    return result.ok && result.lines.length > 0;
}
