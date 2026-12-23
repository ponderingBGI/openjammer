/**
 * The library on the core: the samples a served project keeps (`blobs`), with
 * the tags, pins, names and trash the person gives them kept where the old
 * library kept them, in `libraryStore` and its own storage.
 *
 * - **What is in it is the engine's.** `blobs` lists every blob the patch or
 *   its song names, wherever its bytes lie, and every file beside the patch:
 *   what was loaded, recorded or added. Each becomes a `LibraryItem` of the
 *   library {@link CORE_LIBRARY_ID}, whose id is `core:<hash>`. The engine
 *   owns the list; nothing here invents a row.
 * - **What a person says of it is the page's.** Tags, pinned tags, a name and
 *   the trash live on those items, so they follow the bytes (the hash) from
 *   project to project, and are undone with `recordLibraryEdit` as on the old
 *   card. Syncing the list is a fact about the engine, never an undo step.
 * - **Adding** a file keeps its bytes beside the patch with `keep` (a sound the
 *   kinds cannot read is made a WAV first, as a load on a node does); **using**
 *   one sets a `bytes` input to its constant, one step of undo; **dropping** one
 *   on the canvas adds an `audio.sample` that plays it, one step of undo.
 */

import { useLibraryStore, type LibraryItem } from '../store/libraryStore';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreSession } from './CoreSession';
import { BLOB_MAX, blobName, parseBlobRef, sha256Hex, type StoredBlob } from './coreLive';
import { asWav, shapeOf, SOUND_FILE, type Shape } from './coreSamples';
import { scopeOf, splitStoreId } from './coreGroups';
import { isBlobConstant } from './nodeKeys';

/** The library the core's blobs are items of, in `libraryStore`. */
export const CORE_LIBRARY_ID = 'core-blobs';

/** The id of the item that stands for a hash. */
export const itemIdOf = (hash: string) => `core:${hash}`;

/** The hash an item of the core library stands for, or null for any other item. */
export function hashOfItem(id: string): string | null {
    return /^core:([0-9a-f]{64})$/.exec(id)?.[1] ?? null;
}

/** What a row of the library says, beyond its item: where its bytes are and what reads them. */
export interface CoreLibraryRow {
    item: LibraryItem;
    blob: StoredBlob;
}

/** A name for a blob nothing names: its hash, cut short. */
const unnamed = (hash: string) => `blob ${hash.slice(0, 12)}…`;

/**
 * Bring the library's items up to what the engine listed: an item for each
 * blob, its status (`missing` when its bytes are not here) and size, and its
 * name when the patch gives one and the person did not. Tags, names and the
 * trash the person set stay. Not an undo step.
 */
export function syncCoreLibrary(list: readonly StoredBlob[], now = Date.now()): void {
    const state = useLibraryStore.getState();
    const items = { ...state.items };
    let changed = false;
    for (const blob of list) {
        const id = itemIdOf(blob.hash);
        const was = items[id];
        const status: LibraryItem['status'] = blob.where === 'missing' ? 'missing' : 'available';
        // `relativePath` holds the name the patch gives it. A name the person
        // gave (one that is not that) stays; else the patch's, else the one it had.
        const renamed = was !== undefined && was.fileName !== (was.relativePath || unnamed(blob.hash));
        const fileName = renamed ? was.fileName : blob.name || was?.relativePath || was?.fileName || unnamed(blob.hash);
        const relativePath = blob.name || was?.relativePath || '';
        const next: LibraryItem = was
            ? { ...was, status, fileName, relativePath, fileSize: blob.size || was.fileSize }
            : {
                id,
                libraryId: CORE_LIBRARY_ID,
                fileName,
                relativePath,
                duration: 0,
                sampleRate: 0,
                channels: 0,
                format: /\.(\w+)$/.exec(blob.name)?.[1]?.toLowerCase() ?? 'wav',
                hasWaveform: false,
                tags: [],
                favorite: false,
                addedAt: now,
                fileSize: blob.size,
                lastModified: 0,
                status,
            };
        if (!was || was.status !== next.status || was.fileName !== next.fileName || was.relativePath !== next.relativePath || was.fileSize !== next.fileSize) {
            items[id] = next;
            changed = true;
        }
    }
    if (changed) useLibraryStore.setState({ items });
}

/** A take a recorder made has its name from the first: nothing in the patch names it yet. Returns what stops listening. */
export function attachTakeNames(session: CoreSession): () => void {
    return session.on('recorded', (_node, constant) => {
        const take = parseBlobRef(constant);
        if (take) syncCoreLibrary([{ hash: take.hash, size: 0, where: 'here', name: take.name, readers: [] }]);
    });
}

/**
 * Give an item of the core library a name of the person's own, shown in the
 * library; the patch's name for it stays as it is. An empty name gives back the patch's.
 */
export function renameCoreItem(id: string, name: string): void {
    const item = useLibraryStore.getState().items[id];
    const hash = hashOfItem(id);
    if (!item || !hash) return;
    useLibraryStore.getState().updateItem(id, { fileName: name.trim() || item.relativePath || unnamed(hash) });
}

/** Whether a row matches a search: its name or any of its tags holds the words, case aside. */
function matchesSearch(row: CoreLibraryRow, query: string): boolean {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (!words.length) return true;
    const hay = [row.item.fileName, row.blob.name, ...row.item.tags].join(' ').toLowerCase();
    return words.every((word) => hay.includes(word));
}

/**
 * The rows to show: the engine's list joined with the items, filtered by the
 * search and the tag (`trash` shows the trash and only the trash), sorted by
 * name. Missing ones first, since they want a hand.
 */
export function libraryRows(
    list: readonly StoredBlob[],
    items: Readonly<Record<string, LibraryItem>>,
    query: string,
    tag: string | null,
): CoreLibraryRow[] {
    const rows: CoreLibraryRow[] = [];
    for (const blob of list) {
        const item = items[itemIdOf(blob.hash)];
        if (!item) continue;
        const trashed = item.tags.includes('trash');
        if (tag === 'trash' ? !trashed : trashed) continue;
        if (tag && tag !== 'trash' && !item.tags.includes(tag)) continue;
        const row = { item, blob };
        if (matchesSearch(row, query)) rows.push(row);
    }
    const missing = (row: CoreLibraryRow) => (row.blob.where === 'missing' ? 0 : 1);
    return rows.sort((a, b) => missing(a) - missing(b) || a.item.fileName.localeCompare(b.item.fileName));
}

/** The constant an input is set to for a row: `blob:<hash>:<name>`. */
export function constantOf(row: Pick<CoreLibraryRow, 'blob' | 'item'>): string {
    const name = blobName(row.blob.name || row.item.fileName || 'sample.wav');
    return `blob:${row.blob.hash}${name ? `:${name}` : ''}`;
}

/** The shapes of what was added on this page, for rows whose bytes the engine does not hand out. */
const addedShapes = new Map<string, Shape>();

/** The shape of a blob added on this page, if it was. */
export const addedShape = (hash: string): Shape | undefined => addedShapes.get(hash);

/** What became of one file added to the library. */
type AddResult = { file: string; hash: string } | { file: string; why: string };

/**
 * Add files to the library: each sound file as the kinds read it (a WAV of
 * 16-bit whole numbers or 32-bit floats as it is, anything else the browser
 * decodes made one), kept beside the patch with `keep`. Files that are not
 * sound are left out and said. Resolves once each is kept or refused.
 */
export async function addToLibrary(session: CoreSession, files: readonly File[], progress?: (file: string) => void): Promise<AddResult[]> {
    const results: AddResult[] = [];
    for (const file of files) {
        progress?.(file.name);
        if (!SOUND_FILE.test(file.name) && !file.type.startsWith('audio/')) {
            results.push({ file: file.name, why: 'not a sound file' });
            continue;
        }
        if (file.size > BLOB_MAX) {
            results.push({ file: file.name, why: 'larger than a blob may be (256 MiB)' });
            continue;
        }
        // A file that cannot be read is said, and the others are still added.
        const made = await file.arrayBuffer().then(
            (bytes) => asWav(new Uint8Array(bytes), file.name),
            (error: unknown) => `could not be read: ${error instanceof Error ? error.message : String(error)}`,
        );
        if (typeof made === 'string') {
            results.push({ file: file.name, why: made });
            continue;
        }
        const hash = await sha256Hex(made.bytes);
        const answer = await session.keepBlob(hash, made.bytes);
        if (!answer.ok) {
            results.push({ file: file.name, why: answer.reasons.join('; ') || 'the engine did not keep it' });
            continue;
        }
        addedShapes.set(hash, shapeOf(made.wav));
        // The name and the length are the page's to keep: nothing in the patch names it yet.
        const id = itemIdOf(hash);
        syncCoreLibrary([{ hash, size: made.bytes.length, where: 'here', name: made.name, readers: [] }]);
        if (useLibraryStore.getState().items[id]) {
            useLibraryStore.getState().updateItem(id, {
                duration: made.wav.rate > 0 ? made.wav.frames / made.wav.rate : 0,
                sampleRate: made.wav.rate,
                channels: made.wav.channels,
            });
        }
        results.push({ file: file.name, hash });
    }
    return results;
}

/** Set a `bytes` input of a node to a row's bytes, one step of undo. */
export function loadOnNode(binding: CoreGraphBinding, nodeId: string, port: string, row: Pick<CoreLibraryRow, 'blob' | 'item'>): Promise<boolean> {
    return binding.setInput(nodeId, port, constantOf(row), `Load ${row.item.fileName}`);
}

/** The first `bytes` input of a node that a sample fits, by its kind (`sample`, a zone, an impulse). */
export function sampleInputOf(binding: CoreGraphBinding, nodeId: string): string | null {
    // A node inside a group (`g/sample`) is looked up at its own level.
    const { holder, local } = splitStoreId(nodeId);
    const node = scopeOf(binding.model(), binding.session.insides, holder)?.model.patch.nodes.get(local);
    const kind = node ? binding.session.kinds.get(node.kind) : undefined;
    const port = kind?.in.find((p) => p.flow === 'value' && p.type === 'bytes' && p.name !== 'state');
    return port?.name ?? null;
}

/**
 * Drop a row on the canvas: a new `audio.sample` that plays it, where it was
 * let go, at the level the canvas shows (inside a group too), as one step of
 * undo. Resolves to its store id, or null when refused.
 */
export async function dropOnCanvas(binding: CoreGraphBinding, constant: string, at: { x: number; y: number }): Promise<string | null> {
    if (!isBlobConstant(constant)) return null;
    return binding.addKind('audio.sample', at, new Map(), new Map([['sample', constant]]));
}
