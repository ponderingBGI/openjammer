import { useRef, useState } from 'react';
import type { CSSProperties, PointerEvent as ReactPointerEvent } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { songId } from '../../core/coreSongNotes';
import { HINTS } from '../../hints';
import { carryPart, chooseSection } from '../../song/editingActions';
import { goWhilePlaying } from '../../song/goTo';
import { beginsAt, placesFor, sectionSpans, type SectionSpan } from '../../song/sections';
import type { Timebase } from '../../song/time';
import type { Arrangement, Location } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { ComesNext } from './ComesNext';
import { scrollAtEdge } from './edgeScroll';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';

/** A name with less room than this (px) says nothing: its flag stands alone until it is pointed at. */
const LEAST_NAME = 56;

interface SectionsRowProps {
    /** The sections and marks of the song. */
    locations: Location[];
    songEnd: number;
    timebase: Timebase;
    pxPerTick: number;
    /** The tick under a pointer, as it is and by the grid. */
    tickUnder: (clientX: number) => number;
    tickOnGrid: (event: PointerEvent, element: HTMLElement) => number;
    clearGuide: () => void;
}

/** What is in the hand: a name on its way, over the place its music has come to. */
interface Held {
    name: string;
    left: number;
    width: number;
}

/**
 * The names of a song's parts, over its bars. A press on one chooses all that
 * sounds in it, and while the song plays it goes there in time. Pulled along,
 * it takes its music to another place and the rest closes up; with Ctrl it
 * leaves a copy. A mark is a point in time and only moves itself: its name has
 * the room up to the next one, and is read whole when it is pointed at.
 */
export function SectionsRow({ locations, songEnd, timebase, pxPerTick, tickUnder, tickOnGrid, clearGuide }: SectionsRowProps) {
    const [held, setHeld] = useState<Held | null>(null);
    const chosen = useEditingContextStore((state) => state.viewports.arrangement.selection.sectionIds);
    const naming = useEditingContextStore((state) => state.namingLocationId);
    /** A name that was pulled along is let go with a click, which is no press on it. */
    const pulled = useRef(false);

    const pullMark = (event: ReactPointerEvent<HTMLElement>, { id, startTick, endTick }: Location) => {
        const element = event.currentTarget;
        const store = useArrangementStore.getState();
        const down = event.clientX;
        let gesture: number | null = null;
        const cleanup = ownPointerGesture(event.pointerId, {
            move(native) {
                if (gesture === null && Math.abs(native.clientX - down) < POINTER_DRAG_THRESHOLD_PX) return;
                pulled.current = true;
                gesture ??= store.beginGesture('Move marker');
                const tick = tickOnGrid(native, element);
                store.previewGesture({ kind: 'moveLocation', locationId: id!, startTick: tick, ...(endTick !== undefined && { endTick: tick + endTick - startTick }) });
            },
            commit(native) {
                cleanup();
                clearGuide();
                if (gesture !== null) store.commitGesture(gesture);
                else chooseSection(id!, native.ctrlKey || native.metaKey);
            },
            abort() { cleanup(); clearGuide(); if (gesture !== null) store.abortGesture(); },
        }, 'arrangement', scrollAtEdge(event, 'x', () => gesture !== null));
    };

    const pullSection = (event: ReactPointerEvent<HTMLElement>, id: string) => {
        const store = useArrangementStore.getState();
        const song = store.arrangement;
        const spans = sectionSpans(song?.locations ?? [], songEnd);
        const span = spans.find(({ location }) => location.id === id);
        if (!song || !span) return;
        const context = useEditingContextStore.getState();
        const before = context.viewports.arrangement.selection;
        const down = event.clientX;
        const grab = tickUnder(down) - span.fromTick;
        let gesture: number | null = null;
        let place = { at: span.fromTick, copy: false };
        const pull = (native: PointerEvent) => {
            const left = Math.max(0, tickUnder(native.clientX) - grab);
            const copy = native.ctrlKey || native.metaKey;
            const at = nearestPlace(spans, span, left, songEnd, timebase, copy);
            setHeld({ name: span.location.name, left, width: span.toTick - span.fromTick });
            if (at === place.at && copy === place.copy) return;
            place = { at, copy };
            store.previewGesture(carryPart(song, span, at, copy));
            choosePart(useArrangementStore.getState().arrangement!, songEnd, beginsAt(span, at, copy), span.location.name);
        };
        const end = () => { cleanup(); setHeld(null); };
        const cleanup = ownPointerGesture(event.pointerId, {
            move(native) {
                if (span.location.locked) return;
                if (gesture === null) {
                    if (Math.abs(native.clientX - down) < POINTER_DRAG_THRESHOLD_PX || store.isGestureOpen()) return;
                    pulled.current = true;
                    chooseSection(id);
                    gesture = store.beginGesture(`Move ${span.location.name}`);
                }
                pull(native);
            },
            commit(native) {
                end();
                if (gesture === null) return chooseSection(id, native.ctrlKey || native.metaKey, native.shiftKey);
                if (!place.copy && place.at === span.fromTick) return store.abortGesture();
                store.commitGesture(gesture);
                useEditingContextStore.getState().beginSelectionOpHistory('arrangement');
            },
            abort() {
                end();
                if (gesture === null) return;
                store.abortGesture();
                useEditingContextStore.getState().putSelection('arrangement', before);
            },
        }, 'arrangement', scrollAtEdge(event, 'x', () => gesture !== null));
    };

    const press = (event: ReactPointerEvent<HTMLElement>, location: Location) => {
        event.stopPropagation();
        if (!location.id || event.button !== 0) return;
        pulled.current = false;
        if (location.kind === 'section') pullSection(event, location.id);
        else pullMark(event, location);
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch { /* Window listeners own completion. */ }
    };

    const place = (fromTick: number, width?: number): CSSProperties => ({ left: fromTick * pxPerTick, ...(width !== undefined && { width: width * pxPerTick }) });
    const starts = [...new Set(locations.map(({ startTick }) => startTick))].sort((a, b) => a - b);
    /** How far it is from a mark to what comes next, in px. */
    const roomFrom = (tick: number): number | undefined => {
        const next = starts.find((start) => start > tick);
        return next === undefined ? undefined : (next - tick) * pxPerTick;
    };
    const ends = new Map(sectionSpans(locations, songEnd).map(({ location, toTick }) => [location, toTick]));
    return (
        <Hint {...HINTS.arrangementSections}><div className="arrangement-sections-row">
            {locations.map((location) => {
                const { id, name, startTick, endTick, kind } = location;
                // A section goes on to the next one; a mark is a point in time, as wide as its name.
                const isMark = kind === 'mark';
                const end = ends.get(location) ?? endTick;
                const where = place(startTick, isMark || end === undefined ? undefined : end - startTick);
                const room = isMark ? roomFrom(startTick) : undefined;
                if (id && naming === id) return <NameField key={id} location={location} style={{ width: 120, ...where }} />;
                const isChosen = Boolean(id && chosen.includes(id));
                return (
                    <button
                        type="button" key={id ?? name} data-location-id={id} data-press={isMark || !id ? undefined : `section.${songId(id)}`} style={room === undefined ? where : { ...where, '--room': `${Math.floor(room)}px` } as CSSProperties}
                        className={`arrangement-section-chip${isMark ? ' arrangement-section-chip--mark' : ''}${room !== undefined && room < LEAST_NAME ? ' is-tight' : ''}${isChosen ? ' is-selected' : ''}${isChosen && held ? ' is-landing' : ''}`}
                        onPointerDown={(event) => press(event, location)}
                        onClick={(event) => {
                            if (!id) return;
                            if (!pulled.current && !event.ctrlKey && !event.metaKey && !event.shiftKey) goWhilePlaying(id);
                            // From the keys: a hand has chosen it when it let go.
                            if (event.detail === 0) chooseSection(id, event.ctrlKey || event.metaKey, event.shiftKey);
                        }}
                    ><ComesNext startTick={startTick} /><span className="arrangement-section-chip__label">{name}</span></button>
                );
            })}
            {held && <div className="arrangement-section-chip arrangement-section-chip--held" aria-hidden="true" style={place(held.left, held.width)}><span className="arrangement-section-chip__label">{held.name}</span></div>}
        </div></Hint>
    );
}

/** Where a section goes that a hand holds with its beginning at `left`. */
function nearestPlace(spans: readonly SectionSpan[], span: SectionSpan, left: number, songEnd: number, timebase: Timebase, copy: boolean): number {
    const away = (at: number) => Math.abs(beginsAt(span, at, copy) - left);
    return placesFor(spans, span, songEnd, timebase, copy).reduce((best, at) => (away(at) < away(best) ? at : best));
}

/** The part is chosen where it is now. */
function choosePart(song: Arrangement, songEnd: number, fromTick: number, name: string) {
    const now = sectionSpans(song.locations ?? [], songEnd).find(({ location }) => location.startTick === fromTick && location.name === name);
    if (now?.location.id) chooseSection(now.location.id);
}

function NameField({ location, style }: { location: Location; style: CSSProperties }) {
    const [draft, setDraft] = useState(location.name);
    const done = () => useEditingContextStore.setState({ namingLocationId: null });
    const keep = () => {
        const name = draft.trim();
        if (name && name !== location.name) useArrangementStore.getState().apply({ kind: 'setLocationName', locationId: location.id!, name });
        done();
    };
    return (
        <input
            className="arrangement-section-chip" style={style} aria-label={`Rename ${location.name}`} autoFocus value={draft}
            onFocus={(event) => event.currentTarget.select()} onPointerDown={(event) => event.stopPropagation()}
            onChange={(event) => setDraft(event.target.value)} onBlur={keep}
            onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.blur(); else if (event.key === 'Escape') done(); }}
        />
    );
}
