/**
 * The library: a shelf of the sounds the project keeps, as the engine lists
 * them (`blobs`), and of those in the person's own folders (`folderStore`), as
 * one list to be picked by ear. A press on one plays it by itself
 * (`core/audition.ts`), the arrows walk along and play each, Enter or a double
 * press puts it on the canvas where it sounds. Rows are dragged onto the
 * canvas, a sampler, a pad or a track; only then is a folder's file copied into
 * the project. Files let go anywhere on it are kept in the project, a folder is
 * listed.
 *
 * Under the person's own sounds stand the songs that their artists give away
 * (`songs/`), found by the same words once the add-on `songs` is on; the last
 * line of a search brings it. They are heard like any other, and are kept
 * offline in the folder `Songs` as soon as they are used.
 *
 * What makes the list shorter stands over it (`shelf.ts`), and what is said of
 * the chosen sounds under it: one field for the name and `#tags` of one, or the
 * tags of several. Delete takes a sound of the project off the shelf, never out
 * of the project; one in use says where and stays. Each is one step of undo
 * (`recordLibraryEdit`).
 *
 * It lies at the right edge, between the top bar and the dock.
 */

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent, type MouseEvent } from 'react';
import { flushSync } from 'react-dom';
import { Button, Hint, IconButton, IconFolder, IconHeart, IconKeep, Input, List, PanelHeader, Spinner } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { HINTS } from '../../hints';
import { useBindingSet } from '../../keymap/useKeymap';
import { hear, hearAddress, hearFile, hearFrom, isShort, keptBytes, keptInfo, stopHearing, useHearing } from '../../core/audition';
import { listensTo } from '../../artists/countPlays';
import { addAddon, useAddons } from '../../core/addons';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { addToLibrary, constantOf, constantOfAdded, endingOf, fileOf, inUse, itemIdOf, libraryRows, placesOf, syncCoreLibrary } from '../../core/coreLibrary';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { parseBlobRef, type StoredBlob } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { SOUND_ACCEPT, SOUND_FILE } from '../../core/coreSamples';
import { placeSound } from '../../core/dropFiles';
import { whenKept } from '../../core/keptDrag';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { songName } from '../../core/songGrid';
import { pickFolder, takeFolder, type Picked } from '../../folders/folderSource';
import { openExternal } from '../../ai/tauri';
import { keepSong } from '../../songs/keepSong';
import { shopsOf } from '../../songs/shops';
import { openSide } from '../../side/sideStore';
import { takeLists, takeWords } from '../../songs/takeLists';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { addToFolder, fileOfSound, foldersOn, idOfFolder, loadFolders, lookAgain, lookThrough, putFolder, soundId, takeFolderOff, useFolderStore, type Folder } from '../../store/folderStore';
import { useLibraryStore } from '../../store/libraryStore';
import { loadLists, removeList, touchList, useListStore } from '../../store/listStore';
import { recordLibraryEdit } from '../../store/libraryVerbs';
import { DOCK_SIZE, useUiViewStore } from '../../store/uiViewStore';
import { placeInSight } from '../../utils/canvasInSight';
import { droppedFolders, holdSounds, looseFiles, type Dropped } from '../../utils/droppedFiles';
import { unzipped } from '../../utils/unzipped';
import { ArtistsPanel } from '../Artists/ArtistsPanel';
import { Beside } from '../Beside/Beside';
import { filesToCanvas } from '../Canvas/filesToCanvas';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { EmptyCue } from '../Nodes/EmptyCue';
import { stepBackForCards } from '../../utils/stepBack';
import { LicenceLine } from './LicenceLine';
import { ShopLine } from './ShopLine';
import { SoundRow } from './SoundRow';
import { EVERYTHING, heardAs, keyOf, ownSongs, rowsOfList, sayOfRows, searched, searchOf, searchWords, shelfRows, tagChoices, webWords, withWeb, wordsOfRows, type Search, type ShelfRow } from './shelf';
import { ShelfTags } from './ShelfTags';
import { useFreeSongs } from './useFreeSongs';
import './CoreLibraryPanel.css';

/** The library when it is open, and the key that opens it. */
export function CoreLibraryHost() {
    const open = useCoreLibraryPanel((state) => state.open);
    const artists = useCoreLibraryPanel((state) => state.artists);
    const binding = useCoreRuntime((state) => state.binding);
    useBindingSet(useMemo(() => ({
        id: 'library',
        scope: 'global' as const,
        entries: [{ actionId: 'panel.library', run: () => { useCoreLibraryPanel.getState().toggle(); return true; } }],
    }), []));
    if (!open || !binding) return null;
    return artists ? <ArtistsPanel session={binding.session} /> : <CoreLibraryPanel binding={binding} />;
}

/** The sounds of the project, read again whenever the patch, its song or what is beside them changes. Null until they are read. */
function useSounds({ session }: CoreGraphBinding): readonly StoredBlob[] | null {
    const [list, setList] = useState<readonly StoredBlob[] | null>(null);
    const missing = useCoreLive((state) => state.missing);
    useEffect(() => {
        let alive = true;
        const read = async () => {
            const blobs = await session.blobs();
            if (!blobs || !alive) return;
            syncCoreLibrary(blobs);
            const sounds: StoredBlob[] = [];
            for (const blob of blobs) {
                const file = fileOf(blob);
                // A project keeps pictures and more beside its sounds. What has no name is looked into.
                if (file ? SOUND_FILE.test(file) : await keptInfo(session, blob.hash)) sounds.push(blob);
            }
            if (alive) setList(sounds);
        };
        let timer = setTimeout(() => void read(), 0);
        const soon = () => {
            clearTimeout(timer);
            timer = setTimeout(() => void read(), 150);
        };
        const offs = (['op', 'kept', 'missing', 'reloaded', 'recorded', 'song', 'songReloaded'] as const).map((news) => session.on(news, soon));
        return () => {
            alive = false;
            clearTimeout(timer);
            for (const off of offs) off();
        };
    }, [session, missing]);
    return list;
}

/** Less room than this above the dock and there is no shelf to speak of. */
const LEAST = 220;
/** How high a row is, and how many are drawn past those in sight. */
const ROW = 40;
const PAST = 4;

const close = () => useCoreLibraryPanel.getState().close();
const wordsOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
const NOBODY: ReadonlySet<string> = new Set();
/** What else the + takes: lists of songs, and exports. */
const LIST_ACCEPT = '.m3u,.m3u8,.pls,.xspf,.csv,.tsv,.txt,.json,.html,.zip';
/** So many lists stand among the tags; the others are found by their names. */
const LISTS = 4;
/**
 * From here on, in seconds, a recording may be a side of a record. A sound of
 * the project may be a short one that was recorded here, a single; a file in a
 * folder is more likely one long song.
 */
const SIDE = { project: 300, folder: 600 };
/** The add-on that looks for songs on the web. Nothing typed here leaves this computer before it is added. */
const SONGS = 'songs';

function CoreLibraryPanel({ binding }: { binding: CoreGraphBinding }) {
    const { session } = binding;
    const list = useSounds(binding);
    const items = useLibraryStore((state) => state.items);
    const searches = useLibraryStore((state) => state.searches);
    const said = useFolderStore((state) => state.said);
    const every = useFolderStore((state) => state.folders);
    const folders = useMemo(() => foldersOn({ folders: every }), [every]);
    const [search, setSearch] = useState<Search>(EVERYTHING);
    const [current, setCurrent] = useState<string | null>(null);
    const [chosen, setChosen] = useState<ReadonlySet<string>>(NOBODY);
    const [refusal, setRefusal] = useState<{ id: string; words: string } | null>(null);
    const [adding, setAdding] = useState<'sounds' | 'folder' | null>(null);
    const [over, setOver] = useState(false);
    const [first, setFirst] = useState(0);
    const filesRef = useRef<HTMLInputElement>(null);
    const wordsRef = useRef<HTMLInputElement>(null);
    const scroller = useRef<HTMLDivElement>(null);
    const panel = useRef<HTMLDivElement | null>(null);

    const all = useMemo(() => shelfRows(libraryRows(list ?? [], items, ''), folders, said), [list, items, folders, said]);
    // The field answers at once, and a long list follows it.
    const wanted = useDeferredValue(search);
    const lists = useListStore((state) => state.lists);
    const listId = useCoreLibraryPanel((state) => state.list);
    const into = useCoreLibraryPanel((state) => state.waits?.name ?? null);
    const card = useCoreLibraryPanel((state) => state.waits?.node ?? null);
    const openList = listId === null ? undefined : lists[listId];
    const [onlyLacking, setOnlyLacking] = useState(false);
    const ownOnes = useMemo(() => (openList ? ownSongs(all) : null), [all, openList]);
    const listed = useMemo(() => (openList && ownOnes ? rowsOfList(openList, ownOnes) : null), [openList, ownOnes]);
    const lacking = useMemo(() => listed?.filter(({ lacks }) => lacks) ?? [], [listed]);
    const mine = useMemo(() => searched(listed ? (onlyLacking && lacking.length ? lacking : listed) : all, wanted), [all, listed, lacking, onlyLacking, wanted]);
    /** The lists that stand among the tags: the latest, and with words those that are called so. */
    const listsShown = useMemo(() => {
        const word = wanted.words.trim().toLowerCase();
        return Object.values(lists).filter(({ name }) => !word || name.toLowerCase().includes(word)).sort((a, b) => b.at - a.at).slice(0, LISTS);
    }, [lists, wanted]);
    const sought = listed ? null : webWords(search);
    const seeks = useAddons(({ addons }) => addons.find(({ id }) => id === SONGS)?.on);
    const { found, more } = useFreeSongs(seeks ? sought : null);
    /** The songs kept since these words were typed: they stay where they were found. */
    const [taken, setTaken] = useState<{ words: string | null; from: ReadonlySet<string> }>({ words: null, from: NOBODY });
    const stays = taken.words === sought ? taken.from : NOBODY;
    const rows = useMemo(() => withWeb(mine, all, found?.songs ?? [], stays), [mine, all, found, stays]);
    const keptWords = searchWords(search);
    const pressed = searches.includes(keptWords) ? keptWords : null;
    const tags = useMemo(() => tagChoices(mine, wanted.tags, new Set(searchWords(wanted) ? [] : folders.map(({ name }) => keyOf(name)))).filter((tag) => pressed === null || !tag.pressed), [mine, wanted, folders, pressed]);
    /** The row the keys are on: the one chosen, or the first. */
    const at = Math.max(0, rows.findIndex(({ id }) => id === current));
    const some = useMemo(() => rows.filter(({ id }) => chosen.has(id)), [rows, chosen]);

    /** The chosen ones when they are a side of a record: recordings, together longer than a song. */
    const side = useMemo(() => (some.every(({ kept, file }) => /\.wav$/i.test(file?.sound.path ?? (kept ? endingOf(kept.blob) : ''))) && some.reduce((sum, { seconds = 0 }) => sum + seconds, 0) >= (some.every(({ kept }) => kept) ? SIDE.project : SIDE.folder) ? some : []), [some]);

    // The card that waits for a sound stays in sight beside it.
    useEffect(() => { if (card) stepBackForCards([card]); }, [card]);
    // It needs room: a dock pulled up over the whole canvas comes down to its usual height.
    useEffect(() => {
        const { dockOpen, dockSize, setDockSize } = useUiViewStore.getState();
        if (dockOpen && (1 - dockSize) * window.innerHeight < LEAST) setDockSize(DOCK_SIZE);
        return stopHearing;
    }, []);
    // Files come and go while the person is elsewhere.
    useEffect(() => {
        void loadFolders().then(lookAgain);
        void loadLists();
        window.addEventListener('focus', lookAgain);
        return () => window.removeEventListener('focus', lookAgain);
    }, []);

    /** Put the keys on a row, once it is drawn. */
    const focusRow = useCallback((n: number) => {
        const box = scroller.current;
        if (box) box.scrollTop = Math.min(n * ROW, Math.max(box.scrollTop, (n + 1) * ROW - box.clientHeight));
        requestAnimationFrame(() => (panel.current?.querySelector<HTMLElement>('[data-sound][tabindex="0"]') ?? panel.current)?.focus({ preventScroll: true }));
    }, []);
    const isRead = list !== null;
    useEffect(() => focusRow(0), [isRead, focusRow]);
    /** A sound just added, on its way to the shelf. */
    const coming = useRef<string | null>(null);
    useEffect(() => {
        const n = rows.findIndex(({ id }) => id === coming.current);
        if (n < 0) return;
        coming.current = null;
        focusRow(n);
    }, [rows, focusRow]);

    const choose = useCallback((id: string | null) => {
        setCurrent(id);
        setChosen(id === null ? NOBODY : new Set([id]));
        setRefusal(null);
    }, []);
    /** Keep a song that is on the web, and stay on it. */
    const keep = useCallback(async ({ id, web }: ShelfRow) => {
        setRefusal(null);
        const { folder, path } = await keepSong(web!).catch((error: unknown) => {
            setRefusal({ id, words: wordsOf(error) });
            throw error;
        });
        setTaken((had) => ({ words: sought, from: new Set([...(had.words === sought ? had.from : []), web!.from]) }));
        const now = soundId(folder, path);
        setCurrent((had) => (had === id ? now : had));
        setChosen((had) => (had.has(id) ? new Set([...had].map((one) => (one === id ? now : one))) : had));
        return { folder, path };
    }, [sought]);
    /** The file of a row, wherever it lies. A row that has none now says why. */
    const fileOfRow = useCallback(async (row: ShelfRow): Promise<File> => {
        if (row.web) {
            const { folder, path } = await keep(row);
            return fileOfSound(folder, path);
        }
        const { id, name, kept, file } = row;
        try {
            if (!kept) return await fileOfSound(file!.folder, file!.sound.path);
            const bytes = await keptBytes(session, kept.blob.hash);
            if (!bytes) throw new Error('Cannot be read');
            return new File([bytes.slice()], `${name}${endingOf(kept.blob)}`);
        } catch (error) {
            setRefusal({ id, words: wordsOf(error) });
            throw error;
        }
    }, [session, keep]);

    const play = useCallback((row: ShelfRow, part?: number) => {
        choose(row.id);
        const { id, kept, file, web, lacks } = row;
        if (lacks) return stopHearing();
        if (kept?.blob.where === 'missing') return;
        listensTo(heardAs(row), row.artist ? { who: { artist: row.artist, title: row.name } } : kept && !isShort({ seconds: row.seconds, size: kept.blob.size }) ? { file: fileOf(kept.blob) } : null);
        const heard = web ? hearAddress(id, web.hear, part) : kept ? hear(session, kept.blob.hash, part, isShort({ seconds: row.seconds, size: kept.blob.size })) : hearFile(id, isShort(file!.sound), () => fileOfRow(row), part);
        void heard.then((played) => { if (!played) setRefusal({ id, words: web && !navigator.onLine ? 'Offline' : 'Cannot be read' }); }, () => undefined);
    }, [session, choose, fileOfRow]);
    const press = (row: ShelfRow, event: MouseEvent, part?: number) => {
        if (event.ctrlKey || event.metaKey) {
            const next = new Set(chosen);
            if (!next.delete(row.id)) next.add(row.id);
            setChosen(next);
            setCurrent(row.id);
        } else if (event.shiftKey) reach(rows.indexOf(row));
        else if (useHearing.getState().id !== heardAs(row)) {
            if (row.kept?.blob.where === 'missing') useCoreRelink.getState().show();
            play(row, part);
        } else {
            choose(row.id);
            if (part === undefined) stopHearing();
            else hearFrom(part);
        }
    };
    /** From which row a reach began. */
    const from = useRef<string | null>(null);
    /** Choose every row from where the hand was up to another. */
    const reach = (to: number) => {
        const n = Math.max(0, Math.min(rows.length - 1, to));
        if (chosen.size < 2) from.current = rows[at]?.id ?? null;
        const start = Math.max(0, rows.findIndex(({ id }) => id === from.current));
        setChosen(new Set(rows.slice(Math.min(start, n), Math.max(start, n) + 1).map(({ id }) => id)));
        setCurrent(rows[n]?.id ?? null);
        focusRow(n);
    };

    /** The rows a gesture on one of them is about: all the chosen ones, or that one. */
    const withChosen = (row: ShelfRow) => (chosen.has(row.id) && some.length ? some : [row]).filter(({ kept, lacks }) => !lacks && kept?.blob.where !== 'missing');
    const use = (row: ShelfRow) => {
        if (row.lacks) return void openExternal(shopsOf(row.lacks)[0]!.url);
        const used = withChosen(row);
        stopHearing();
        const { waits, waitedFor } = useCoreLibraryPanel.getState();
        if (waits && used.length === 1) {
            const [one] = used as [ShelfRow];
            waits.take(one.kept ? { constant: constantOf(one.kept) } : { name: one.name, file: () => fileOfRow(one) });
            return waitedFor(waits.node);
        }
        if (used.length === 1 && used[0]!.kept) {
            const level = useCanvasNavigationStore.getState().currentViewNodeId;
            void placeSound(binding, constantOf(used[0]!.kept), placeInSight({ width: 260, height: 200 }, level), level);
        } else if (used.length) void Promise.all(used.map(fileOfRow)).then(filesToCanvas, () => undefined);
    };
    /** Whether what is dragged began here, and has nothing to do here. */
    const own = useRef(false);
    const hold = (row: ShelfRow, transfer: DataTransfer) => {
        const held = withChosen(row);
        own.current = true;
        transfer.effectAllowed = 'copy';
        transfer.setData('text/plain', held.map(({ name }) => name).join('\n'));
        if (held.length === 1 && held[0]!.kept) transfer.setData(BLOB_DRAG_TYPE, constantOf(held[0]!.kept));
        else holdSounds(transfer, held.map((one) => ({ name: one.name, file: () => fileOfRow(one) })));
    };
    // The rows are drawn again only when what they show changes.
    const latest = useRef({ press, use, hold, keep });
    useEffect(() => { latest.current = { press, use, hold, keep }; });
    const onPress = useCallback((...what: Parameters<typeof press>) => latest.current.press(...what), []);
    const onUse = useCallback((row: ShelfRow) => latest.current.use(row), []);
    const onKeep = useCallback((row: ShelfRow) => void latest.current.keep(row).catch(() => undefined), []);
    const onHold = useCallback((row: ShelfRow, transfer: DataTransfer) => latest.current.hold(row, transfer), []);

    const say = (about: readonly ShelfRow[], words: string) => recordLibraryEdit(about.length === 1 ? 'Rename sound' : 'Tag sounds', () => sayOfRows(about, words));
    const takeOff = async (row: ShelfRow) => {
        const kept = withChosen(row).flatMap((one) => one.kept ?? []);
        // As the engine has them now: one may have been put to use a moment ago.
        const now = new Map((await session.blobs())?.map((blob) => [blob.hash, blob]));
        const used = kept.map(({ blob }) => now.get(blob.hash)).find((blob) => blob && inUse(blob));
        if (used) {
            setRefusal({ id: rows.find((one) => one.kept?.blob.hash === used.hash)!.id, words: placesOf(used) });
            return;
        }
        if (!kept.length) return;
        if (kept.some(({ blob }) => useHearing.getState().id === blob.hash)) stopHearing();
        recordLibraryEdit(kept.length === 1 ? 'Remove sound' : 'Remove sounds', () => kept.forEach(({ item }) => useLibraryStore.getState().trashItem(item.id)));
        // One that is in a folder too is still there.
        if (row.file) return;
        const next = rows[at + 1] ?? rows[at - 1];
        choose(next?.id ?? null);
        focusRow(Math.min(at, rows.length - 2));
    };

    const showList = (id: string | null) => {
        if (id !== null) touchList(id);
        setOnlyLacking(false);
        setSearch(EVERYTHING);
        useCoreLibraryPanel.getState().showList(id);
    };
    /** Go to a sound that is there, or on its way. */
    const show = (id: string) => {
        setSearch(EVERYTHING);
        showList(null);
        choose(id);
        coming.current = id;
    };
    const add = async (all: readonly Dropped[]) => {
        const dropped = await takeLists(all);
        // Of a zip, what is no sound is left out without a word.
        const files = dropped.filter(({ path, file }) => !path.includes('/') || SOUND_FILE.test(path) || file.type.startsWith('audio/')).map(({ file }) => file);
        if (!files.length) return;
        setAdding('sounds');
        const results = await addToLibrary(session, files).finally(() => setAdding(null));
        const one = results.find((result) => 'hash' in result);
        const { waits, waitedFor } = useCoreLibraryPanel.getState();
        const constant = one && waits && files.length === 1 ? constantOfAdded(one.hash) : null;
        // It was added for the card that waits.
        if (waits && constant) {
            waits.take({ constant });
            waitedFor(waits.node);
        } else if (one) show(itemIdOf(one.hash));
        const refused = results.flatMap((result) => ('why' in result ? [`${result.file}: ${result.why}`] : []));
        if (refused.length) toast.warning(`${refused.length} file${refused.length === 1 ? '' : 's'} not added`, { description: refused.slice(0, 4).join('\n') });
    };
    const addFolder = async (picking: Promise<Picked | null>) => {
        setAdding('folder');
        try {
            const picked = await picking;
            if (!picked) return;
            const id = await idOfFolder(picked);
            recordLibraryEdit('Add folder', () => putFolder(id, picked));
            setSearch(EVERYTHING);
            await lookThrough(id);
            if (!useFolderStore.getState().folders[id]?.sounds.length) toast.warning(`No sounds in ${picked.name}`);
        } catch (error) {
            toast.error('The folder could not be read', { description: wordsOf(error) });
        } finally {
            setAdding(null);
        }
    };
    const keepIn = (folder: Folder, constant: string) => {
        const { hash, name } = parseBlobRef(constant)!;
        const [ending = '.wav'] = SOUND_FILE.exec(name) ?? [];
        const called = all.find(({ kept }) => kept?.blob.hash === hash)?.name ?? songName(name);
        void keptBytes(session, hash)
            .then((bytes) => {
                if (!bytes) throw new Error('Cannot be read');
                return addToFolder(folder.id, `${called}${ending}`, bytes.slice());
            })
            .catch((error: unknown) => toast.error(`Not kept in ${folder.name}`, { description: wordsOf(error) }));
    };
    const brings = ({ dataTransfer: { types } }: DragEvent) => types.includes('Files') || (types.includes(BLOB_DRAG_TYPE) && !own.current);
    const drops = {
        onDragOver: (event: DragEvent) => {
            // A folder it is over has taken it.
            if (event.defaultPrevented || !brings(event)) return setOver(false);
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setOver(true);
        },
        onDragEnd: () => { own.current = false; },
        onDragLeave: (event: DragEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); },
        onDrop: (event: DragEvent) => {
            setOver(false);
            if (event.defaultPrevented || !brings(event)) return;
            event.preventDefault();
            const carried = event.dataTransfer.getData(BLOB_DRAG_TYPE);
            // Kept, it is on the shelf: show which it is.
            if (carried) return whenKept(carried, (constant) => show(itemIdOf(parseBlobRef(constant)!.hash)));
            const folders = droppedFolders(event.dataTransfer).map(takeFolder);
            void unzipped(looseFiles(event.dataTransfer)).then(add).then(async () => {
                for (const folder of folders) await addFolder(folder);
            });
        },
    };

    const go = (to: number) => {
        const n = Math.max(0, Math.min(rows.length - 1, to));
        if (!rows[n]) return;
        play(rows[n]);
        focusRow(n);
    };
    /** What a key does on the list. Every other key is not its own: Space plays the song, the letters are notes. */
    const does: Readonly<Record<string, (row: ShelfRow) => void>> = {
        ArrowDown: () => go(at + 1),
        ArrowUp: () => go(at - 1),
        Home: () => go(0),
        End: () => go(rows.length - 1),
        Enter: use,
        Delete: (row) => void takeOff(row),
        Backspace: (row) => void takeOff(row),
        F2: (row) => {
            if (row.web || row.lacks) return;
            // The field is there once something is chosen, and takes the very next letter.
            if (!chosen.has(row.id)) flushSync(() => choose(row.id));
            wordsRef.current?.focus();
        },
        'Shift+ArrowDown': () => reach(at + 1),
        'Shift+ArrowUp': () => reach(at - 1),
        'Ctrl+a': () => setChosen(new Set(rows.map(({ id }) => id))),
    };
    const onListKey = (event: KeyboardEvent) => {
        const row = rows[at];
        const act = event.altKey ? undefined : does[`${event.ctrlKey || event.metaKey ? 'Ctrl+' : ''}${event.shiftKey ? 'Shift+' : ''}${event.key}`];
        if (!act || !row) return;
        event.preventDefault();
        event.stopPropagation();
        act(row);
    };

    // Near the end of the list the next songs come.
    const near = first + Math.ceil(window.innerHeight / ROW) + PAST >= rows.length;
    useEffect(() => { if (near && found?.state === 'more') more(); }, [near, found, more]);

    const start = Math.max(0, Math.min(first, rows.length - 1) - PAST);
    const drawn = rows.slice(start, start + Math.ceil(window.innerHeight / ROW) + 2 * PAST).map((row, n) => ({ row, n: start + n }));
    // The row the keys are on stays, also out of sight: they would be lost with it.
    if (rows[at] && !drawn.some(({ n }) => n === at)) drawn.push({ row: rows[at], n: at });
    const worth = search.words.trim() !== '' || search.tags.length > 1;

    return <Beside
        ref={panel}
        label="Library"
        onClose={close}
        className={`sound-shelf${over ? ' is-drop-target' : ''}`}
        data-core-library=""
        {...drops}
        onPaste={(event) => {
            // A set list that was copied; in the field words are words.
            if (event.target instanceof HTMLInputElement && !event.clipboardData.getData('text').includes('\n')) return;
            if (takeWords(event.clipboardData.getData('text'))) event.preventDefault();
        }}
    >
        <PanelHeader
            title="Library"
            onClose={close}
            actions={<>
                <IconButton label="Artists" hint={HINTS.artists} icon={<IconHeart />} onClick={() => useCoreLibraryPanel.getState().showArtists(true)} />
                <IconButton label="Add folder" disabled={adding !== null} icon={adding === 'folder' ? <Spinner size={16} /> : <IconFolder />} onClick={() => void addFolder(pickFolder())} />
                <IconButton label="Add sounds" disabled={adding !== null} icon={adding === 'sounds' ? <Spinner size={16} /> : <span className="sound-shelf__plus" aria-hidden="true">+</span>} onClick={() => filesRef.current?.click()} />
            </>}
        />
        {list && <div className="sound-shelf__search">
            <Input
                type="search"
                placeholder="Search"
                aria-label="Search sounds and tags"
                value={search.words}
                onChange={(event) => setSearch({ ...search, words: event.target.value })}
                onKeyDown={(event) => {
                    if (event.key === 'ArrowDown' && rows.length) {
                        event.preventDefault();
                        go(0);
                    } else if (event.key === 'Escape' && search.words) {
                        event.stopPropagation();
                        setSearch({ ...search, words: '' });
                    }
                }}
            />
            {worth && <IconButton className={`sound-shelf__keep${pressed === null ? '' : ' is-kept'}`} label="Keep this search" hint={HINTS.libraryKeep} aria-pressed={pressed !== null} icon={<IconKeep size={15} />} onClick={() => useLibraryStore.getState().toggleSearch(keptWords)} />}
        </div>}
        <ShelfTags
            searches={keptWords ? searches.filter((words) => words === pressed) : searches}
            pressed={pressed}
            tags={tags}
            folders={folders}
            lists={listsShown}
            open={openList && listed ? { list: openList, here: listed.length - lacking.length, lacking: lacking.length, only: onlyLacking } : null}
            onList={showList}
            onLacking={setOnlyLacking}
            onRemoveList={({ id, name }) => {
                recordLibraryEdit(`Remove ${name}`, () => removeList(id));
                showList(null);
            }}
            onSearch={(words) => setSearch(words === pressed ? EVERYTHING : searchOf(words))}
            onTag={(key) => setSearch({ ...search, tags: search.tags.includes(key) ? search.tags.filter((one) => one !== key) : [...search.tags, key] })}
            onTakeOff={(folder) => {
                recordLibraryEdit('Remove folder', () => takeFolderOff(folder.id));
                setSearch(EVERYTHING);
            }}
            onKeep={keepIn}
        />
        {list && all.length === 0 && !listed && sought === null && <div className="sound-shelf__empty"><EmptyCue glyph="⤓" words={HINTS.libraryEmpty} withControl>Drop sounds</EmptyCue></div>}
        {rows.length === 0 && (sought === null ? all.length > 0 : found?.state === 'end') && <p className="sound-shelf__none">No match</p>}
        {(rows.length > 0 || sought !== null) && <div ref={scroller} className="sound-shelf__scroll" onScroll={(event) => setFirst(Math.floor(event.currentTarget.scrollTop / ROW))}>
            {rows.length > 0 && <List role="listbox" aria-label="Sounds" aria-multiselectable className="sound-shelf__list" style={{ height: rows.length * ROW }} onKeyDown={onListKey}>
                {drawn.map(({ row, n }) => <SoundRow
                    key={row.id}
                    session={session}
                    row={row}
                    current={n === at}
                    chosen={chosen.has(row.id)}
                    into={n === at && !row.lacks ? into : null}
                    said={refusal?.id === row.id ? refusal.words : null}
                    style={{ top: n * ROW }}
                    onPress={onPress}
                    onUse={onUse}
                    onHold={onHold}
                    onKeep={onKeep}
                />)}
            </List>}
            {sought !== null && seeks === false && <Button variant="ghost" className="sound-shelf__more" hint={HINTS.freeSongs} onClick={() => void addAddon(SONGS)}>Find free songs</Button>}
            {found?.state === 'looking' && <div className="sound-shelf__more" role="status" aria-label="Looking for free songs"><Spinner size={16} /></div>}
            {found?.state === 'failed' && <p className="sound-shelf__none">{navigator.onLine ? 'Free songs cannot be reached' : 'Offline'}</p>}
        </div>}
        {/* The sounds of this song alone are no library: until there is a folder, this is where theirs come in. */}
        {list && !folders.length && !listed && sought === null && <Button variant="ghost" className="sound-shelf__more" hint={HINTS.libraryFolder} disabled={adding !== null} onClick={() => void addFolder(pickFolder())}>Add your music folder</Button>}
        {some.length === 1 && some[0]!.lacks && <ShopLine song={some[0]!.lacks} />}
        {some.length === 1 && some[0]!.licence && <LicenceLine artist={some[0]!.artist} licence={some[0]!.licence} from={some[0]!.web?.from ?? some[0]!.file?.sound.from} />}
        {side.length > 0 && <div className="sound-shelf__licence"><Button variant="link" hint={HINTS.sideSplit} onClick={() => void openSide(() => Promise.all(side.map(async (row) => new Uint8Array(await (await fileOfRow(row)).arrayBuffer()))))}>Split into songs</Button></div>}
        {some.length > 0 && some.every(({ web, lacks }) => !web && !lacks) && <Words key={some.length === 1 ? some[0]!.id : some.length} ref={wordsRef} about={some} onSaid={(words) => {
            // One that is called something else stands elsewhere.
            coming.current = some.length === 1 ? some[0]!.id : null;
            say(some, words);
        }} onDone={() => focusRow(at)} />}
        <input ref={filesRef} type="file" multiple hidden accept={`${SOUND_ACCEPT},${LIST_ACCEPT}`} data-core-library-files="" onChange={(event) => {
            void unzipped([...(event.target.files ?? [])].map((file) => ({ path: file.name, file }))).then(add);
            event.target.value = '';
        }} />
    </Beside>;
}

/** What is said of the chosen sounds: the name and tags of one, or the tags of several. */
function Words({ ref, about, onSaid, onDone }: { ref: React.Ref<HTMLInputElement>; about: readonly ShelfRow[]; onSaid: (words: string) => void; onDone: () => void }) {
    const words = wordsOfRows(about);
    /** What is being typed, or null while nothing is. */
    const [typed, setTyped] = useState<string | null>(null);
    const several = about.length > 1;
    const end = (said: string | null) => {
        setTyped(null);
        if (said !== null && said.trim() !== words) onSaid(said);
    };
    return <div className="sound-shelf__words">
        {several && <span className="sound-shelf__count">{about.length}</span>}
        <Hint {...HINTS.libraryWords} describe={false}><Input
            ref={ref}
            aria-label={several ? `Tags of ${about.length} sounds` : 'Name and #tags'}
            placeholder="#tag"
            value={typed ?? words}
            onChange={(event) => setTyped(event.target.value)}
            onFocus={(event) => {
                // The name is chosen, its tags are not. Of several there are tags alone, and one more comes after them.
                const tags = words.search(/\s#/);
                event.target.setSelectionRange(several ? words.length : 0, several || tags < 0 ? words.length : tags);
            }}
            onBlur={() => end(typed)}
            onKeyDown={(event: KeyboardEvent) => {
                event.stopPropagation();
                if (event.key !== 'Enter' && event.key !== 'Escape') return;
                // It ends here, so that leaving the field says nothing more.
                end(event.key === 'Enter' ? typed : null);
                onDone();
            }}
        /></Hint>
    </div>;
}
