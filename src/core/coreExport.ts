/**
 * The served patch, written out as a core project a person keeps: the patch
 * file, its layout, its song and the stored bytes it names, in the folder
 * layout `oj` reads (`patch.oj`, `patch.oj.layout`, `patch.oj.song`,
 * `patch.oj.blobs/<hash>`), and the
 * groups the patch uses (`kinds/<kind>/`: a kind made of a patch, kept beside
 * the patch).
 *
 * In the desktop app the app copies the project folder itself
 * (`exportDesktopProject`). In a browser the page asks the engine for each
 * part and writes them into a folder the person picks; a browser that cannot
 * pick a folder downloads the patch and its layout, and says that the stored
 * bytes stayed behind.
 */

import { isSwitch } from './passes';
import type { CoreSession } from './CoreSession';
import { fetchBlob } from './coreSamples';
import { isGroupKind, patchKindsIn, portLine } from './coreGroups';
import { docFromLines, parseKind, splitRef, type CoreDoc, type Kind } from './protocol';

/** One file of an exported project, at its path inside the project folder. */
interface ProjectFile {
    path: string;
    bytes: Uint8Array;
}

/** A project ready to write: its files, and the stored bytes the engine did not have. */
interface CollectedProject {
    files: ProjectFile[];
    /** Hashes the patch names whose bytes the engine does not hold. */
    missing: string[];
}

const BLOB_REF = /blob:([0-9a-f]{64})/g;

/** The hashes a patch's lines name, each once. */
export function blobHashes(lines: readonly string[]): string[] {
    const found = new Set<string>();
    for (const line of lines) for (const match of line.matchAll(BLOB_REF)) found.add(match[1]!);
    return [...found];
}

const text = (lines: readonly string[]) => new TextEncoder().encode(lines.length ? `${lines.join('\n')}\n` : '');

/** Ask the engine for the patch, its layout, its song and every stored byte the patch names. */
export async function collectProject(session: CoreSession, name = 'patch'): Promise<CollectedProject> {
    const [patch, layout, song] = await Promise.all([session.request('patch'), session.request('layout'), session.request('song')]);
    if (!patch.ok) throw new Error(patch.reasons.join('; ') || 'the engine did not give the patch');
    const patchLines = patch.lines.filter((l) => l.head === 'is').map((l) => l.rest);
    // An absent layout is answered `ok` with no lines; a refusal or a lost
    // connection is not an empty layout, and an export without it is not whole.
    if (!layout.ok) throw new Error(layout.reasons.join('; ') || 'the engine did not give the layout');
    const layoutLines = layout.lines.filter((l) => l.head === 'at').map((l) => l.rest);
    const files: ProjectFile[] = [{ path: `${name}.oj`, bytes: text(patchLines) }];
    if (layoutLines.length) files.push({ path: `${name}.oj.layout`, bytes: text(layoutLines) });
    // The song beside the patch, as the timeline keeps it. Like the layout, an
    // absent song is answered with no lines, and a refusal is not an empty song.
    if (!song.ok) throw new Error(song.reasons.join('; ') || 'the engine did not give the song');
    const songLines = song.lines.filter((l) => l.head === 'at').map((l) => l.rest);
    if (songLines.length) files.push({ path: `${name}.oj.song`, bytes: text(songLines) });
    const inner = await collectGroups(session, docFromLines(patchLines));
    files.push(...inner.files);
    const missing: string[] = [];
    for (const hash of blobHashes([...patchLines, ...layoutLines, ...inner.lines])) {
        const bytes = await fetchBlob(session, hash);
        if (bytes) files.push({ path: `${name}.oj.blobs/${hash}`, bytes });
        else missing.push(hash);
    }
    return { files, missing };
}

/** A group's manifest, written again from what `kinds` says of it: its id and its ports, each with where it leads inside. */
function groupManifest(kind: Kind): string {
    const lines = [`kind ${kind.id}`];
    // Its switch is no line of it: the engine gives it one.
    for (const port of kind.in.filter(({ name }) => !isSwitch(kind, name))) lines.push(portLine('in', port.name, port, port.inside ?? []));
    for (const port of kind.out) lines.push(portLine('out', port.name, port, port.inside ?? []));
    return `${lines.join('\n')}\n`;
}

/** The groups a patch uses, however deep, as `kinds/<kind>/` files, and the lines inside them. */
async function collectGroups(session: CoreSession, patch: CoreDoc): Promise<{ files: ProjectFile[]; lines: string[] }> {
    const files: ProjectFile[] = [];
    const lines: string[] = [];
    const seen = new Set<string>();
    const open = [patch];
    while (open.length) {
        const doc = open.pop()!;
        for (const id of patchKindsIn(doc, session.kinds)) {
            if (seen.has(id) || !isGroupKind(session.kinds.get(id))) continue;
            seen.add(id);
            const { kind, patchLines, layoutLines } = await readGroup(session, id);
            files.push({ path: `kinds/${id}/kind.oj`, bytes: new TextEncoder().encode(groupManifest(kind)) });
            files.push({ path: `kinds/${id}/patch.oj`, bytes: text(patchLines) });
            // A kind folder holds a README; the engine's own is not asked for, so a short one says what this is.
            files.push({ path: `kinds/${id}/README.md`, bytes: new TextEncoder().encode(`# ${id}\n\nA group of nodes, kept beside the patch: a kind made of a patch. Its ports lead to the inputs and come from the outputs of the patch inside it (\`patch.oj\`).\n`) });
            if (layoutLines.length) files.push({ path: `kinds/${id}/patch.oj.layout`, bytes: text(layoutLines) });
            lines.push(...patchLines);
            open.push(docFromLines(patchLines));
        }
    }
    return { files, lines };
}

/** How often a group is read again when it changed while it was read. */
const TRIES = 3;

/** The kinds as the engine knows them now, asked for rather than taken from what the session read last. */
async function kindsNow(session: CoreSession): Promise<Map<string, Kind>> {
    const answer = await session.request('kinds');
    if (!answer.ok) throw new Error(`the kinds could not be read: ${answer.reasons.join('; ') || 'no answer'}`);
    const kinds = new Map<string, Kind>();
    for (const line of answer.lines) {
        if (line.head !== 'kind') continue;
        const kind = parseKind(line.rest);
        if (kind) kinds.set(kind.id, kind);
    }
    return kinds;
}

/** The leads of a group's ports that its patch cannot give: a node it does not hold, or a port that node's kind does not have. */
function leadsNotHeld(kind: Kind, doc: CoreDoc, kinds: ReadonlyMap<string, Kind>): string[] {
    const held = (lead: string, side: 'in' | 'out') => {
        const [node, port] = splitRef(lead);
        const of = kinds.get(doc.nodes.get(node)?.kind ?? '');
        return (side === 'in' ? of?.in : of?.out)?.some((p) => p.name === port) ?? false;
    };
    return [
        ...kind.in.flatMap((port) => (port.inside ?? []).filter((lead) => !held(lead, 'in'))),
        ...kind.out.flatMap((port) => (port.inside ?? []).filter((lead) => !held(lead, 'out'))),
    ];
}

/**
 * A group's ports, patch and places from one version of it. The ports come
 * from `kinds` and the patch from `inside`, two answers another client can
 * change between, and the session's own `kinds` can be older than both: the
 * kinds are asked for before and after the group is read, in the one queue
 * the engine answers in order, and read again until they did not change
 * meanwhile and every port leads to a port the patch holds. A group that
 * cannot be read, or never agrees, fails the export: an export without it is
 * not whole.
 */
async function readGroup(session: CoreSession, id: string): Promise<{ kind: Kind; patchLines: string[]; layoutLines: string[] }> {
    let lost: string[] = [];
    for (let tries = 0; tries < TRIES; tries++) {
        const kind = (await kindsNow(session)).get(id);
        if (!kind) throw new Error(`the group ${id} is not known to the engine any more`);
        const [inside, layout, after] = await Promise.all([session.request(`inside ${id}`), session.request(`inside ${id} layout`), kindsNow(session)]);
        if (!inside.ok) throw new Error(`the group ${id} could not be read: ${inside.reasons.join('; ') || 'no answer'}`);
        if (!layout.ok) throw new Error(`the places inside the group ${id} could not be read: ${layout.reasons.join('; ') || 'no answer'}`);
        const patchLines = inside.lines.filter((l) => l.head === 'is').map((l) => l.rest);
        const layoutLines = layout.lines.filter((l) => l.head === 'at').map((l) => l.rest);
        const now = after.get(id);
        lost = now ? leadsNotHeld(now, docFromLines(patchLines), after) : [id];
        if (now && JSON.stringify(now) === JSON.stringify(kind) && !lost.length) return { kind: now, patchLines, layoutLines };
    }
    throw new Error(`the group ${id} kept changing while it was exported: its ports lead to ${lost.join(', ')}, which its patch does not hold`);
}

/** A folder the person picked, as the File System Access API hands it over (the parts an export uses). */
interface WritableDir {
    getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<WritableDir>;
    getFileHandle(name: string, options?: { create?: boolean }): Promise<{ createWritable(): Promise<{ write(data: Uint8Array): Promise<void>; close(): Promise<void> }> }>;
}

type DirectoryPicker = (options?: { mode?: 'readwrite'; id?: string }) => Promise<WritableDir>;

/** The browser's folder chooser, when it has one (Chrome, Edge). */
export function folderPicker(): DirectoryPicker | null {
    const picker = (globalThis as { showDirectoryPicker?: DirectoryPicker }).showDirectoryPicker;
    return typeof picker === 'function' ? picker.bind(globalThis) : null;
}

/**
 * A folder name inside `parent` that nothing has yet: `name`, else `name 2`,
 * `name 3`, ... An export never writes over another one.
 */
export async function freeFolderName(parent: WritableDir, name: string): Promise<string> {
    for (let n = 1; n < 1000; n++) {
        const candidate = n === 1 ? name : `${name} ${n}`;
        try {
            await parent.getDirectoryHandle(candidate);
        } catch (err) {
            const why = (err as DOMException).name;
            if (why === 'NotFoundError') return candidate;
            // A file of that name is in the way as much as a folder.
            if (why !== 'TypeMismatchError') throw err;
        }
    }
    throw new Error(`the folder has no free name for ${name}`);
}

/** Write a project's files into a new folder `name` inside `parent`. */
export async function writeProjectFolder(parent: WritableDir, name: string, project: CollectedProject): Promise<void> {
    const root = await parent.getDirectoryHandle(name, { create: true });
    for (const file of project.files) {
        const parts = file.path.split('/');
        let dir = root;
        for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
        const handle = await dir.getFileHandle(parts[parts.length - 1]!, { create: true });
        const out = await handle.createWritable();
        await out.write(file.bytes);
        await out.close();
    }
}

/** Download one file of a project, the way the old app downloaded a workflow. */
export function downloadProjectFile(file: ProjectFile): void {
    const url = URL.createObjectURL(new Blob([file.bytes as BlobPart], { type: 'text/plain' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = file.path;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}
