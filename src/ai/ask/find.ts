/**
 * `find`: the search of the app (Ctrl+K) for an assistant and the command
 * line. The same words find the same things, in the same order, out of the
 * same place (`components/Ask/commands.ts`), and one of them can be taken as a
 * press on it would.
 */

import { fittingCommands, moreOf, nameOf, scopeOf, sectionsIn, soundsFor, type Fitting, type Section } from '../../components/Ask/commands';
import { placeIn, SCOPES } from '../../components/Ask/narrower';
import { relatedTo } from '../../components/Ask/related';
import { valueOf } from '../../components/Ask/settingWords';
import { shelfRows, type ShelfRow } from '../../components/Library/shelf';
import { storedSounds } from '../../components/Library/useShelf';
import { placeRow } from '../../components/Library/useSound';
import type { CoreGraphBinding } from '../../core/coreGraph';
import type { StoredBlob } from '../../core/coreLive';
import { songEditsSent } from '../../core/coreSongQueue';
import { libraryRows } from '../../core/coreLibrary';
import { kindActionId } from '../../core/kindActions';
import { buildPaletteCtx } from '../../store/actionContext';
import type { Action } from '../../store/commandRegistry';
import { foldersOn, loadFolders, useFolderStore, type Folder, type Said } from '../../store/folderStore';
import { useHistoryStore, type HistoryEntry } from '../../store/historyStore';
import { useLibraryStore, type LibraryItem } from '../../store/libraryStore';
import type { Found } from './runTool';

const no = (why: string): Found => ({ ok: false, summary: `find: ${why}` });

/** How many are said of each sort: more words say which. */
const MOST = 40;

/** What is not taken for them, each with why. What is not here an assistant takes as a press would. */
export const THEIRS: readonly { of: (action: Action) => boolean; why: string }[] = [
    { of: (action) => placeIn(action) === 'songs' || action.id === 'app.project.clear' || action.id === 'app.project.new', why: 'which song is open is theirs to decide' },
    { of: ({ group }) => group === 'Add-ons', why: 'add-ons have a tool of their own, `addons`' },
    { of: ({ id }) => id === 'collab.share' || id === 'app.report-issue', why: 'it goes to other people' },
    { of: ({ id }) => id === 'app.library.folder' || id === 'files.open', why: 'they choose it in a window of their own' },
    { of: ({ id }) => id === 'edit.undo' || id === 'edit.redo', why: 'it may take back what they did: `undo` in `edit` takes back your own' },
];

/** What it is known by, for the tools and to take it. */
const isKind = ({ kind, id }: Action): boolean => kind !== undefined && id === kindActionId(kind);
const idOf = ({ action }: Fitting): string => (isKind(action) ? action.kind! : action.setting?.id ?? action.id);

function lineOf(fit: Fitting): string {
    const { action, sound } = fit;
    const control = action.setting?.read();
    const more = sound ? [sound.artist, sound.seconds && `${Math.round(sound.seconds * 10) / 10} s`, sound.bpm && `${Math.round(sound.bpm)} bpm`, sound.key, ...sound.tags.slice(0, 4)]
        : [control ? valueOf(control) : action.kind ? action.from ?? placeIn(action) : undefined];
    const said = more.filter(Boolean).join(', ');
    return `${idOf(fit)}   ${nameOf(action)}${said ? `   (${said})` : ''}`;
}

/** Stable `ShelfRow[]` cache so repeated `find` calls preserve `WeakMap<ShelfRow[], ShelfIndex>` hits. */
let cachedShelf: {
    blobs: readonly StoredBlob[];
    items: Readonly<Record<string, LibraryItem>>;
    folders: Readonly<Record<string, Folder>>;
    said: Readonly<Record<string, Said>>;
    rows: readonly ShelfRow[];
} | null = null;

function sameBlobs(a: readonly StoredBlob[], b: readonly StoredBlob[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i]!;
        const y = b[i]!;
        if (x.hash !== y.hash || x.size !== y.size || x.where !== y.where || x.name !== y.name || (x.readers.length > 0) !== (y.readers.length > 0)) return false;
    }
    return true;
}

function shelfRowsForFind(
    blobs: readonly StoredBlob[],
    items: Readonly<Record<string, LibraryItem>>,
    folders: Readonly<Record<string, Folder>>,
    said: Readonly<Record<string, Said>>,
): readonly ShelfRow[] {
    if (cachedShelf && cachedShelf.items === items && cachedShelf.folders === folders && cachedShelf.said === said && sameBlobs(cachedShelf.blobs, blobs)) {
        return cachedShelf.rows;
    }
    const rows = shelfRows(libraryRows(blobs, items, ''), foldersOn({ folders }), said);
    cachedShelf = { blobs, items, folders, said, rows };
    return rows;
}

/** Everything the words find: what the search shows for them, and more of it. */
async function search(binding: CoreGraphBinding, words: string): Promise<Section[]> {
    const ctx = buildPaletteCtx();
    // Kick off semantic lookup immediately so it runs concurrently with folder/blob I/O.
    const relatedPromise = relatedTo(words, ctx);
    const scoped = scopeOf(words, ctx);
    const top = scoped?.path[0]!.id;
    const found: Section[] = [];
    const known = new Set<string>();
    const remember = (things: readonly Fitting[]) => {
        for (let i = 0; i < things.length; i++) known.add(things[i]!.action.id);
    };
    if (scoped) {
        const parts = sectionsIn(scoped, ctx);
        for (const part of parts) remember(part.things);
        found.push(...parts);
    } else {
        const fits = fittingCommands(words, ctx).filter(({ say }) => say === undefined);
        remember(fits);
        found.push({ as: 'rows', things: fits });
        // What the search leads to with one press more is said at once here.
        for (const { say } of moreOf(words, fits, ctx)) {
            const all = scopeOf(say!, ctx);
            if (!all) continue;
            for (const part of sectionsIn(all, ctx)) {
                const fresh = part.things.filter(({ action }) => !known.has(action.id));
                remember(fresh);
                found.push({ ...part, things: fresh });
            }
        }
    }
    if (!scoped || top === 'sounds' || (top === 'instruments' && scoped.rest)) {
        const [, blobs] = await Promise.all([loadFolders(), storedSounds(binding.session)]);
        const { folders, said } = useFolderStore.getState();
        const rows = shelfRowsForFind(blobs ?? [], useLibraryStore.getState().items, folders, said);
        const sounds = soundsFor(scoped ? scoped.rest : words, rows, (sound, { point }) => void placeRow(binding, sound, point), true);
        if (sounds) {
            remember(sounds.things);
            found.push(sounds);
        }
    }
    const related = (await relatedPromise).filter(({ action }) => !known.has(action.id));
    return [...found, { name: 'Related in meaning', as: 'rows' as const, things: related }].filter(({ things }) => things.length);
}

const groups = (): string => ['Say what you look for, like `trumpets`, `dark pad` or `kick`, or one of these to see all in it, with more words to narrow it:',
    ...SCOPES.map(({ name, parts }) => `${name.toLowerCase()}${parts.length ? `: ${parts.map((part) => part.name.toLowerCase()).join(', ')}` : ''}`)].join('\n');

/** `steps` is told the steps of the history that what was taken came to: they are of who took it. */
export async function runFind(binding: CoreGraphBinding, { words, take }: { words?: unknown; take?: unknown }, steps: (made: readonly HistoryEntry[]) => void = () => {}): Promise<Found> {
    const said = typeof words === 'string' ? words.trim() : '';
    if (!said) return { ok: true, summary: groups() };
    const found = await search(binding, said);
    if (typeof take === 'string' && take) return taken(binding, found.flatMap(({ things }) => things), take, steps);
    if (!found.length) return { ok: true, summary: `Nothing is called ${said}. Fewer or other words may find it; without words you get the groups.` };
    return {
        ok: true,
        summary: found.flatMap(({ name, count = 0, things }) => [
            ...(name ? [`# ${name}`] : []),
            ...things.slice(0, MOST).map(lineOf),
            ...(Math.max(count, things.length) > MOST ? [`… and ${Math.max(count, things.length) - MOST} more: say more words`] : []),
        ]).join('\n'),
    };
}

/** How long what it adds may take to be there. */
const THERE_MS = 3000;

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Until all that was asked of the engine is answered, and with that in the history. */
async function answered(binding: CoreGraphBinding): Promise<void> {
    await Promise.race([binding.idle(), wait(THERE_MS)]);
    await Promise.race([songEditsSent(), wait(THERE_MS)]);
}

async function taken(binding: CoreGraphBinding, things: readonly Fitting[], take: string, steps: (made: readonly HistoryEntry[]) => void): Promise<Found> {
    const wanted = take.trim().toLowerCase();
    const fit = things.find((one) => idOf(one).toLowerCase() === wanted) ?? things.find(({ action }) => nameOf(action).toLowerCase() === wanted);
    if (!fit) return no(`there is no ${take} among them. Take one by what stands first in its line, with the same words.`);
    const { action } = fit;
    if (action.setting) return no(`${idOf(fit)} is a setting: change it with \`settings\`.`);
    if (isKind(action)) return no(`${action.kind} is a kind: add it with \`edit\`, as \`node my_name ${action.kind}\`, and wire it there.`);
    const theirs = THEIRS.find(({ of }) => of(action));
    if (theirs) return no(`${nameOf(action)} was not done: ${theirs.why}.`);
    // What the person did until now is a step of theirs before this begins.
    await answered(binding);
    const known = new Set(useHistoryStore.getState().entries);
    try {
        return await press(binding, fit);
    } finally {
        await answered(binding);
        steps(useHistoryStore.getState().entries.filter((entry) => !known.has(entry)));
    }
}

/** Do it as a press on it would, and wait for what comes of it. */
async function press(binding: CoreGraphBinding, fit: Fitting): Promise<Found> {
    const { action } = fit;
    const before = new Set(binding.session.patch.nodes.keys());
    // A sound comes as a card of its own, not into the one that is chosen.
    const ctx = buildPaletteCtx();
    const goes: unknown = action.run(fit.sound || action.kind ? { ...ctx, node: undefined, selectedIds: [] } : ctx);
    await Promise.race([goes, wait(THERE_MS)]);
    if (!fit.sound && !action.kind) return { ok: true, summary: `Done: ${nameOf(action)}.` };
    for (const from = Date.now(); Date.now() - from < THERE_MS;) {
        await wait(60);
        const added = [...binding.session.patch.nodes].filter(([id]) => !before.has(id));
        if (added.length) return { ok: true, summary: `Added ${nameOf(action)}: ${added.map(([id, { kind }]) => `${id} (${kind})`).join(', ')}. Its wires are in \`look node\`.` };
    }
    return no(`${nameOf(action)} did not come in: look at \`sound\` for why.`);
}
