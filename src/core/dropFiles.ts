/**
 * Files dropped on the canvas. Each becomes a node of the kind that opens it,
 * where it was let go. When the add-on with that kind is not on, the file waits
 * there as the node it is about to become and asks (`AddonAsks`), unless the
 * person said always: then the add-on is added and the node is just there.
 *
 * One way in for every file: its bytes are kept beside the patch (a sound as a
 * WAV the kinds read, a picture as a PNG or JPEG) and the node's input names
 * them; a ComfyUI workflow is a node of its own, and a picture ComfyUI made is
 * its workflow with that picture made already, or just a picture when ComfyUI is
 * closed. Sounds dropped together may be one sampler (`dropSounds.ts`). Files
 * dropped together are one step of undo per add-on. A zip is the
 * folder it holds (`unzipped.ts`). Notes go into the song (`dropSong.ts`). A
 * patch (`dropPatch.ts`) asks once for all it needs. Plugins (`dropPlugin.ts`)
 * are installed by the desktop app, which asks in the system's own dialog.
 */

import { toast } from 'sonner';
import { create } from 'zustand';
import { openAsk } from '../components/Ask/openAsk';
import { showWhole } from '../components/Canvas/showWhole';
import type { Position } from '../engine/types';
import { useCanvasNavigationStore } from '../store/canvasNavigationStore';
import { useGraphStore } from '../store/graphStore';
import { droppedFiles } from '../utils/droppedFiles';
import { unzipped } from '../utils/unzipped';
import { stepBackForCards } from '../utils/stepBack';
import { addAddon, COMFY_PICTURE, isAddonOn, openerOf, setAlways, type Opener } from './addons';
import type { CoreGraphBinding } from './coreGraph';
import { BLOB_MAX, blobName, parseBlobRef, sha256Hex } from './coreLive';
import { askPromptFocus } from './corePictures';
import { useCoreRuntime } from './coreRuntime';
import { wavRoot } from './coreSampler';
import { asWav, WAV_KINDS } from './coreSamples';
import { asStill } from './coreStills';
import { inWebCore } from './coreSwitch';
import { importWorkflow, OPENS_WORKFLOW } from './coreWorkflows';
import { GROUP_PREFIX, parseLeadConnection } from './coreGroups';
import { goesOnAWire } from './kindActions';
import { findPlugins } from './corePlugins';
import { tauriBridge } from './desktopBridge';
import { needsOf, patchesIn, placePatch, type DroppedPatch } from './dropPatch';
import { dropInSong, OPENS_SONG } from './dropSong';
import { intoPads, nodesOfSounds, soundInput, type KeptSound } from './dropSounds';
import { cameIn, installPlugins, pluginsIn, wordsFor, type DroppedPlugin } from './dropPlugin';
import { patchAfter } from './joins';
import { PHOTO_KIND } from './pictureRefs';
import { joinLines } from './playsAtOnce';
import { addNodeLines } from './projection';
import { quoteText, splitRef, type Addon, type CoreDoc } from './protocol';

/** A file that was not taken, with why. */
interface NotTaken {
    file: File;
    why: string;
}

/** Files waiting on the canvas for an answer, or saying why they were not taken. */
export interface AddonAsk {
    id: string;
    at: Position;
    holder: string | null;
    files: File[];
    /** The add-ons to add first. */
    needs: readonly Addon[];
    /** Make them nodes, once those are there. */
    place: (binding: CoreGraphBinding) => Promise<NotTaken[]>;
    /** `asking` waits for the person, `adding` for the engine; the others only say something and leave. */
    state: 'asking' | 'adding' | 'desktop' | 'unknown' | 'failed';
    why?: string;
}

export const useAddonAsks = create<{ asks: readonly AddonAsk[] }>(() => ({ asks: [] }));

let count = 0;

function put(ask: Omit<AddonAsk, 'id'>): AddonAsk {
    const made = { ...ask, id: `ask-${++count}` };
    useAddonAsks.setState(({ asks }) => ({ asks: [...asks, made] }));
    return made;
}

const change = (id: string, now: Partial<AddonAsk>) =>
    useAddonAsks.setState(({ asks }) => ({ asks: asks.map((ask) => (ask.id === id ? { ...ask, ...now } : ask)) }));

/** Take an ask off the canvas; its files are let go. */
export const dismissAsk = (id: string) => useAddonAsks.setState(({ asks }) => ({ asks: asks.filter((ask) => ask.id !== id) }));

/** How far apart nodes made by one drop stand, top to top. */
const STEP = 280;

const SAMPLE = 'audio.sample';
const SAMPLER = 'audio.sampler';

/** A page's engine runs nothing of the computer. */
const opensOnDesktop = ({ addon }: Opener) => inWebCore() && addon.desktop;

/** The node a file becomes once its bytes are kept: its kind, and what is set on it. */
interface Becomes {
    kind: string;
    set: string;
    /** What is known of a sound, which may share a node with others ({@link nodesOfSounds}). */
    sound?: KeptSound;
}

/** The longest text an input takes from a file: a song's words are a few thousand characters. */
const TEXT_MAX = 256 * 1024;

/** Keep a file's bytes for the input its opener names, or write its text into one that takes a text, or say why not. */
async function becomes(binding: CoreGraphBinding, file: File, into: string): Promise<Becomes | { why: string }> {
    if (into === OPENS_WORKFLOW) {
        const taken = await importWorkflow(binding.session, file);
        return 'kind' in taken ? { ...taken, set: '' } : taken;
    }
    const [kind, port] = splitRef(into);
    if (file.size > BLOB_MAX) return { why: 'larger than 256 MiB' };
    if (binding.session.kinds.get(kind)?.in.some(({ name, type }) => name === port && type === 'text')) {
        if (file.size > TEXT_MAX) return { why: 'larger than 256 KiB' };
        const text = await file.text().catch(() => null);
        return text === null ? { why: 'the file could not be read' } : { kind, set: `${port}=${quoteText(text.replace(/\r\n?/g, '\n').trim())}` };
    }
    const raw = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
    if (!raw) return { why: 'the file could not be read' };
    const made: { bytes: Uint8Array; name: string; wav?: { frames: number; rate: number } } | string = WAV_KINDS.has(kind) ? await asWav(raw, file.name) : kind === PHOTO_KIND ? await asStill(raw, file.name) : { bytes: raw, name: blobName(file.name) };
    if (typeof made === 'string') return { why: made };
    const hash = await sha256Hex(made.bytes);
    const kept = await binding.session.keepBlob(hash, made.bytes);
    const constant = `blob:${hash}:${made.name}`;
    const sound = kind === SAMPLE && made.wav ? { name: file.name, constant, seconds: made.wav.frames / made.wav.rate, root: wavRoot(made.bytes) } : undefined;
    return kept.ok ? { kind, set: `${port}=${constant}`, sound } : { why: kept.reasons[0] ?? 'the engine did not keep it' };
}

/** What opens a file here. A picture's workflow is taken in at once: only then is it known whether the picture is that or just a picture. */
async function openerHere(binding: CoreGraphBinding, file: File, addons: readonly Addon[]): Promise<{ opener: Opener | null; kind?: string }> {
    const opener = await openerOf(file, addons, inWebCore());
    if (opener?.opens.like !== COMFY_PICTURE) return { opener };
    const taken = await importWorkflow(binding.session, file);
    return 'kind' in taken ? { opener, ...taken } : { opener: await openerOf(file, addons, true) };
}

/** Choose what was just made, unless the canvas shows another level by now. */
function choose(ids: readonly string[], holder: string | null) {
    if (useCanvasNavigationStore.getState().currentViewNodeId !== holder) return;
    useGraphStore.setState({ selectedNodeIds: new Set(ids), selectedConnectionIds: new Set() });
}

interface Wanted {
    kind: string;
    set?: string;
    byHand?: boolean;
}

/** What to make at a level, once it is read: nodes, and what is set on one that is there. */
type Making = (patch: CoreDoc) => { wanted: readonly Wanted[]; set?: { id: string; lines: string[] } };

/** Put nodes under one another on the canvas, joined to what plays there ({@link joinLines}), as one step of undo, and choose them. */
async function nodes(binding: CoreGraphBinding, making: Making, label: string, at: Position, holder: string | null): Promise<{ ids: string[] } | { why: string }> {
    let ids: string[] = [];
    const result = await binding.applyEdit((model, claimed) => {
        const reserved = new Set(claimed);
        const { wanted, set: there } = making(model.patch);
        ids = there ? [holder ? `${holder}/${there.id}` : there.id] : [];
        let patch = model.patch;
        return [...there?.lines ?? [], ...wanted.flatMap(({ kind, set, byHand }, n) => {
            const { id, lines } = addNodeLines({ ...model, patch }, kind, { x: at.x, y: at.y + n * STEP }, new Map(), reserved);
            if (set) lines[0] += ` ${set}`;
            reserved.add(id);
            ids.push(holder ? `${holder}/${id}` : id);
            patch = patchAfter(patch, lines);
            const joined = joinLines({ ...model, patch }, reserved, id, byHand);
            patch = patchAfter(patch, joined);
            return [...lines, ...joined];
        })];
    }, label, { holder });
    if (!result.ok) return { why: result.reasons[0] ?? 'the engine refused it' };
    choose(ids, holder);
    // They stand under one another: with the last, all are in sight.
    if (useCanvasNavigationStore.getState().currentViewNodeId === holder) stepBackForCards([ids.at(-1)!]);
    return { ids };
}

/** A card of a level by its name there. */
const localId = (card: string | undefined, holder: string | null) => (holder && card?.startsWith(`${holder}/`) ? card.slice(holder.length + 1) : card);

/** Sounds as what they are together: more pads of the card they were let go on, when that has pads and room, and nodes of their own. */
const soundsOn = (card: string | undefined, holder: string | null, sounds: readonly KeptSound[]): Making => (patch) => {
    const id = localId(card, holder);
    const sets = id === undefined ? undefined : patch.nodes.get(id);
    if (sets?.kind !== SAMPLER) return { wanted: nodesOfSounds(sounds) };
    const { set, rest } = intoPads(sets.sets, (port) => patch.wires.has(`${id}.${port}`), sounds);
    return { wanted: nodesOfSounds(rest), set: set.length ? { id: id!, lines: set.map(([port, value]) => `set ${id}.${port} ${value}`) } : undefined };
};

/**
 * Put a sound the project keeps where it plays, as one step of undo, and choose
 * the card: into the sample or sampler it was let go on (`card`), as one more
 * of its pads, else as a card of its own. Resolves to the card, or null when refused.
 */
export async function placeSound(binding: CoreGraphBinding, constant: string, at: Position, holder: string | null, card?: string): Promise<string | null> {
    const name = parseBlobRef(constant)?.name;
    if (name === undefined) return null;
    const addon = binding.session.kinds.get(SAMPLE)?.addon;
    const refused = addon && !isAddonOn(addon) ? await addAll([{ id: addon }]) : undefined;
    const made = refused ? { why: refused } : await nodes(binding, (patch) => {
        const id = localId(card, holder);
        const node = id === undefined ? undefined : patch.nodes.get(id);
        const input = node && soundInput(node.kind, node.sets);
        if (input && !patch.wires.has(`${id}.${input}`)) return { wanted: [], set: { id: id!, lines: [`set ${id}.${input} ${constant}`] } };
        // One sound let go on pads is meant for them, however long it is.
        return soundsOn(card, holder, [{ name, constant, seconds: 0, root: null }])(patch);
    }, `Add ${name}`, at, holder);
    if ('ids' in made) return made.ids[0]!;
    toast.error(made.why);
    return null;
}

/** Make a node for each file, or of sounds what they are together, as one step of undo, and choose them. `kinds` has the files taken in already. Returns the files not taken, with why. */
async function place(binding: CoreGraphBinding, files: readonly File[], opener: Opener, at: Position, holder: string | null, kinds: ReadonlyMap<File, string>, card?: string): Promise<NotTaken[]> {
    const failed: NotTaken[] = [];
    const taken: Array<Becomes & { file: File }> = [];
    for (const file of files) {
        const kind = kinds.get(file);
        const one = kind ? { kind, set: '' } : await becomes(binding, file, opener.opens.into);
        if ('kind' in one) taken.push({ file, ...one });
        else failed.push({ file, why: one.why });
    }
    if (!taken.length) return failed;
    const sounds = taken.flatMap(({ sound }) => sound ?? []);
    const made = await nodes(binding, sounds.length === taken.length ? soundsOn(card, holder, sounds) : () => ({ wanted: taken }), taken.length === 1 ? `Add ${taken[0]!.file.name}` : `Add ${taken.length} files`, at, holder);
    if ('why' in made) return [...failed, ...taken.map(({ file }) => ({ file, why: made.why }))];
    if (opener.opens.into === OPENS_WORKFLOW) askPromptFocus(made.ids[0]!);
    return failed;
}

/** What cannot be opened here has nothing to place. */
const nothing = async () => [];

/** Say on the canvas, where they were let go, which files were not taken. */
const sayFailed = (failed: readonly NotTaken[], at: Position, holder: string | null) =>
    failed.forEach(({ file, why }, n) => put({ files: [file], needs: [], place: nothing, at: { x: at.x, y: at.y + n * STEP }, holder, state: 'failed', why }));

/** Files that become nodes together. */
interface Together {
    files: File[];
    /** How many nodes high the room is that they need. */
    rows: number;
    needs: readonly Addon[];
    /** Set when they cannot be opened here: what to say of them instead. */
    not?: { state: 'desktop' | 'unknown' } | { state: 'failed'; why: string };
    place: (binding: CoreGraphBinding, at: Position, holder: string | null) => Promise<NotTaken[]>;
}

function patchTogether(dropped: DroppedPatch, addons: readonly Addon[], binding: CoreGraphBinding): Together {
    const { file, layout, patch } = dropped;
    const { addons: needs, plugins, missing } = needsOf(dropped, addons, binding.session.kinds);
    const tall = [...layout.nodes].filter(([id]) => patch.nodes.has(id)).map(([, { sets }]) => Number(sets.get('y'))).map((y) => (Number.isFinite(y) ? y : 0));
    return {
        files: [file],
        rows: tall.length ? Math.ceil((Math.max(...tall) - Math.min(...tall)) / STEP) + 1 : 2,
        needs,
        not: missing.some((id) => id.startsWith(GROUP_PREFIX)) ? { state: 'failed', why: 'its groups are missing: drop the whole folder it was in' }
            : missing.length ? { state: 'failed', why: `it needs ${missing.join(', ')}` } : inWebCore() && needs.some((addon) => addon.desktop) ? { state: 'desktop' } : undefined,
        place: async (bound, at, holder) => {
            // Their format may have come in only now, or they were installed since the last look.
            if (plugins.length) await findPlugins();
            const lacks = plugins.filter((id) => !bound.session.kinds.has(id));
            if (lacks.length) return [{ file, why: `it needs ${lacks.join(', ')}` }];
            const placed = await placePatch(bound, dropped, at, holder);
            if ('why' in placed) return [{ file, why: placed.why }];
            choose(placed.ids, holder);
            // Once its cards are drawn, for their size.
            requestAnimationFrame(() => useCanvasNavigationStore.getState().currentViewNodeId === holder && showWhole());
            return [];
        },
    };
}

/** The cable something was let go on, when a sound effect can go into it: not a lead of a group's panel, which is no wire of the patch. */
const soundWire = (wire: string | undefined) => (wire && !parseLeadConnection(wire) && useGraphStore.getState().connections.get(wire)?.type === 'audio' ? wire : null);

function pluginsTogether(plugins: DroppedPlugin[][], on: string | undefined): Together {
    const files = plugins.map(([first]) => first!.file);
    const bridge = inWebCore() ? null : tauriBridge();
    return {
        files,
        rows: 1,
        needs: [],
        not: bridge ? undefined : { state: 'desktop' },
        place: async (binding, at, holder) => {
            if (!bridge) return [];
            // The system asks; meanwhile they stand where they were let go.
            const waits = put({ files, needs: [], place: nothing, at, holder, state: 'adding' });
            const here = () => useCanvasNavigationStore.getState().currentViewNodeId === holder;
            // Chosen, the cable shows where it will go, and takes the one that is picked among many.
            const choosesWire = () => soundWire(on) && here() && useGraphStore.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set([on!]) });
            choosesWire();
            const { kinds, refused } = await installPlugins(binding, plugins, bridge);
            dismissAsk(waits.id);
            const failed = refused.flatMap(([name, why]) => {
                const file = plugins.flat().find((plugin) => plugin.file.name === name)?.file;
                return file ? [{ file, why }] : [];
            });
            const [kind, ...others] = kinds;
            if (!kind) return failed;
            const wire = soundWire(on);
            if (others.length) {
                // The person picks among them where they were let go.
                if (here()) {
                    choosesWire();
                    openAsk({ at, words: wordsFor(kinds) });
                }
            } else if (wire && goesOnAWire(kind)) {
                const into = useGraphStore.getState().connections.get(wire)!.targetNodeId;
                const id = await binding.insertKind(kind.id, wire);
                if (id) choose([id], holder);
                if (id && here()) stepBackForCards([id, into]);
            } else {
                const made = await nodes(binding, () => ({ wanted: [{ kind: kind.id }] }), `Add ${files[0]!.name}`, at, holder);
                if ('why' in made) failed.push({ file: files[0]!, why: made.why });
            }
            return failed;
        },
    };
}

/** Files, or what a drag let go, on the canvas at a place, or there on a cable or a card (`onto`), at the level it showed then. */
export async function dropFiles(source: DataTransfer | readonly File[], at: Position, holder: string | null, onto: { wire?: string; card?: string } = {}): Promise<void> {
    const binding = useCoreRuntime.getState().binding;
    if (!binding) return;
    const dropped = await unzipped(Array.isArray(source) ? source.map((file: File) => ({ path: file.name, file })) : await droppedFiles(source as DataTransfer));
    // The state as the engine has it now, not as a page last heard it.
    const said = await binding.session.addons().catch((error: Error) => error);
    if (said instanceof Error) return sayFailed(dropped.map(({ file }) => ({ file, why: said.message })), at, holder);
    const { patches, rest: others } = await patchesIn(dropped);
    const { plugins, rest } = pluginsIn(others, said.addons);
    const groups: Together[] = [...patches.map((patch) => patchTogether(patch, said.addons, binding)), ...(plugins.length ? [pluginsTogether(plugins, onto.wire)] : [])];
    const byInput = new Map<string, Together>();
    const kinds = new Map<File, string>();
    const opened: Array<{ from: string | null; file: File; opener: Opener | null }> = [];
    for (const { path, file } of rest) {
        const { opener, kind } = await openerHere(binding, file, said.addons);
        if (kind) kinds.set(file, kind);
        opened.push({ from: cameIn(path), file, opener });
    }
    // Of a folder or a zip, what nothing opens is said only when nothing else of it is taken.
    const useful = new Set(opened.flatMap(({ from, opener }) => (opener && from !== null ? from : [])));
    for (const { from, file, opener } of opened) {
        if (!opener && from !== null && useful.has(from)) continue;
        const key = opener?.opens.into ?? '';
        let group = byInput.get(key);
        if (!group) {
            const files: File[] = [];
            group = {
                files,
                rows: 0,
                needs: opener && !opener.addon.on ? [opener.addon] : [],
                not: !opener ? { state: 'unknown' } : opensOnDesktop(opener) ? { state: 'desktop' } : undefined,
                place: key === OPENS_SONG ? () => dropInSong(files, onto.card) : opener ? (bound, here, level) => place(bound, files, opener, here, level, kinds, onto.card) : nothing,
            };
            byInput.set(key, group);
            groups.push(group);
        }
        group.files.push(file);
        group.rows = group.not ? 1 : key === OPENS_SONG ? 0 : group.files.length;
    }
    // How many cards sounds become is known once they are read: they stand below the rest.
    const sounds = byInput.get(`${SAMPLE}.sample`);
    if (sounds) groups.push(...groups.splice(groups.indexOf(sounds), 1));
    let row = 0;
    for (const { files, rows, needs, not, place: placeAt } of groups) {
        const here = { x: at.x, y: at.y + row * STEP };
        const ask = { files, needs, at: here, holder, place: (bound: CoreGraphBinding) => placeAt(bound, here, holder) };
        // The room its nodes will need, also once the person says yes.
        row += rows;
        if (not) put({ ...ask, ...not });
        else if (needs.length && !said.always) put({ ...ask, state: 'asking' });
        else {
            const refused = await addAll(needs);
            if (refused) put({ ...ask, state: 'failed', why: refused });
            else sayFailed(await ask.place(binding), here, holder);
        }
    }
}

/** Add add-ons, up to the first that is refused: why it is. */
async function addAll(addons: ReadonlyArray<Pick<Addon, 'id'>>): Promise<string | undefined> {
    for (const { id } of addons) {
        const added = await addAddon(id);
        if (!added.ok) return added.reasons[0] ?? 'the engine refused it';
    }
    return undefined;
}

/** The person said yes, or always, to files that wait: their add-ons are added and they become their nodes. */
export async function acceptAsk(id: string, always = false): Promise<void> {
    const ask = useAddonAsks.getState().asks.find((one) => one.id === id);
    const binding = useCoreRuntime.getState().binding;
    if (ask?.state !== 'asking' || !binding) return;
    change(id, { state: 'adding' });
    const refused = await addAll(ask.needs);
    if (refused) return change(id, { state: 'failed', why: refused });
    if (always) {
        const kept = await setAlways(true);
        if (!kept.ok) toast.error(kept.reasons[0] ?? 'Always was not kept');
    }
    const failed = await ask.place(binding);
    dismissAsk(id);
    sayFailed(failed, ask.at, ask.holder);
}
