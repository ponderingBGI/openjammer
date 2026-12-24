/**
 * The library: a shelf of the sounds the project keeps, as the engine lists
 * them (`blobs`), to be picked by ear. A press on one plays it by itself
 * (`core/audition.ts`), the arrows walk along and play each, Enter puts it on
 * the canvas where it sounds. A row is dragged onto the canvas, a sampler, a
 * pad or a track; files and folders let go anywhere on it are kept.
 *
 * Names and tags are typed in one field on the sound itself (`Kick #drums`).
 * Delete takes a sound off the shelf, never out of the project; one in use
 * says where and stays. Each is one step of undo (`recordLibraryEdit`).
 *
 * It lies at the right edge, between the top bar and the dock.
 */

import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent } from 'react';
import { Chip, IconButton, Input, List, PanelHeader, Spinner, Surface } from '@openjammer/oj-ui';
import { toast } from 'sonner';
import { HINTS } from '../../hints';
import { useBindingSet } from '../../keymap/useKeymap';
import { hear, keptInfo, stopHearing, useHearing } from '../../core/audition';
import type { CoreGraphBinding } from '../../core/coreGraph';
import { addToLibrary, callSound, constantOf, fileOf, inUse, libraryRows, placesOf, syncCoreLibrary, tagsOf, type CoreLibraryRow } from '../../core/coreLibrary';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import type { StoredBlob } from '../../core/coreLive';
import { useCoreLive } from '../../core/coreLiveStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { SOUND_ACCEPT, SOUND_FILE } from '../../core/coreSamples';
import { placeSound } from '../../core/dropFiles';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useLibraryStore } from '../../store/libraryStore';
import { recordLibraryEdit } from '../../store/libraryVerbs';
import { DOCK_SIZE, useUiViewStore } from '../../store/uiViewStore';
import { placeInSight } from '../../utils/canvasInSight';
import { droppedFiles, type Dropped } from '../../utils/droppedFiles';
import { unzipped } from '../../utils/unzipped';
import { useCoreRelink } from '../Dialogs/coreRelinkStore';
import { useFollowsDock } from '../Dock/dockMotion';
import { EmptyCue } from '../Nodes/EmptyCue';
import { SoundRow } from './SoundRow';
import './CoreLibraryPanel.css';

/** The library when it is open, and the key that opens it. */
export function CoreLibraryHost() {
    const open = useCoreLibraryPanel((state) => state.open);
    const binding = useCoreRuntime((state) => state.binding);
    useBindingSet(useMemo(() => ({
        id: 'library',
        scope: 'global' as const,
        entries: [{ actionId: 'panel.library', run: () => { useCoreLibraryPanel.getState().toggle(); return true; } }],
    }), []));
    return open && binding ? <CoreLibraryPanel binding={binding} /> : null;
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

const close = () => useCoreLibraryPanel.getState().close();

function CoreLibraryPanel({ binding }: { binding: CoreGraphBinding }) {
    const { session } = binding;
    const list = useSounds(binding);
    const items = useLibraryStore((state) => state.items);
    const [query, setQuery] = useState('');
    const [wantedTag, setTag] = useState<string | null>(null);
    const [current, setCurrent] = useState<string | null>(null);
    const [naming, setNaming] = useState<string | null>(null);
    const [said, setSaid] = useState<{ hash: string; words: string } | null>(null);
    const [adding, setAdding] = useState(false);
    const [over, setOver] = useState(false);
    const filesRef = useRef<HTMLInputElement>(null);
    const panel = useRef<HTMLDivElement | null>(null);
    const follow = useFollowsDock<HTMLDivElement>();
    const root = useCallback((element: HTMLDivElement | null) => {
        panel.current = element;
        follow(element);
    }, [follow]);

    const all = useMemo(() => libraryRows(list ?? [], items, '', null), [list, items]);
    const tags = useMemo(() => [...new Set(all.flatMap(({ item }) => tagsOf(item)))].sort((a, b) => a.localeCompare(b)), [all]);
    const tag = wantedTag !== null && tags.includes(wantedTag) ? wantedTag : null;
    const rows = useMemo(() => libraryRows(list ?? [], items, query, tag), [list, items, query, tag]);
    /** The row the keys are on: the one chosen, or the first. */
    const at = Math.max(0, rows.findIndex(({ blob }) => blob.hash === current));

    // It needs room: a dock pulled up over the whole canvas comes down to its usual height.
    useEffect(() => {
        const { dockOpen, dockSize, setDockSize } = useUiViewStore.getState();
        if (dockOpen && (1 - dockSize) * window.innerHeight < LEAST) setDockSize(DOCK_SIZE);
        return stopHearing;
    }, []);

    /** Put the keys on a row, once it is drawn. */
    const focusRow = useCallback((hash?: string) => {
        requestAnimationFrame(() => {
            const row = panel.current?.querySelector<HTMLElement>(hash ? `[data-sound="${hash}"]` : '[data-sound][tabindex="0"]');
            (row ?? panel.current)?.focus({ preventScroll: true });
            row?.scrollIntoView({ block: 'nearest' });
        });
    }, []);
    const isRead = list !== null;
    useEffect(() => focusRow(), [isRead, focusRow]);
    /** A sound just added, on its way to the shelf. */
    const coming = useRef<string | null>(null);
    useEffect(() => {
        if (!rows.some(({ blob }) => blob.hash === coming.current)) return;
        focusRow(coming.current!);
        coming.current = null;
    }, [rows, focusRow]);

    const play = useCallback((row: CoreLibraryRow) => {
        const { hash, where } = row.blob;
        setCurrent(hash);
        setSaid(null);
        if (where === 'missing') return;
        void hear(session, hash).then((played) => { if (!played) setSaid({ hash, words: 'Cannot be read' }); });
    }, [session]);
    const press = useCallback((row: CoreLibraryRow) => {
        if (row.blob.where === 'missing') useCoreRelink.getState().show();
        const heard = useHearing.getState().hash === row.blob.hash;
        if (heard) stopHearing();
        else play(row);
    }, [play]);
    const name = useCallback((row: CoreLibraryRow) => {
        stopHearing();
        setNaming(row.blob.hash);
    }, []);
    const named = useCallback((row: CoreLibraryRow, words: string | null) => {
        setNaming(null);
        if (words !== null) recordLibraryEdit('Rename sound', () => callSound(row.item.id, words));
        focusRow(row.blob.hash);
    }, [focusRow]);

    const place = (row: CoreLibraryRow) => {
        if (row.blob.where === 'missing') return;
        stopHearing();
        const level = useCanvasNavigationStore.getState().currentViewNodeId;
        void placeSound(binding, constantOf(row), placeInSight({ width: 260, height: 200 }, level), level);
    };
    const takeOff = async (row: CoreLibraryRow) => {
        const { hash } = row.blob;
        // As the engine has it now: it may have been put to use a moment ago.
        const now = (await session.blobs())?.find((blob) => blob.hash === hash);
        if (!now) return;
        if (inUse(now)) {
            setSaid({ hash, words: placesOf(now) });
            return;
        }
        if (useHearing.getState().hash === hash) stopHearing();
        const next = (rows[at + 1] ?? rows[at - 1])?.blob.hash;
        recordLibraryEdit('Remove sound', () => useLibraryStore.getState().trashItem(row.item.id));
        setCurrent(next ?? null);
        focusRow(next);
    };

    const add = async (dropped: readonly Dropped[]) => {
        // Of a folder, what is no sound is left out without a word.
        const files = dropped.filter(({ path, file }) => !path.includes('/') || SOUND_FILE.test(path) || file.type.startsWith('audio/')).map(({ file }) => file);
        if (!files.length) return;
        setAdding(true);
        const results = await addToLibrary(session, files).finally(() => setAdding(false));
        const first = results.find((result) => 'hash' in result);
        if (first) {
            setQuery('');
            setTag(null);
            setCurrent(first.hash);
            coming.current = first.hash;
        }
        const refused = results.flatMap((result) => ('why' in result ? [`${result.file}: ${result.why}`] : []));
        if (refused.length) toast.warning(`${refused.length} file${refused.length === 1 ? '' : 's'} not added`, { description: refused.slice(0, 4).join('\n') });
    };
    const drops = {
        onDragOver: (event: DragEvent) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            event.dataTransfer.dropEffect = 'copy';
            setOver(true);
        },
        onDragLeave: (event: DragEvent<HTMLElement>) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); },
        onDrop: (event: DragEvent) => {
            if (!event.dataTransfer.types.includes('Files')) return;
            event.preventDefault();
            setOver(false);
            void droppedFiles(event.dataTransfer).then(unzipped).then(add);
        },
    };

    const go = (to: number) => {
        const row = rows[Math.max(0, Math.min(rows.length - 1, to))];
        if (!row) return;
        play(row);
        focusRow(row.blob.hash);
    };
    /** What a key does on the list. Every other key is not its own: Space plays the song, the letters are notes. */
    const does: Readonly<Record<string, (row: CoreLibraryRow) => void>> = {
        ArrowDown: () => go(at + 1),
        ArrowUp: () => go(at - 1),
        Home: () => go(0),
        End: () => go(rows.length - 1),
        Enter: place,
        Delete: (row) => void takeOff(row),
        Backspace: (row) => void takeOff(row),
        F2: name,
    };
    const onListKey = (event: KeyboardEvent) => {
        const row = rows[at];
        const act = event.ctrlKey || event.metaKey || event.altKey || event.shiftKey ? undefined : does[event.key];
        if (!act || !row) return;
        event.preventDefault();
        event.stopPropagation();
        act(row);
    };

    return <Surface
        ref={root}
        elevation="overlay"
        className={`sound-shelf${over ? ' is-drop-target' : ''}`}
        role="region"
        aria-label="Library"
        tabIndex={-1}
        data-core-library=""
        onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.stopPropagation();
            close();
        }}
        {...drops}
    >
        <PanelHeader
            title="Library"
            onClose={close}
            actions={<IconButton label="Add sounds" disabled={adding} icon={adding ? <Spinner size={16} /> : <span className="sound-shelf__plus" aria-hidden="true">+</span>} onClick={() => filesRef.current?.click()} />}
        />
        {all.length > 0 && <Input
            type="search"
            className="sound-shelf__search"
            placeholder="Search"
            aria-label="Search sounds and tags"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
                if (event.key === 'ArrowDown') {
                    event.preventDefault();
                    go(0);
                } else if (event.key === 'Escape' && query) {
                    event.stopPropagation();
                    setQuery('');
                }
            }}
        />}
        {tags.length > 0 && <div className="sound-shelf__tags" role="group" aria-label="Tags">
            {tags.map((one) => <button key={one} type="button" className="sound-shelf__tag" aria-pressed={one === tag} onClick={() => setTag(one === tag ? null : one)}>
                <Chip pressed={one === tag}>{one}</Chip>
            </button>)}
        </div>}
        {list && all.length === 0 && <div className="sound-shelf__empty"><EmptyCue glyph="⤓" words={HINTS.libraryEmpty} withControl>Drop sounds</EmptyCue></div>}
        {all.length > 0 && rows.length === 0 && <p className="sound-shelf__none">No match</p>}
        {rows.length > 0 && <List role="listbox" aria-label="Sounds" className="sound-shelf__list" onKeyDown={onListKey}>
            {rows.map((row, n) => <SoundRow
                key={row.blob.hash}
                session={session}
                row={row}
                current={n === at}
                naming={naming === row.blob.hash}
                said={said?.hash === row.blob.hash ? said.words : null}
                onPress={press}
                onName={name}
                onNamed={named}
            />)}
        </List>}
        <input ref={filesRef} type="file" multiple hidden accept={SOUND_ACCEPT} data-core-library-files="" onChange={(event) => {
            void add([...(event.target.files ?? [])].map((file) => ({ path: file.name, file })));
            event.target.value = '';
        }} />
    </Surface>;
}
