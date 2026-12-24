/**
 * The library on the core: the sounds a served project keeps (`blobs`), with
 * the tags, names and trash the person gives them kept in `libraryStore`.
 *
 * - **What is in it is the engine's.** `blobs` lists every blob the patch or
 *   its song names, wherever its bytes lie, and every file beside the patch:
 *   what was loaded, recorded or added. Each becomes a `LibraryItem` of the
 *   library {@link CORE_LIBRARY_ID}, whose id is `core:<hash>`. The engine
 *   owns the list; nothing here invents a row.
 * - **What a person says of it is the page's.** Tags, a name and
 *   the trash live on those items, so they follow the bytes (the hash) from
 *   project to project, and are undone with `recordLibraryEdit`. Syncing the list is a fact about the engine, never an undo step.
 * - **Adding** a file keeps its bytes beside the patch with `keep` (a sound the
 *   kinds cannot read is made a WAV first, as a load on a node does); **using**
 *   one is `placeSound` (`dropFiles.ts`), one step of undo.
 */

import { nodeName } from '../engine/registry';
import { useGraphStore } from '../store/graphStore';
import { TRASH, useLibraryStore, type LibraryItem } from '../store/libraryStore';
import type { CoreGraphBinding } from './coreGraph';
import type { CoreSession } from './CoreSession';
import { BLOB_MAX, blobName, parseBlobRef, sha256Hex, type StoredBlob } from './coreLive';
import { asWav, SOUND_FILE } from './coreSamples';
import { splitRef } from './protocol';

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

/** A name for a sound nothing names. */
const unnamed = (hash: string) => `Sound ${hash.slice(0, 4)}`;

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

/** A take of a recorder and a layer of a looper have their name from the first, and keep it when nothing in the patch names them. Returns what stops listening. */
export function attachTakeNames(session: CoreSession): () => void {
    const name = (constant: string) => {
        const take = parseBlobRef(constant);
        if (take) syncCoreLibrary([{ hash: take.hash, size: 0, where: 'here', name: take.name, readers: [] }]);
    };
    const offs = [session.on('recorded', (_node, constant) => name(constant)), session.on('taken', (_node, _number, constant) => name(constant))];
    return () => { for (const off of offs) off(); };
}
/** What a sound is called on the shelf: its name, without the ending of its file. */
export const shownName = (item: LibraryItem): string => item.fileName.replace(SOUND_FILE, '');

/** The tags a person gave a sound. */
export const tagsOf = (item: LibraryItem): string[] => item.tags.filter((tag) => tag !== TRASH);

/** A tag as it is typed: one word. */
const typed = (tag: string) => `#${tag.trim().replace(/\s+/g, '-')}`;

/** A sound's name and tags as they are typed in one field: `Kick 808 #drums #dark`. */
export const wordsOf = (item: LibraryItem): string => [shownName(item), ...tagsOf(item).map(typed)].join(' ');

/**
 * Call a sound what was typed: every `#word` is a tag, the rest its name. Only
 * the library shows it; the patch's name for it stays as it is. No name gives
 * back the patch's.
 */
export function callSound(id: string, words: string): void {
    const { items, updateItem } = useLibraryStore.getState();
    const item = items[id];
    const hash = hashOfItem(id);
    if (!item || !hash) return;
    const had = tagsOf(item);
    const tags = [...words.matchAll(/(?:^|\s)#([^\s#]+)/g)].map(([, word]) => had.find((tag) => typed(tag) === `#${word}`) ?? word!).filter((tag) => tag !== TRASH);
    const name = words.replace(/(^|\s)#[^\s#]*/g, ' ').trim().replace(/\s+/g, ' ');
    updateItem(id, {
        fileName: name === shownName(item) ? item.fileName : name || item.relativePath || unnamed(hash),
        tags: [...new Set(tags), ...item.tags.filter((tag) => tag === TRASH)],
    });
}

/** What the file of a blob is called: as the patch says, else as it was when it was added. Empty when nobody said. */
export const fileOf = (blob: StoredBlob): string => blob.name || useLibraryStore.getState().items[itemIdOf(blob.hash)]?.relativePath || '';

/** Whether the patch or its song plays a sound. */
export const inUse = (blob: StoredBlob): boolean => blob.readers.length > 0 || blob.name !== '';

/** Where a sound is in use, in words: the cards that play it, or the song. */
export function placesOf(blob: StoredBlob): string {
    const { nodes } = useGraphStore.getState();
    const cards = new Set(blob.readers.map((reader) => nodes.get(splitRef(reader)[0])).flatMap((node) => (node ? [nodeName(node)] : [])));
    return cards.size ? `On ${[...cards].join(', ')}` : 'In the song';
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
 * search and the tag, sorted by name. What was taken off the shelf is left out,
 * unless this project plays it. Missing ones come first, since they want a hand.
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
        if (!item || (item.tags.includes(TRASH) && !inUse(blob))) continue;
        if (tag && !item.tags.includes(tag)) continue;
        const row = { item, blob };
        if (matchesSearch(row, query)) rows.push(row);
    }
    const missing = (row: CoreLibraryRow) => (row.blob.where === 'missing' ? 0 : 1);
    return rows.sort((a, b) => missing(a) - missing(b) || a.item.fileName.localeCompare(b.item.fileName, undefined, { numeric: true }));
}

/** The constant an input is set to for a row: `blob:<hash>:<name>`. */
export function constantOf(row: Pick<CoreLibraryRow, 'blob' | 'item'>): string {
    // Every sound that is kept is a WAV, whatever its file was and whatever a person calls it.
    return `blob:${row.blob.hash}:${blobName(shownName(row.item))}.wav`;
}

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
        // The name and the length are the page's to keep: nothing in the patch names it yet.
        const id = itemIdOf(hash);
        syncCoreLibrary([{ hash, size: made.bytes.length, where: 'here', name: made.name, readers: [] }]);
        const item = useLibraryStore.getState().items[id];
        if (item) {
            useLibraryStore.getState().updateItem(id, {
                // As the file is written, not as a patch writes it; a name a person gave it stays.
                fileName: item.fileName === item.relativePath ? file.name : item.fileName,
                duration: made.wav.rate > 0 ? made.wav.frames / made.wav.rate : 0,
                sampleRate: made.wav.rate,
                channels: made.wav.channels,
            });
            // It was taken off the shelf once, and is brought again.
            useLibraryStore.getState().restoreItem(id);
        }
        results.push({ file: file.name, hash });
    }
    return results;
}

/** Set a `bytes` input of a node to a row's bytes, one step of undo. */
export function loadOnNode(binding: CoreGraphBinding, nodeId: string, port: string, row: Pick<CoreLibraryRow, 'blob' | 'item'>): Promise<boolean> {
    return binding.setInput(nodeId, port, constantOf(row), `Load ${row.item.fileName}`);
}
