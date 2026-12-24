/**
 * All the songs, as sheets on a table: one step back from the canvas. The
 * open one lies among them as it is and goes on playing; the others are drawn
 * as they were left. Going into one is going into a node, one level further out.
 *
 * The songs of the set lie first, joined by a cable in the order they are
 * played in. A sheet is put in the set as a card is put in a cable: carried
 * there. Shaken, it comes out.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Hint, IconBin, IconButton, IconDownload, IconDuplicate, IconFolder, IconPlus, IconUndo, IconUnplug, Input } from '@openjammer/oj-ui';
import { announce } from '../../a11y/announce';
import { useCoreRuntime } from '../../core/coreRuntime';
import { inDesktopCore } from '../../core/coreSwitch';
import { saveCopy } from '../../core/saveCopy';
import { lookAt, type SongLook } from '../../core/sheetLook';
import { addSong, besideIn, goesOnAlone, moveSong, putBeside, removeSong, useSetList, type SetSong } from '../../core/setList';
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
import { Shake } from '../Canvas/shake';
import { atDesk, drawDesk, driftHere, flyInto, stepBackToDesk } from './deskFlight';
import { deskLayout, GAP, NAME } from './deskLayout';
import { Glide } from './glide';
import { drawSetCables } from './setCables';
import { SongPicture } from './SongPicture';
import { dropSheet, holdUp, isLifted, pullSheet, type SheetHand } from './throwSheet';
import { useSongs, type SongSheet } from './useSongs';
import './Songs.css';

/** How wide a fresh sheet is. */
const FRESH = 148;
/** How long the way into a sheet takes, about, in milliseconds. */
const FLIGHT = 620;
/** A sheet that is carried slower than this is being put somewhere, not thrown, in pixels a second. */
const CALM = 420;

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

function Sheet({ song, width, height, view, go, held, hand }: {
    song: SongSheet;
    width: number;
    height: number;
    view: { width: number; height: number };
    go: (sheet: HTMLElement, song: SongSheet) => void;
    /** It is being opened. */
    held: boolean;
    /** What a hand can do with it that takes it up. */
    hand?: () => SheetHand;
}) {
    const [look, setLook] = useState<SongLook | null>(null);
    const sheet = useRef<HTMLButtonElement>(null);
    const near = useNear(sheet);
    const waits = useSetList((state) => (state.pressed?.id === song.id ? state.waits : null));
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
            onPointerDown={hand && ((event) => pullSheet(event.nativeEvent, event.currentTarget, hand()))}
            // The second press of a double click calls nothing off.
            onClick={(event) => { if (event.detail < 2) go(event.currentTarget, song); }}
        >
            {near && look && <SongPicture look={look} width={width} view={view} />}
            {waits && <Comes waits={waits} width={width} height={height} />}
            {song.id === 'new' && <IconPlus size={28} />}
        </button>
    );
}

/** Fills up until the line on which the song that was pressed begins, and has come as far as that when the table is opened meanwhile. */
function useFills({ from, until }: { from: number; until: number }): CSSProperties {
    const [since] = useState(() => performance.now());
    return { '--set-wait': `${Math.max(0, until - from)}ms`, animationDelay: `${Math.min(0, from - since)}ms` } as CSSProperties;
}

/** The edge of a sheet that was pressed, wherever in the set it lies. */
function Comes({ waits, width, height }: { waits: { from: number; until: number }; width: number; height: number }) {
    return (
        <svg className="song-comes" width={width} height={height} aria-hidden="true">
            <rect className="set-fills" pathLength={1} x={2} y={2} width={Math.max(0, width - 4)} height={Math.max(0, height - 4)} style={useFills(waits)} />
        </svg>
    );
}

function CableFills({ waits }: { waits: { from: number; until: number } }) {
    return <path className="set-fills" pathLength={1} style={useFills(waits)} />;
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

/** The way through the set. That to the song which was pressed fills up until its line. */
function SetCables({ order }: { order: readonly string[] }) {
    const pressed = useSetList((state) => state.pressed?.id);
    const waits = useSetList((state) => state.waits);
    return (
        <li className="songs__set" role="presentation" aria-hidden="true">
            <svg>
                {order.slice(1).map((to, at) => (
                    <g key={to}>
                        <path className="set-cable" data-from={order[at]} data-to={to} />
                        {waits && order[at] === 'now' && to === pressed && <CableFills waits={waits} />}
                        <circle r={5} />
                        <circle r={5} />
                    </g>
                ))}
            </svg>
        </li>
    );
}

function sayPlace(song: SongSheet): void {
    const { songs } = useSetList.getState();
    announce(`${song.name} is song ${songs.findIndex(({ id }) => id === song.inSet!.id) + 1} of ${songs.length} in the set`);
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
    const { songs: kept, set: inSet, fresh } = useLay(useSongs());
    /** Beside which song the one in the hand would come now: its place is free there already. */
    const [comes, setComes] = useState<{ song: SongSheet; beside: SongSheet; after: boolean } | null>(null);
    const { songs, set } = useMemo(() => {
        if (!comes) return { songs: kept, set: inSet };
        const known = (song: SongSheet) => song.inSet!;
        const order = besideIn(kept.slice(0, inSet).map(known), known(comes.song), known(comes.beside), comes.after);
        const lies = order.map((song) => kept.find((one) => one.inSet?.id === song.id)!);
        return { songs: [...lies, ...kept.filter((song) => !lies.includes(song))], set: lies.length };
    }, [kept, inSet, comes]);
    const thrown = useThrownProjects();
    // The places of those thrown away in this visit, so that nothing moves up under the hand.
    const [empties, setEmpties] = useState<{ id: string; at: number; set: Record<'before' | 'after', SetSong[]> }[]>([]);
    const all = useMemo(() => {
        const lying: (SongSheet | { empty: ReturnType<typeof useThrownProjects>[number] })[] = [...songs];
        for (const { id, at, set } of [...empties].sort((a, b) => a.at - b.at)) {
            const empty = thrown.find((one) => one.id === id);
            if (!empty) continue;
            lying.splice(at, 0, {
                empty: {
                    ...empty,
                    bringBack: () => {
                        empty.bringBack();
                        // Into the set again too, where nothing was done to that since.
                        if (useSetList.getState().songs === set.after) useSetList.setState({ songs: set.before });
                    },
                },
            });
        }
        return lying;
    }, [songs, thrown, empties]);
    const throwAway = useCallback(async (song: SongSheet, at: number) => {
        // One the app has forgotten only leaves the set.
        if (song.throwAway && !(await song.throwAway())) return false;
        const before = useSetList.getState().songs;
        if (before.some(({ id }) => id === song.inSet?.id)) removeSong(song.inSet!.id);
        setEmpties((were) => [...were.filter(({ id }) => id !== song.id), { id: song.id, at, set: { before, after: useSetList.getState().songs } }]);
        return true;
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

    const list = useRef<HTMLUListElement>(null);
    const glide = useRef<Glide>(undefined);
    useEffect(() => () => glide.current?.stop(), []);
    const seenAt = useRef(view);
    useLayoutEffect(() => {
        const at = list.current;
        if (!at) return;
        glide.current ??= new Glide((off) => {
            const here = at.querySelector('[data-song="now"]')?.closest('li');
            if (here) driftHere(off(here));
            drawSetCables(at);
        });
        const lies = [...at.children].filter((item): item is HTMLLIElement => item instanceof HTMLLIElement && !item.matches('.songs__set'));
        const sheetOf = (item: Element) => item.querySelector<HTMLElement>('.song-sheet');
        for (const item of lies) {
            const sheet = sheetOf(item);
            if (sheet) holdUp(sheet);
        }
        // A window of another size is laid out anew, and nothing went anywhere.
        glide.current.laid(lies, seenAt.current === view, (item) => {
            const sheet = sheetOf(item);
            return sheet !== null && isLifted(sheet);
        });
        seenAt.current = view;
        drawSetCables(at);
    });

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

    /** A hand takes up a sheet: to throw it away, or to put it in the set, in another place there, or out of it. */
    const handOn = useCallback((song: SongSheet, at: number): SheetHand => {
        const shake = new Shake();
        const isIn = (one: SongSheet) => useSetList.getState().songs.some(({ id }) => id === one.inSet?.id);
        let place: typeof comes = null;
        const besideWhich = (to: { x: number; y: number }): typeof comes => {
            const table = list.current!.getBoundingClientRect();
            const [x, y] = [to.x - table.left + list.current!.scrollLeft, to.y - table.top + list.current!.scrollTop];
            for (const beside of kept) {
                // Where it lies, also while it is still on its way there.
                const lies = list.current!.querySelector(`.song-sheet[data-song="${CSS.escape(beside.id)}"]`)?.closest('li');
                if (!lies || x < lies.offsetLeft - GAP / 2 || x > lies.offsetLeft + lies.offsetWidth + GAP / 2 || y < lies.offsetTop || y > lies.offsetTop + lies.offsetHeight) continue;
                // Over the place that is free for it, it keeps that one.
                if (beside.id === song.id) return place;
                // A set begins with any two; from then on it is what is in it that one comes beside.
                if (!beside.inSet || (useSetList.getState().songs.length > 0 && !isIn(beside))) return null;
                return { song, beside, after: x > lies.offsetLeft + lies.offsetWidth / 2 };
            }
            return null;
        };
        const held = (to: { x: number; y: number }, speed: number) => {
            const now = performance.now();
            if (shake.to(to, now) && isIn(song)) {
                shake.cameLoose(to, now);
                flushSync(() => removeSong(song.inSet!.id));
                announce(`${song.name} is out of the set`);
            }
            const next = speed < CALM && !shake.justLoose(to, now) ? besideWhich(to) : null;
            if (next?.beside !== place?.beside || next?.after !== place?.after) setComes(next);
            place = next;
        };
        return {
            gone: () => throwAway(song, at),
            held: song.inSet && held,
            letGo: (here) => {
                const into = here ? place : null;
                flushSync(() => {
                    setComes(null);
                    if (into) putBeside(song.inSet!, into.beside.inSet!, into.after);
                });
                if (into) sayPlace(song);
                return into !== null;
            },
            moved: () => { if (list.current) drawSetCables(list.current); },
        };
    }, [kept, throwAway]);
    /** Whether it can be put in the set: the open song alone begins none. */
    const joins = (song: SongSheet) => song.inSet !== undefined && (song.id !== 'now' || set > 0);
    const intoSet = (song: SongSheet) => {
        addSong(song.inSet!, songs.find(({ id }) => id === 'now')?.inSet ?? null);
        announce(`${song.name} is in the set`);
    };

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
        const from = event.target instanceof Element ? event.target.closest<HTMLElement>(LIES) : null;
        if (!from || !event.key.startsWith('Arrow') || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        if (event.altKey) {
            // To another place in the set, or into it.
            const at = songs.findIndex(({ id }) => id === from.dataset.song);
            const by = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0;
            if (at >= set && joins(songs[at]!)) intoSet(songs[at]!);
            else if (at >= 0 && at < set && by) {
                moveSong(songs[at]!.inSet!.id, at + by);
                sayPlace(songs[at]!);
            }
            return;
        }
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
                <ul ref={list} className={`songs__all${set ? ' has-set' : ''}`} style={{ gridTemplateColumns: `repeat(${columns}, ${width}px)` }} onScroll={drawDesk}>
                    {set > 1 && <SetCables order={songs.slice(0, set).map(({ id }) => id)} />}
                    {all.map((song, at) => ('empty' in song ? (
                        <li key={song.empty.id} style={{ height: height + NAME }}>
                            <Empty name={song.empty.name} width={width} height={height} back={song.empty.bringBack} />
                        </li>
                    ) : (
                        <li key={song.id} style={{ height: height + NAME }}>
                            <Sheet song={song} width={width} height={height} view={view} go={go} held={going?.id === song.id || pressed?.id === song.id} hand={song.id === 'now' || (!song.throwAway && at >= set) ? undefined : () => handOn(song, at)} />
                            <span className="songs__row">
                                <Name song={song} />
                                {song.id === 'now' && <Out />}
                                {(at < set || joins(song)) && (
                                    <span className="songs__out songs__in-set">
                                        {at < set
                                            ? <IconButton label={`Take ${song.name} out of the set`} hint={HINTS.setOut} icon={<IconUnplug />} onClick={() => removeSong(song.inSet!.id)} />
                                            : <IconButton label={`Put ${song.name} in the set`} hint={HINTS.setIn} icon={<IconPlus />} onClick={() => intoSet(song)} />}
                                    </span>
                                )}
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
