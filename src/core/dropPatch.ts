/**
 * A patch dropped on the canvas: a `.oj` file, or the folder "Export Patch
 * Folder" writes. All of it lands beside what is there, wired as it was, each
 * node under a name that is free, as one step of undo. From a folder come its
 * places, the sounds it names and its groups too, each group as a new one: a
 * group of that name here may be another. Its song stays behind, and the tracks
 * that play it: the song here goes on as it is.
 */

import type { Position } from '../engine/types';
import { placeInSight } from '../utils/canvasInSight';
import type { Dropped } from '../utils/droppedFiles';
import type { CoreGraphBinding, Prior } from './coreGraph';
import { blobHashes } from './coreExport';
import { freeGroupKind, GROUP_PREFIX } from './coreGroups';
import { TRACK_KIND } from './coreSong';
import { againLines, emptyOverlay, freeName, nodeSize, settle, takeCopy, type CoreModel } from './projection';
import { applyOp, docFromLines, emptyDoc, printOp, splitRef, type Addon, type CoreDoc, type Kind } from './protocol';

/** A group that came with a patch. */
interface CarriedGroup {
    patch: CoreDoc;
    layout: CoreDoc;
    /** Its `in` and `out` lines, as its manifest writes them. */
    ports: string[];
}

export interface DroppedPatch {
    file: File;
    patch: CoreDoc;
    layout: CoreDoc;
    /** Those it uses, each after the ones inside it. */
    groups: ReadonlyMap<string, CarriedGroup>;
    /** The stored bytes it names that came with it, by their hash. */
    blobs: ReadonlyMap<string, File>;
}

const lines = (text: string) => text.split(/\r?\n/);

/** A patch or a layout as a file writes it; null when it is none. */
async function read(file: File | undefined): Promise<CoreDoc | null> {
    try {
        if (!file) return null;
        const doc = docFromLines(lines(await file.text()));
        // A wire that names no port: the placing would stop at it.
        for (const ref of [...doc.wires].flat()) splitRef(ref);
        return doc;
    } catch {
        return null;
    }
}

/** The groups a patch uses among the files beside it, however deep, the innermost first. */
async function groupsOf(patch: CoreDoc, beside: (path: string) => File | undefined): Promise<Map<string, CarriedGroup>> {
    const found = new Map<string, CarriedGroup>();
    const open = new Set<string>();
    const look = async (doc: CoreDoc) => {
        for (const { kind } of doc.nodes.values()) {
            if (!kind.startsWith(GROUP_PREFIX) || open.has(kind)) continue;
            open.add(kind);
            const inside = await read(beside(`kinds/${kind}/patch.oj`));
            const manifest = await beside(`kinds/${kind}/kind.oj`)?.text().catch(() => null);
            if (!inside || !manifest) continue;
            await look(inside);
            found.set(kind, { patch: inside, layout: (await read(beside(`kinds/${kind}/patch.oj.layout`))) ?? emptyDoc(), ports: lines(manifest).filter((line) => /^(in|out)\s/.test(line)) });
        }
    };
    await look(patch);
    return found;
}

/** The patches among dropped files, and the files that belong to none. */
export async function patchesIn(dropped: readonly Dropped[]): Promise<{ patches: DroppedPatch[]; rest: Dropped[] }> {
    const at = new Map(dropped.map(({ path, file }) => [path, file]));
    const patches: DroppedPatch[] = [];
    /** The folders a patch came in, and the files that go with one: all of these are the patch's. */
    const homes: string[] = [];
    const taken = new Set<string>();
    for (const { path, file } of dropped) {
        if (!/\.oj$/i.test(path) || /(^|\/)kinds\//.test(path)) continue;
        const patch = await read(file);
        for (const [id, { kind }] of [...(patch?.nodes ?? [])]) if (kind === TRACK_KIND) applyOp(patch!, { op: 'del', id });
        if (!patch?.nodes.size) continue;
        const home = path.slice(0, path.lastIndexOf('/') + 1);
        const groups = await groupsOf(patch, (name) => at.get(home + name));
        const named = blobHashes([patch, ...[...groups.values()].map((group) => group.patch)].flatMap((doc) => [...doc.nodes.values()].flatMap((node) => [...node.sets.values()])));
        const blobs = new Map(named.flatMap((hash) => {
            const bytes = at.get(`${path}.blobs/${hash}`);
            return bytes ? [[hash, bytes] as const] : [];
        }));
        patches.push({ file, patch, layout: (await read(at.get(`${path}.layout`))) ?? emptyDoc(), groups, blobs });
        if (home) homes.push(home);
        for (const more of ['', '.layout', '.song']) taken.add(path + more);
    }
    return { patches, rest: dropped.filter(({ path }) => !taken.has(path) && !homes.some((home) => path.startsWith(home))) };
}

/** What a patch needs that is not here: add-ons that are not on, plugins not found yet, and kinds nothing here has. */
export function needsOf({ patch, groups }: DroppedPatch, addons: readonly Addon[], kinds: ReadonlyMap<string, Kind>): { addons: Addon[]; plugins: string[]; missing: string[] } {
    const needs = new Set<Addon>();
    const plugins = new Set<string>();
    const missing = new Set<string>();
    for (const { kind: id } of [patch, ...[...groups.values()].map((group) => group.patch)].flatMap((doc) => [...doc.nodes.values()])) {
        if (groups.has(id)) continue;
        // One that did not come with it: a group of that name here may be another.
        if (id.startsWith(GROUP_PREFIX)) {
            missing.add(id);
            continue;
        }
        const format = kinds.get(id)?.plugin?.format ?? /^(clap|vst3|au)\./.exec(id)?.[1];
        const addon = addons.find((one) => one.kinds.includes(id) || (format !== undefined && one.plugins.includes(format)));
        if (addon && !addon.on) needs.add(addon);
        if (kinds.has(id)) continue;
        if (addon?.plugins.length) plugins.add(id);
        // One of an add-on that is not on may come with it.
        else if (!addon || addon.on) missing.add(id);
    }
    return { addons: [...needs], plugins: [...plugins], missing: [...missing] };
}

const renamed = (doc: CoreDoc, names: ReadonlyMap<string, string>): CoreDoc => ({ nodes: new Map([...doc.nodes].map(([id, node]) => [id, { ...node, kind: names.get(node.kind) ?? node.kind }])), wires: doc.wires });

/** A patch or a layout as the lines that make it. */
const printed = (doc: CoreDoc): string[] => [
    ...[...doc.nodes].map(([id, { kind, sets }]) => printOp({ op: 'node', id, kind, sets: [...sets] })),
    ...[...doc.wires].map(([to, from]) => printOp({ op: 'wire', from, to })),
];

/** Put a patch on the canvas, its top left at a place or as near as there is room. Resolves to the store ids of its nodes, or why not. */
export async function placePatch(binding: CoreGraphBinding, dropped: DroppedPatch, at: Position, holder: string | null): Promise<{ ids: string[] } | { why: string }> {
    const { session } = binding;
    for (const [hash, file] of dropped.blobs) {
        const bytes = await file.arrayBuffer().then((buffer) => new Uint8Array(buffer), () => null);
        const kept = bytes && (await session.keepBlob(hash, bytes));
        if (!kept?.ok) return { why: kept?.reasons[0] ?? 'a sound in it could not be read' };
    }
    const label = `Add ${dropped.file.name}`;
    const names = new Map<string, string>();
    let prior: Prior | undefined;
    if (dropped.groups.size) {
        // A group is made on a node that stands for it at the top and goes again; its kind stays, for the nodes that are it.
        const made = await binding.applyEdit((model, claimed) => {
            names.clear();
            const asked: string[] = [];
            for (const [id, group] of dropped.groups) {
                const kind = freeGroupKind(model.kinds, new Set(names.values()));
                const stand = freeName(model, 'group', claimed);
                names.set(id, kind);
                asked.push(`group ${kind} ${stand}`, ...[...printed(renamed(group.patch, names)), ...printed(group.layout).map((line) => `layout ${line}`), ...group.ports].map((line) => `inside ${kind} ${line}`), `del ${stand}`);
            }
            return asked;
        }, label, { record: false });
        if (!made.ok) return { why: made.reasons[0] ?? 'the engine refused it' };
        prior = { lines: made.lines, undo: made.undo, noted: made.noted };
    }
    let ids: string[] = [];
    const result = await binding.applyEdit((model, claimed) => {
        const own: CoreModel = { kinds: model.kinds, patch: renamed(dropped.patch, names), layout: dropped.layout };
        const overlay = emptyOverlay();
        settle(own, overlay.auto);
        const clip = takeCopy(own, overlay, own.patch.nodes.keys())!;
        const edges = clip.nodes.map(({ id, kind, at: { x, y } }) => {
            const { width, height } = nodeSize(own, kind, id);
            return { right: x + width, bottom: y + height };
        });
        const size = { width: Math.max(...edges.map(({ right }) => right)) - clip.corner.x, height: Math.max(...edges.map(({ bottom }) => bottom)) - clip.corner.y };
        // Where it was let go, or the nearest place where all of it lies on no card.
        const free = placeInSight(size, holder, at);
        const made = againLines(model, clip, free.x - clip.corner.x, free.y - clip.corner.y, claimed, false);
        ids = [...made.names.values()].map((id) => (holder ? `${holder}/${id}` : id));
        return made.lines;
    }, label, { holder, prior });
    if (result.ok) return { ids };
    // Unless part of it was taken before the connection went, no step of undo holds the groups made for it: they are taken back here.
    if (prior && !result.took?.length) await binding.applyEdit(() => [...prior.undo], label, { record: false });
    return { why: result.reasons[0] ?? 'the engine refused it' };
}
