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
import { parseValueLine, splitRef, type Kind } from './protocol';
import { scopeOf, splitStoreId } from './coreGroups';
import { addNodeLines, emptyOverlay, positionOf, type CoreModel } from './projection';
import type { JobNews } from './coreJobs';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore } from '../store/historyStore';
import type { Position } from '../engine/types';
import {
    photoFiles,
    fixedInputs,
    freeImageInput,
    goBackLines,
    judgeTake,
    localTake,
    photoName,
    photoNodeLines,
    PHOTO_FILE,
    PHOTO_KIND,
    PHOTO_PICTURE,
    referencePlace,
    removeReferenceLines,
    takesOf,
    wireLines,
    writtenDefault,
    type NowRead,
    type OutsideSource,
    type Take,
    type TakeGone,
} from './pictureRefs';

/** A take dragged out of the strip: `{"node":"gen","picture":"<hash>"}`. */
export const TAKE_DRAG_TYPE = 'application/x-oj-take';
/** A filled slot dragged to another generator: `{"from":"gen_ref.picture","node":"gen"}`. */
export const SLOT_DRAG_TYPE = 'application/x-oj-picture-ref';

/** What became of a photo: read and in place, or why not, in the engine's words (`stale`: a newer one for the same node was chosen since, and this one was let go). */
export type PhotoOutcome = { ok: true; node?: string } | { ok: false; why: string; stale?: true };

/** The level a node is at and its id there (`g/gen` is `gen` inside `g`). */
function levelOf(storeId: string): { holder: string | null; local: string } {
    return splitStoreId(storeId);
}

/** The patch at a level as the engine last answered it (a group's inside for `holder`), or null when not read yet. */
export function levelModel(binding: Pick<CoreGraphBinding, 'model' | 'session'>, holder: string | null): CoreModel | null {
    return scopeOf(binding.model(), binding.session.insides ?? new Map(), holder)?.model ?? null;
}

type OutsideSession = Pick<CoreSession, 'kinds' | 'patch' | 'layout'> & { insides?: CoreSession['insides'] };

/** How many groups deep a port's lead is followed up: past it, what feeds it is not known. */
const DEEPEST = 32;

/**
 * The inputs of a node (`local`, at the level inside `holder`) that a port
 * of the group it is in leads to, each with where it gets its value from
 * (`OutsideSource`): the lead followed up through every group it passes, as
 * the engine puts the groups in (a wire into a port at any level feeds it; a
 * value set on a group, or its port's default, is put in from the outermost
 * one). Empty at the top of the patch. `ports` are the inputs asked after.
 */
export function outsideSources(session: OutsideSession, holder: string | null, local: string, ports: readonly string[]): Map<string, OutsideSource> {
    const found = new Map<string, OutsideSource>();
    if (holder === null) return found;
    const root: CoreModel = { kinds: session.kinds, patch: session.patch, layout: session.layout };
    const insides = session.insides ?? new Map();
    for (const input of ports) {
        let level: string | null = holder;
        let node = local;
        let port = input;
        let fed = false;
        let source: OutsideSource | null = null;
        let value: string | undefined;
        for (let depth = 0; level !== null && !source; depth++) {
            const inner = scopeOf(root, insides, level);
            const group = inner?.kind ? session.kinds.get(inner.kind) : undefined;
            const lead = group?.in.find((p) => p.inside?.includes(`${node}.${port}`));
            if (!lead) {
                // A lead followed this far, to a group whose kind or inside is not read yet: what feeds it is not known.
                if (fed && (!inner || !group)) source = { unknown: true };
                break;
            }
            fed = true;
            const { holder: above, local: groupNode } = splitStoreId(level);
            const outer = scopeOf(root, insides, above);
            if (!outer || depth >= DEEPEST) {
                source = { unknown: true };
                break;
            }
            const wired = outer.model.patch.wires.get(`${groupNode}.${lead.name}`);
            if (wired) {
                source = { wire: storeIdOf(above, wired) };
                break;
            }
            value = outer.model.patch.nodes.get(groupNode)?.sets.get(lead.name) ?? writtenDefault(lead) ?? value;
            [level, node, port] = [above, groupNode, lead.name];
        }
        if (fed) found.set(input, source ?? (value !== undefined ? { value } : { none: true }));
    }
    return found;
}

/**
 * The picture inputs of a generator (`local`, at the level inside `holder`)
 * that a port of the group it is in feeds, each with the store ref of what
 * is wired into that port (one level up, or further when that port is fed
 * from further out), or null when nothing is. Empty at the top of the patch.
 */
export function fedFromOutside(session: OutsideSession, holder: string | null, local: string, generator: Pick<Generator, 'images'>): Map<string, string | null> {
    const fed = new Map<string, string | null>();
    const sources = outsideSources(session, holder, local, generator.images.map((image) => image.name));
    for (const [port, source] of sources) {
        // Not known where it leads: not one to offer as free either.
        fed.set(port, 'wire' in source ? source.wire : null);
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
            clearTimeout(deadline);
            resolve(outcome);
        };
        const off = binding.onNotice((notice) => {
            if (notice.level !== 'failed' || !failureOf(notice.text, id)) return;
            finish({ ok: false, why: whyNot(notice.text) });
        });
        // The deadline holds also while a `pixels` asked is not answered: that answer, when it comes, is let go.
        const deadline = setTimeout(() => finish({ ok: false, why: 'the photo took too long to read' }), atMost);
        const ask = async () => {
            if (done) return;
            const answer = await binding.session.request(`pixels ${id}.${PHOTO_PICTURE} 8`);
            if (done) return;
            const line = answer.lines.find((l) => l.head === 'pixels');
            const picture = answer.ok && line ? parsePixels(line.rest) : null;
            if (picture && picture !== 'empty') return finish({ ok: true, node: id });
            if (answer.gone) return finish({ ok: false, why: 'the engine went away' });
            if (!answer.ok) return finish({ ok: false, why: answer.reasons.join('; ') || 'the photo is gone' });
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
    /**
     * Why the photo, not wired, could not be taken away, added to what is said: it stays on the canvas, in sight.
     * The card waits for that a few seconds at most (the taking back waits its turn behind what was asked
     * before it, a read that is never answered too); then it says the photo may stay, and the taking back goes on.
     */
    const takeBack = async (why: string): Promise<string> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const later = new Promise<'later'>((resolve) => {
            timer = setTimeout(() => resolve('later'), TAKE_BACK_WAIT_MS);
        });
        const gone = await Promise.race([takeBackPhoto(binding, holder, id, sent.constant, made.undo, label), later]);
        clearTimeout(timer);
        if (gone === 'later') return `${why}; the photo may stay on the canvas`;
        return gone ? why : `${why}; the photo stays on the canvas`;
    };
    if (!made.ok || !id) {
        stopHearing();
        const why = made.reasons.join('; ') || 'the engine refused the photo';
        // The photo was taken, and the connection went before the rest was answered: it may be in the patch,
        // with no step of undo. It is taken back once the patch is read again, if it is still the photo this page left.
        if (id && made.unknown && made.took?.length) return { ok: false, why: await takeBack(why) };
        return { ok: false, why };
    }
    const photoId = storeIdOf(holder, id);
    // The card says what the photo could not be: no toast.
    const release = claimFailures(photoId);
    try {
        const read = await photoRead(binding, photoId, READ_AT_MOST_MS, heard);
        stopHearing();
        if (!read.ok) return { ok: false, why: await takeBack(read.why) };
        let into: string | null = null;
        const wired = await binding.applyEdit((model) => {
            into = port && !model.patch.wires.has(`${local}.${port}`) && !fed.has(port) ? port : freeImageInput(model, local, generator, fed);
            if (!into || !model.patch.nodes.has(id)) return null;
            return wireLines(model, `${id}.${PHOTO_PICTURE}`, `${local}.${into}`);
        }, label, { holder, together: true, prior: { lines: made.lines, undo: made.undo, noted: made.noted } });
        // Refused, no input left (another flow took the last), or the photo deleted meanwhile (another page):
        // nothing was wired and no step recorded, and the photo is taken back.
        if (!wired.ok || !wired.lines.length) return { ok: false, why: await takeBack(wired.reasons.join('; ') || (into ? 'the photo is gone' : ALL_IN_USE)) };
        return { ok: true, node: photoId };
    } finally {
        stopHearing();
        release();
    }
}

/** How long a photo not taken away because the connection went is waited for to be taken away once it is back. */
const TAKE_BACK_AFTER_MS = 30_000;
/** How long the card waits for a photo it did not wire to be taken away before it says what came of it. */
const TAKE_BACK_WAIT_MS = 5_000;

/**
 * Take back, unrecorded, a photo node this page added and never wired (`id`
 * at `holder`, reading `constant`): only while it is the same photo, as
 * this page left it, and nothing reads it (another page may have taken it
 * up since). When the connection went before it could be asked, it is asked
 * once more when the patch is read again. Resolves to whether the photo is
 * gone, or was left on purpose (taken up elsewhere); false: it stays.
 */
async function takeBackPhoto(binding: CoreGraphBinding, holder: string | null, id: string, constant: string, undo: readonly string[], label: string): Promise<boolean> {
    let left = false;
    const ask = () => binding.applyEdit((model) => {
        const node = model.patch.nodes.get(id);
        if (!node) return null;
        const read = [...model.patch.wires.values()].some((from) => splitRef(from)[0] === id);
        // Not the photo this page left: someone has it now.
        left = node.kind !== PHOTO_KIND || node.sets.get(PHOTO_FILE) !== constant || read;
        return left ? null : [...undo];
    }, label, { record: false, holder });
    const first = await ask();
    if (first.ok) return true;
    if (!first.gone) return false;
    // The connection went: once the patch is read again, asked once more, with the same checks.
    const back = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => {
            off();
            resolve(false);
        }, TAKE_BACK_AFTER_MS);
        const off = binding.session.on('loaded', () => {
            clearTimeout(timer);
            off();
            resolve(true);
        });
    });
    if (!back) return false;
    const again = await ask();
    return again.ok || left;
}

/** Inside a group (`holder`), the nodes its outputs lead from: a photo one leads from is read outside the group too. */
function groupLeads(binding: CoreGraphBinding, holder: string | null): Set<string> {
    const level = holder === null ? null : scopeOf(binding.model(), binding.session.insides ?? new Map(), holder);
    const outs = level?.kind ? binding.session.kinds.get(level.kind)?.out ?? [] : [];
    return new Set(outs.flatMap((out) => (out.inside ?? []).map((lead) => splitRef(lead)[0])));
}

/** Take a slot away: its wire, and the photo behind it when the card made it and nothing else reads it. One step. */
export async function removeReference(binding: CoreGraphBinding, gen: string, port: string): Promise<boolean> {
    const { holder, local } = levelOf(gen);
    const leads = groupLeads(binding, holder);
    const result = await binding.applyEdit((model) => removeReferenceLines(model, local, port, leads, (id) => drawnAt(holder)(id) ?? positionOf(model, emptyOverlay(), id)), 'Remove reference', { holder, together: true });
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

/** The newest file chosen for each photo node, by binding: an older one still being sent is let go, never set after it. */
const replacing = new WeakMap<object, Map<string, number>>();
let replaceCount = 0;

/**
 * Give a photo node another file: sent, then set, one step. Resolves once
 * the engine took it (reading goes on after). A file chosen for the same
 * node after this one wins: this one, once sent, is not set (`stale`).
 */
export async function replacePhoto(binding: CoreGraphBinding, node: string, file: File): Promise<PhotoOutcome> {
    let latest = replacing.get(binding);
    if (!latest) replacing.set(binding, (latest = new Map()));
    const mine = ++replaceCount;
    latest.set(node, mine);
    const newest = () => latest.get(node) === mine;
    try {
        const sent = await sendPhoto(binding.session, file);
        if (!newest()) return { ok: false, why: '', stale: true };
        if ('why' in sent) return { ok: false, why: sent.why };
        const ok = await binding.setInput(node, PHOTO_FILE, sent.constant, 'Replace photo');
        if (!newest()) return { ok: false, why: '', stale: true };
        return ok ? { ok: true, node } : { ok: false, why: 'the engine refused the photo' };
    } finally {
        if (newest()) latest.delete(node);
    }
}

/** Whether the page was told once that its engine reads no photos. */
let toldNoPhotos = false;

/** What photos dropped on the canvas came to: the ids made, and each file not taken with why. */
export interface DroppedPhotos {
    ids: string[];
    failed: Array<{ name: string; why: string }>;
}

/** Say, in a few words, which dropped photos were not taken and why: the canvas has no card to hint on. */
function tellNotTaken(failed: DroppedPhotos['failed']): void {
    if (!failed.length) return;
    const description = failed.map((one) => `${one.name}: ${one.why}`).join('\n');
    toast.warning(failed.length === 1 ? HINTS.photoNotTaken.hint : `${failed.length} photos were not taken`, { id: 'core-photo-not-taken', description, duration: 6000 });
}

/**
 * Photos dropped on the empty canvas: a Photo node each where they were let
 * go, stacked, at the level the drop was made at (`holder`, read when the
 * photos were let go: the canvas may show another level by the time they
 * are sent). The engine in a page reads no photo yet: there nothing is
 * made, and the person is told why once, in a few words. A file not taken
 * (too large, not readable, refused) is said, the others are still made.
 */
export async function dropPhotosOnCanvas(binding: CoreGraphBinding, files: Iterable<File> | ArrayLike<File>, at: Position, holder: string | null = null): Promise<DroppedPhotos> {
    const photos = photoFiles(files);
    if (!photos.length) return { ids: [], failed: [] };
    if (inWebCore()) {
        if (!toldNoPhotos) {
            toldNoPhotos = true;
            toast.warning(HINTS.photoWeb.hint, { id: 'core-photo-web', description: HINTS.photoWeb.explain, duration: 6000 });
        }
        return { ids: [], failed: [] };
    }
    const sent: string[] = [];
    const failed: DroppedPhotos['failed'] = [];
    for (const file of photos) {
        const one = await sendPhoto(binding.session, file).catch(() => ({ why: 'the photo could not be sent' }));
        if ('constant' in one) sent.push(one.constant);
        else failed.push({ name: file.name || photoName(file), why: one.why });
    }
    if (!sent.length) {
        tellNotTaken(failed);
        return { ids: [], failed };
    }
    // One gesture, one edit and one step of undo, at the level the drop was made at.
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
    if (!result.ok) failed.push(...photos.filter((file) => !failed.some((one) => one.name === (file.name || photoName(file)))).map((file) => ({ name: file.name || photoName(file), why: result.reasons.join('; ') || 'the engine refused the photo' })));
    tellNotTaken(failed);
    return { ids: result.ok ? ids.map((id) => storeIdOf(holder, id)) : [], failed };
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

/** What `goBackToTake` reads of a binding's session. */
type ReadSession = Pick<CoreSession, 'request'> & Partial<Pick<CoreSession, 'watched' | 'values'>>;

/**
 * What outputs hold now, exactly (`judgeTake`'s `now`): `hash <ref>` for
 * bytes, pictures and long texts (`-` for none), and the value for a
 * number, a colour or a text (`watch`, let go again unless the page watches
 * it anyway). A value the page watches is the last one said, unless `fresh`
 * asks the engine again (its watch is kept). A read refused, or not
 * answered, is null.
 */
export async function readNow(session: ReadSession, reads: readonly NowRead[], fresh = false): Promise<Map<string, string | null>> {
    const now = new Map<string, string | null>();
    const asked = new Map<string, NowRead>();
    for (const read of reads) asked.set(`${read.how}:${read.ref}`, read);
    await Promise.all([...asked].map(async ([key, read]) => {
        if (read.how === 'hash') {
            const answer = await session.request(`hash ${read.ref}`);
            const line = answer.ok ? answer.lines.find((l) => l.head === 'hash') : undefined;
            const said = line ? line.rest.split(' ') : [];
            now.set(key, said[0] === read.ref && said[1] && /^([0-9a-f]{64}|-)$/.test(said[1]) ? said[1] : null);
            return;
        }
        const watching = session.watched?.has(read.ref) && session.values?.has(read.ref);
        if (watching && !fresh) {
            now.set(key, session.values!.get(read.ref) ?? null);
            return;
        }
        const answer = await session.request(`watch ${read.ref}`);
        const line = answer.ok ? answer.lines.find((l) => l.head === 'value' && parseValueLine(l.rest).ref === read.ref) : undefined;
        now.set(key, line ? parseValueLine(line.rest).value : null);
        // Let go again, unless the page took to watching it meanwhile.
        if (answer.ok && !session.watched?.has(read.ref)) {
            session.values?.delete(read.ref);
            void session.request(`unwatch ${read.ref}`);
        }
    }));
    return now;
}

/**
 * Whether each take of a node (`gen`, a store id) would cost nothing to go
 * back to, by its key (`TakeGone`, null: the kept result answers): the files
 * it would set are beside the patch (`here`), and every input going back
 * cannot set holds now exactly what the take was made from, read from the
 * engine (`fixedInputs`, `readNow`). A level not read yet judges nothing.
 * `fresh` asks the engine for every value, also one the page watches (just
 * before going back); `read` is told what was read (`readNow`'s keys).
 */
export async function judgeTakes(
    binding: Pick<CoreGraphBinding, 'model' | 'session'>,
    gen: string,
    kind: Kind | undefined,
    takes: readonly Take[],
    here: ReadonlySet<string>,
    { fresh = false, read }: { fresh?: boolean; read?: (now: ReadonlyMap<string, string | null>) => void } = {},
): Promise<Map<string, TakeGone>> {
    const { holder, local } = levelOf(gen);
    const model = levelModel(binding, holder);
    if (!model || !takes.length) return new Map();
    const outside = outsideSources(binding.session, holder, local, (kind?.in ?? []).map((port) => port.name));
    const seen = takes.map((take) => localTake(take, holder));
    const fixed = seen.map((take) => fixedInputs(take, model, local, kind, holder, outside));
    const reads = fixed.flatMap((inputs) => inputs.flatMap((input) => ('out' in input.source ? [input.source.out] : [])));
    const now = reads.length ? await readNow(binding.session, reads, fresh) : new Map<string, string | null>();
    read?.(now);
    return new Map(seen.map((take, at) => [take.key, judgeTake(take, kind, fixed[at]!, now, here)]));
}

/** The inputs of a node a port of the group it is in feeds, left alone by going back: a value fed, or any picture or bytes. */
function fedInputs(sources: ReadonlyMap<string, OutsideSource>, kind: Kind | undefined): Set<string> {
    const blobby = (port: string) => ['picture', 'bytes'].includes(kind?.in.find((p) => p.name === port)?.type ?? '');
    return new Set([...sources].filter(([port, source]) => !('none' in source) || blobby(port)).map(([port]) => port));
}

/** The inputs of a node (`gen`, a store id) that going back leaves alone because a port of the group it is in feeds them. */
export function goBackFed(session: OutsideSession, gen: string, kind: Kind | undefined): Set<string> {
    const { holder, local } = levelOf(gen);
    return fedInputs(outsideSources(session, holder, local, (kind?.in ?? []).map((port) => port.name)), kind);
}

/** How long after going back lands the job's word is waited for: a kept result answers within a block or two. */
const BACKSTOP_MS = 20_000;

/** What a node's job said after going back: see {@link watchJob}. */
type GoBackHeard = 'kept' | 'started' | 'press' | null;

/**
 * What the job of `gen` says after going back to a take: `done kept` is
 * what is expected. A job that waits for a worker or starts was not
 * answered from a kept result: it is a new job, which may cost (`started`).
 * A node whose kind waits for a press starts nothing: it says `waiting
 * press` instead (`press`), and nothing ran or can cost.
 *
 * Only what is heard once the edit has landed counts (`land`, called the
 * moment the engine answered its last line): the engine says an edit's ops
 * before it answers it, and a job only begins in a block after it, so what
 * was heard before (a job another page or an earlier edit started, while
 * this one waited its turn) is not this edit's job. A job this edit begins
 * always says `started` first, so `progress` is never its answer: it comes
 * from a job a person pressed for before, which runs to its end when the
 * inputs change; its `done ran` is not the answer either, and only then is
 * the node answered for the new inputs (the wait begins again then). A job
 * the edit stops says `stopped`, which settles nothing; `waiting missing`
 * is bytes not here yet: nothing runs until they come. An edit of the patch
 * (not of where nodes are drawn) heard after it landed (another page's, or
 * this page's next) may start a job of its own: the news after it can no
 * longer be told apart, so the watch ends there without acting (`null`), as
 * it does after a while, on `failed`, or when told to stop.
 */
function watchJob(session: Pick<CoreSession, 'on'>, gen: string): { heard: Promise<GoBackHeard>; land: () => void; stop: () => void } {
    let settle: (what: GoBackHeard) => void = () => {};
    const heard = new Promise<GoBackHeard>((resolve) => {
        settle = resolve;
    });
    let landed = false;
    let done = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (what: GoBackHeard) => {
        if (done) return;
        done = true;
        for (const off of offs) off();
        clearTimeout(timer);
        settle(what);
    };
    const wait = () => {
        clearTimeout(timer);
        timer = setTimeout(() => finish(null), BACKSTOP_MS);
    };
    const offs = [
        session.on('job', (node: string, news: JobNews) => {
            if (!landed || node !== gen) return;
            if (news.what === 'done' && news.kept) finish('kept');
            else if (news.what === 'done') wait();
            else if (news.what === 'started') finish('started');
            else if (news.what === 'waiting' && news.waits === 'worker') finish('started');
            else if (news.what === 'waiting' && news.waits === 'press') finish('press');
            else if (news.what === 'failed') finish(null);
        }),
        session.on('op', () => {
            if (landed) finish(null);
        }),
        // Where a node inside a group is drawn starts no job.
        session.on('inside', (_kind: string, line: string) => {
            if (landed && !line.startsWith('layout ')) finish(null);
        }),
    ];
    const land = () => {
        if (landed || done) return;
        landed = true;
        wait();
    };
    return { heard, land, stop: () => finish(null) };
}

/**
 * Go back to a take, as ONE edit sent at once (its lines land between the
 * same two blocks, so the job sees one change and the kept result answers).
 * Before anything is asked the take is judged again (`judgeTakes`): an
 * input it cannot set that holds something else now, or that cannot be read
 * exactly, would be a new job, paid, and it resolves to `gone`.
 *
 * Then a backstop: once the edit has landed, the node's job is expected to
 * be answered from what was kept (`job <gen> done kept`). Should it wait for
 * a worker or start instead (`watchJob`), it is stopped at once (`cancel
 * <gen>`); should it wait for a press (every worker's kind does), nothing
 * ran and nothing is stopped. Either way the step this took is taken back
 * (only while it is the newest step, as any undo is: held back when another
 * page changed what it would take back) and dropped from the history, so
 * that no redo asks for those inputs again, and `costly` is told, for the
 * take to be dimmed: the person asked for that take, not for new inputs.
 *
 * What stays open: an input this page cannot set (a wired value, an
 * upstream picture) may change between the judging and the edit landing,
 * and a job of the node that something other than an edit starts after it
 * landed (a live node's own press) is taken for this edit's. The backstop
 * stops such a job as soon as it is heard. The engine's press rule closes
 * the rest: no worker's job runs without a press.
 */
export async function goBackToTake(
    binding: CoreGraphBinding,
    gen: string,
    kind: Kind | undefined,
    take: Take,
    names: ReadonlyMap<string, string>,
    costly?: () => void,
): Promise<BackOutcome> {
    const { holder, local } = levelOf(gen);
    const judged = await judgeTakes(binding, gen, kind, [take], new Set(names.keys()), { fresh: true });
    if (judged.get(take.key) !== null) return 'gone';
    const fed = goBackFed(binding.session, gen, kind);
    const leads = groupLeads(binding, holder);
    const seen = localTake(take, holder);
    const label = 'Back to a take';
    const job = watchJob(binding.session, gen);
    const result = await binding.applyEdit((model, claimed) => {
        const lines = goBackLines(seen, model, claimed, local, kind, names, (n) => {
            const first = referencePlace(model, local, drawnAt(holder));
            return { x: first.x, y: first.y + n * 256 };
        }, fed, leads);
        return lines.length ? lines : null;
    }, label, { holder, together: true, landed: job.land });
    if (!result.ok || !result.lines.length) {
        job.stop();
        return !result.ok ? 'refused' : 'same';
    }
    const history = useHistoryStore.getState();
    const step = history.entries[history.cursor - 1];
    const mine = step?.label === label ? step : null;
    void job.heard.then(async (what) => {
        if (what !== 'started' && what !== 'press') return;
        // A job that began is stopped first; one waiting for a press ran nothing and needs no stop.
        if (what === 'started') await binding.session.request(`cancel ${gen}`);
        if (mine) await binding.takeBackStep(mine);
        costly?.();
    });
    return 'changed';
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

/**
 * A take dragged onto the canvas: kept as a PNG, then a `picture.file` at the
 * drop point, at the level the drop was made at (`holder`, read when it was
 * let go), one step. Resolves to its store id, or null.
 */
export async function dropTakeOnCanvas(binding: CoreGraphBinding, hash: string, at: Position, holder: string | null = null): Promise<string | null> {
    const blob = await keepTake(binding.session, hash);
    if (!blob) return null;
    let id = '';
    const result = await binding.applyEdit((model, claimed) => {
        const made = addNodeLines(model, PHOTO_KIND, at, new Map(), claimed);
        id = made.id;
        made.lines[0] += ` ${PHOTO_FILE}=blob:${blob}:take.png`;
        return made.lines;
    }, `Add ${PHOTO_KIND}`, { holder });
    return result.ok && id ? storeIdOf(holder, id) : null;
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
