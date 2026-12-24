/**
 * All the songs, as sheets on a table: one step back from the canvas. The
 * open one lies among them as it is and goes on playing; the others are drawn
 * as they were left. Going into one is going into a node, one level further out.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { Hint, IconBin, IconButton, IconDownload, IconDuplicate, IconFolder, IconPlus, IconUndo, Input } from '@openjammer/oj-ui';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inDesktopCore } from '../../core/coreSwitch';
import { saveCopy } from '../../core/saveCopy';
import { lookAt, type SongLook } from '../../core/sheetLook';
import { goesOnAlone, useSetList } from '../../core/setList';
import { useWebProject } from '../../core/web/webProjectStore';
import { HINTS } from '../../hints';
import type { BindingSet } from '../../keymap/types';
import { useBindingSet } from '../../keymap/useKeymap';
import { useArrangementStore } from '../../store/arrangementStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { pressSpace } from '../../core/toggleTransport';
import { useExportPress } from '../Export/useExportPress';
import { askDesktopProjectOrSay } from '../Shell/newProjectDialog';
import { useThrownProjects } from '../Shell/otherProjects';
import { atDesk, drawDesk, flyInto, stepBackToDesk } from './deskFlight';
import { deskLayout, NAME } from './deskLayout';
import { SongPicture } from './SongPicture';
import { dropSheet, pullSheet } from './throwSheet';
import { useSongs, type SongSheet } from './useSongs';
import './Songs.css';

/** How wide a fresh sheet is. */
const FRESH = 148;
/** How long the way into a sheet takes, about, in milliseconds. */
const FLIGHT = 620;

function useWindow(): { width: number; height: number } {
    const [size, setSize] = useState(() => ({ width: window.innerWidth, height: window.innerHeight }));
    useEffect(() => {
        const follow = () => setSize((was) => (was.width === window.innerWidth && was.height === window.innerHeight ? was : { width: window.innerWidth, height: window.innerHeight }));
        window.addEventListener('resize', follow);
        return () => window.removeEventListener('resize', follow);
    }, []);
    return size;
}

/** While it is in sight, or nearly: of hundreds of songs only those one looks at are read and drawn. */
function useNear(ref: RefObject<HTMLElement | null>): boolean {
    const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
    useEffect(() => {
        if (typeof IntersectionObserver === 'undefined') return undefined;
        // Its place, for a sheet in the hand has left the list.
        const place = ref.current!.closest('li')!;
        const watch = new IntersectionObserver((entries) => setNear(entries.at(-1)!.isIntersecting), { root: place.closest('.songs__all'), rootMargin: '50% 0px' });
        watch.observe(place);
        return () => watch.disconnect();
    }, [ref]);
    return near;
}

/** Once another song plays its page is on the way: until that is here the sheets lie as they did when it was pressed. */
function useLay<T>(songs: T): T {
    const leaving = useCoreRuntime((state) => state.leaving);
    const [lay, setLay] = useState(songs);
    if (leaving) return lay;
    if (lay !== songs) setLay(songs);
    return songs;
}

/** What had the keys is gone: what lies in its place has them. */
function useTakesOver(ref: RefObject<HTMLElement | null>): void {
    useLayoutEffect(() => {
        if (document.activeElement === document.body) ref.current!.focus({ preventScroll: true });
    }, [ref]);
}

const backToSong = () => useUiViewStore.getState().setSurface('canvas');

function Sheet({ song, width, height, view, go, held, onGone }: {
    song: SongSheet;
    width: number;
    height: number;
    view: { width: number; height: number };
    go: (sheet: HTMLElement, song: SongSheet) => void;
    /** It is being opened. */
    held: boolean;
    /** It was thrown off the table. */
    onGone?: () => Promise<boolean>;
}) {
    const [look, setLook] = useState<SongLook | null>(null);
    const sheet = useRef<HTMLButtonElement>(null);
    const near = useNear(sheet);
    useTakesOver(sheet);
    const at = song.look && ('project' in song.look ? song.look.project : song.look.example);
    useEffect(() => {
        if (!song.look || !near || look) return undefined;
        let here = true;
        void lookAt(song.look).then((read) => { if (here) setLook(read); });
        return () => { here = false; };
        // eslint-disable-next-line react-hooks/exhaustive-deps -- `at` says which one it is; the object is made anew with every list
    }, [at, near, look]);
    return (
        <button
            ref={sheet}
            type="button"
            className={`song-sheet${held ? ' is-held' : ''}`}
            style={{ width, height }}
            aria-label={song.name}
            aria-current={song.id === 'now' ? 'true' : undefined}
            data-song={song.id}
            onPointerDown={onGone && ((event) => pullSheet(event.nativeEvent, event.currentTarget, onGone))}
            // The second press of a double click calls nothing off.
            onClick={(event) => { if (event.detail < 2) go(event.currentTarget, song); }}
        >
            {near && look && <SongPicture look={look} width={width} view={view} />}
            {song.id === 'new' && <IconPlus size={28} />}
        </button>
    );
}

/** The name of the open song, given another in place where it is kept by the page. */
function Name({ song }: { song: SongSheet }) {
    const rename = useWebProject((state) => (state.save === 'readonly' ? undefined : state.actions?.rename));
    const [text, setText] = useState<string | null>(null);
    if (song.id !== 'now' || !rename) return <span className="songs__name">{song.name}</span>;
    if (text === null) {
        return (
            <Hint {...HINTS.pageRename}>
                <button type="button" className="songs__name" onClick={() => setText(song.name)}>{song.name}</button>
            </Hint>
        );
    }
    const done = (keep: boolean) => {
        if (keep && text.trim() && text !== song.name) void rename(text).catch((error: unknown) => console.warn('[core] the project was not renamed:', error));
        setText(null);
    };
    return (
        <form className="songs__naming" onSubmit={(event) => { event.preventDefault(); done(true); }}>
            <Input
                aria-label="Name of the song"
                autoFocus
                value={text}
                maxLength={80}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setText(event.target.value)}
                onBlur={() => done(true)}
                onKeyDown={(event) => {
                    event.stopPropagation();
                    if (event.key === 'Escape') done(false);
                }}
            />
        </form>
    );
}

/** Where a song lay that was thrown away, as long as one is here: a press brings it back. */
function Empty({ name, width, height, back }: { name: string; width: number; height: number; back: () => void }) {
    const place = useRef<HTMLButtonElement>(null);
    useTakesOver(place);
    return (
        <Hint {...HINTS.bringBack}>
            <button ref={place} type="button" className="song-empty" style={{ width, height }} aria-label={`Bring back ${name}`} onClick={back}><IconUndo size={28} /></button>
        </Hint>
    );
}

/** The song itself, as a file and as a project of its own. */
function Out() {
    const sounds = useArrangementStore((state) => state.arrangement !== null);
    const exporting = useExportPress();
    return (
        <span className="songs__out">
            {sounds && <IconButton label="Export song" hint={HINTS.exportSong} icon={<IconDownload />} {...exporting} />}
            <IconButton label="Save a copy" hint={HINTS.saveCopy} icon={<IconDuplicate />} onClick={() => void saveCopy()} />
        </span>
    );
}

/** What lies on the table: a sheet, or the place of one. */
const LIES = '.song-sheet, .song-empty';

/** The sheet next to `from` that way: the nearest whose middle lies there. */
function sheetBeside(from: Element, key: string): HTMLElement | undefined {
    const middle = (sheet: Element) => {
        const { left, top, width, height } = sheet.getBoundingClientRect();
        return { x: left + width / 2, y: top + height / 2 };
    };
    const at = middle(from);
    let nearest: HTMLElement | undefined;
    let least = Infinity;
    for (const sheet of document.querySelectorAll<HTMLElement>(LIES)) {
        const to = middle(sheet);
        const along = key === 'ArrowLeft' ? at.x - to.x : key === 'ArrowRight' ? to.x - at.x : key === 'ArrowUp' ? at.y - to.y : to.y - at.y;
        const beside = Math.abs(key === 'ArrowLeft' || key === 'ArrowRight' ? to.y - at.y : to.x - at.x);
        if (sheet === from || along < 4) continue;
        const far = along + 3 * beside;
        if (far < least) [least, nearest] = [far, sheet];
    }
    return nearest;
}

export default function Songs({ open, onGone }: {
    /** The hands are here; else it is on its way back into the song. */
    open: boolean;
    onGone: () => void;
}) {
    const { now, others, fresh } = useLay(useSongs());
    const thrown = useThrownProjects();
    // The places of those thrown away in this visit, so that nothing moves up under the hand.
    const [empties, setEmpties] = useState<{ id: string; at: number }[]>([]);
    const all = useMemo(() => {
        const lying: (SongSheet | { empty: ReturnType<typeof useThrownProjects>[number] })[] = [now, ...others];
        for (const { id, at } of [...empties].sort((a, b) => a.at - b.at)) {
            const empty = thrown.find((one) => one.id === id);
            if (empty) lying.splice(at, 0, { empty });
        }
        return lying;
    }, [now, others, thrown, empties]);
    const throwAway = useCallback(async (song: SongSheet, at: number) => {
        const gone = await song.throwAway!();
        if (gone) setEmpties((were) => [...were.filter(({ id }) => id !== song.id), { id: song.id, at }]);
        return gone;
    }, []);
    const view = useWindow();
    const { columns, width, height } = useMemo(() => deskLayout(all.length, view), [all.length, view]);
    const world = useRef<HTMLDivElement>(null);
    const paper = useRef<HTMLDivElement>(null);
    const [going, setGoing] = useState<SongSheet | null>(null);
    const goingTo = useRef<SongSheet | null>(null);
    const gone = useRef(onGone);
    useEffect(() => { gone.current = onGone; });
    const nowSheet = useCallback(() => world.current?.querySelector<HTMLElement>('[data-song="now"]') ?? null, []);

    const back = useCallback(() => {
        goingTo.current = null;
        setGoing(null);
        flyInto(null);
    }, []);
    const openIt = useCallback((song: SongSheet) => {
        void song.open?.().then((opened) => { if (!opened) back(); });
    }, [back]);

    useLayoutEffect(() => {
        if (!world.current || !paper.current) return undefined;
        return stepBackToDesk({
            world: world.current,
            paper: paper.current,
            here: nowSheet,
            onRest: (into) => {
                if (!into) return;
                if (into === nowSheet()) gone.current();
                // The app opens it from the press on; a page once it is there.
                else if (goingTo.current && !inDesktopCore()) openIt(goingTo.current);
            },
        });
    }, [nowSheet, openIt]);
    useLayoutEffect(drawDesk, [columns, width, height, all.length]);

    const first = useRef(true);
    useEffect(() => {
        if (open) {
            nowSheet()?.focus({ preventScroll: true });
            if (!first.current) flyInto(null);
        } else flyInto(nowSheet());
        first.current = false;
    }, [open, nowSheet]);

    const go = useCallback((sheet: HTMLElement, song: SongSheet) => {
        if (goingTo.current) return;
        if (song.id === 'now') return backToSong();
        if (inDesktopCore() && goesOnAlone() && song.look && 'project' in song.look) return void song.open?.();
        goingTo.current = song;
        setGoing(song);
        if (!inDesktopCore()) return flyInto(sheet);
        openIt(song);
        flyInto(sheet);
    }, [openIt]);

    // The engine goes on to another project by itself, whoever asked for it: the way there goes along with that.
    const pressed = useSetList((state) => state.pressed);
    const waits = useSetList((state) => state.waits);
    useEffect(() => {
        if (!open || !pressed) return undefined;
        const sheet = world.current?.querySelector<HTMLElement>(`[data-song="${CSS.escape(pressed.id)}"]`);
        // A song of the set comes on its line: until then this one is seen playing.
        if (!sheet || (!waits && useSetList.getState().songs.some(({ id }) => id === pressed.id))) return undefined;
        const flight = window.setTimeout(() => flyInto(sheet), waits ? Math.max(0, waits.until - performance.now() - FLIGHT) : 0);
        return () => {
            window.clearTimeout(flight);
            // Called off, or it could not be opened, which has been said.
            if (!useCoreRuntime.getState().leaving) flyInto(null);
        };
    }, [open, pressed, waits]);

    const lastThrown = useRef<{ bringBack: () => void }>(undefined);
    useEffect(() => { lastThrown.current = thrown.find(({ id }) => empties.some((empty) => empty.id === id)); });
    useBindingSet(useMemo<BindingSet>(() => {
        const press = () => {
            const at = document.activeElement;
            (at instanceof HTMLElement && at.matches('.song-sheet') ? at : nowSheet())?.click();
            return true;
        };
        return {
            id: 'songs', scope: 'surface', surface: 'songs',
            entries: [
                { actionId: 'songs.back', defaultBinding: { key: 'Escape' }, run: () => { backToSong(); return true; } },
                { actionId: 'canvas.enterNode', run: press },
                { actionId: 'songs.enter', defaultBinding: { key: 'Enter' }, guard: () => !(document.activeElement instanceof HTMLButtonElement), run: press },
                { actionId: 'edit.undo', run: () => { lastThrown.current?.bringBack(); return lastThrown.current !== undefined; } },
                ...['edit.delete', 'canvas.deleteBackspace'].map((actionId) => ({
                    actionId,
                    run: () => {
                        const at = document.activeElement;
                        if (at instanceof HTMLElement && at.matches('.song-sheet')) at.closest('li')?.querySelector<HTMLElement>('.songs__away button')?.click();
                        return true;
                    },
                })),
                { actionId: 'canvas.transport', guard: (event) => !event.repeat, run: () => { pressSpace(); return true; } },
            ],
        };
    }, [nowSheet]));

    const onKeyDown = (event: ReactKeyboardEvent) => {
        const from = event.target instanceof Element ? event.target.closest(LIES) : null;
        if (!from || !event.key.startsWith('Arrow') || event.ctrlKey || event.metaKey || event.altKey) return;
        event.preventDefault();
        event.stopPropagation();
        sheetBeside(from, event.key)?.focus();
    };
    /** Space plays the song, also from a sheet: it presses none. */
    const onKeyUp = (event: ReactKeyboardEvent) => { if (event.key === ' ' && event.target instanceof Element && event.target.closest(LIES)) event.preventDefault(); };
    /** A pinch into a sheet opens it, as a pinch out of the song came here. */
    useEffect(() => {
        const at = world.current;
        if (!at) return undefined;
        const pinch = (event: WheelEvent) => {
            if (!event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            if (event.deltaY >= 0 || !atDesk()) return;
            (event.target instanceof Element ? event.target.closest<HTMLElement>('.song-sheet') : null)?.click();
        };
        at.addEventListener('wheel', pinch, { passive: false });
        return () => at.removeEventListener('wheel', pinch);
    }, []);

    const freshHeight = Math.round((FRESH * view.height) / view.width);
    return (
        <div className="songs" data-surface-root="songs" role="region" aria-label="Songs" inert={open ? undefined : true} onKeyDown={onKeyDown} onKeyUp={onKeyUp}>
            <div ref={paper} className="node-canvas-grid" />
            <div ref={world} className="songs__world">
                <ul className="songs__all" style={{ gridTemplateColumns: `repeat(${columns}, ${width}px)` }} onScroll={drawDesk}>
                    {all.map((song, at) => ('empty' in song ? (
                        <li key={song.empty.id} style={{ height: height + NAME }}>
                            <Empty name={song.empty.name} width={width} height={height} back={song.empty.bringBack} />
                        </li>
                    ) : (
                        <li key={song.id} style={{ height: height + NAME }}>
                            <Sheet song={song} width={width} height={height} view={view} go={go} held={going?.id === song.id || pressed?.id === song.id} onGone={song.throwAway && (() => throwAway(song, at))} />
                            <span className="songs__row">
                                <Name song={song} />
                                {song.id === 'now' && <Out />}
                                {song.throwAway && (
                                    <span className="songs__out songs__away">
                                        <IconButton label={`Throw ${song.name} away`} hint={inDesktopCore() ? HINTS.putAway : HINTS.throwAway} icon={<IconBin />} onClick={(event) => {
                                            const sheet = event.currentTarget.closest('li')?.querySelector<HTMLElement>('.song-sheet');
                                            if (sheet) void dropSheet(sheet, () => throwAway(song, at));
                                        }} />
                                    </span>
                                )}
                            </span>
                        </li>
                    )))}
                </ul>
                <ul className="songs__fresh" aria-label="Begin another">
                    {fresh.map((song) => (
                        <li key={song.id}>
                            <Sheet song={song} width={FRESH} height={freshHeight} view={view} go={go} held={going?.id === song.id} />
                            <span className="songs__name">{song.name}</span>
                        </li>
                    ))}
                    {inDesktopCore() && (
                        <li>
                            <Hint {...HINTS.openFolder}>
                                <button type="button" className="song-sheet song-sheet--folder" style={{ width: FRESH, height: freshHeight }} aria-label="Open a folder" onClick={askDesktopProjectOrSay}><IconFolder size={28} /></button>
                            </Hint>
                            <span className="songs__name">Folder</span>
                        </li>
                    )}
                </ul>
            </div>
        </div>
    );
}
