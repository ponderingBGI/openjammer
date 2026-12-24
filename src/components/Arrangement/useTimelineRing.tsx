/**
 * The right button on the timeline, as on the canvas (`docs/shell.md`): on a
 * clip, a note or the head of a lane it brings the ring of tools, and on open
 * ground, or past the ring, it takes hold of the view.
 */

import { useCallback, useMemo, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { IconAsk } from '@openjammer/oj-ui';
import type { Position } from '../../engine/types';
import { HINTS } from '../../hints';
import { useBindingSet } from '../../keymap/useKeymap';
import { editPoint } from '../../song/editingActions';
import { timebase } from '../../song/time';
import { useArrangementStore } from '../../store/arrangementStore';
import { gridTicks, snapTimeline, useEditingContextStore } from '../../store/editingContextStore';
import { keysOf } from '../../store/keybindingsStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { openAsk } from '../Ask/openAsk';
import { noteTools } from '../PianoRoll/noteTools';
import { askOnOpenGround } from './openGround';
import { POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';
import { ToolRing, type OpenRing, type RingTool } from '../Ring/ToolRing';
import { clipTools } from './clipTools';
import { stretchTools } from './stretchTools';
import { laneTools, lineTools } from './laneTools';

type By = OpenRing['by'];

/** What a thing on the timeline is, and which one: a note, a clip, the line of a dial, a marked stretch of time, or a track by its lane. */
function named(thing: HTMLElement): { kind: 'noteIds' | 'clipIds' | 'trackIds' | 'line' | 'marked'; id: string } {
    const { noteId, clipId, trackId, laneId, marked } = thing.dataset;
    return marked ? { kind: 'marked', id: marked } : laneId ? { kind: 'line', id: laneId } : noteId ? { kind: 'noteIds', id: noteId } : clipId ? { kind: 'clipIds', id: clipId } : { kind: 'trackIds', id: trackId! };
}

/** The clip, the note, the line, the marked stretch or, on its head, the lane a press is on. Over a clip of sound lie its fades, which are its own too. */
function thingUnder({ target, clientX }: MouseEvent): HTMLElement | null {
    if (!(target instanceof Element)) return null;
    const note = target.closest<HTMLElement>('[data-note-id]');
    if (note) return note;
    const line = target.closest('.arrangement-automation__header, .arrangement-automation__field');
    if (line) return line.closest('[data-track-id]')?.querySelector<HTMLElement>('[data-lane-id]') ?? null;
    const head = target.closest('.arrangement-track__header:not(.is-blank)');
    if (head) return head.closest<HTMLElement>('[data-track-id]');
    const marked = target.closest('.arrangement-lane')?.querySelector<HTMLElement>('.arrangement-marked');
    const box = marked?.getBoundingClientRect();
    if (marked && box && clientX >= box.left && clientX <= box.right) return marked;
    const clip = target.closest('.arrangement-clip, .arrangement-clip-shape');
    return (clip?.matches('.arrangement-clip-shape') ? clip.previousElementSibling : clip)?.closest<HTMLElement>('[data-clip-id]') ?? null;
}

/** The ticks of the song at a place in a lane: the grid's nearest, and the very one. */
function ticksAt(thing: HTMLElement, clientX: number): number[] {
    const { arrangement } = useArrangementStore.getState();
    const { gridUnit, snapMode, viewports: { arrangement: { pxPerTick } } } = useEditingContextStore.getState();
    const lane = thing.closest('.arrangement-lane');
    if (!arrangement || !lane) return [];
    const { ticksPerBeat, ticksPerBar } = timebase(arrangement);
    const rawTick = (clientX - lane.getBoundingClientRect().left) / pxPerTick;
    const { tick } = snapTimeline({ rawTick, gridUnitTicks: gridTicks(gridUnit, ticksPerBeat, ticksPerBar, pxPerTick), anchorTicks: [], pxPerTick, mode: snapMode });
    return [Math.round(tick), Math.round(rawTick)];
}

const chosenIds = () => useEditingContextStore.getState().viewports.arrangement.selection;

/** What of `kind` is chosen, or for a line there: it is shown, there is nothing to choose. */
function chosenOf(kind: ReturnType<typeof named>['kind']): (string | null)[] {
    if (kind === 'line') return Object.values(useTrackLaneViewStore.getState().automationLaneByTrack);
    const { timeRange, ...ids } = chosenIds();
    return kind === 'marked' ? (timeRange ? [`${timeRange.fromTick}-${timeRange.toTick}`] : []) : ids[kind];
}

/** The view goes with the hand until the button comes up. One that went nowhere was a press on the ground: `pressed`. */
function holdView(view: HTMLElement, from: Position, pressed?: () => void): void {
    let last = from;
    let went = 0;
    const move = (event: globalThis.MouseEvent) => {
        went += Math.hypot(event.clientX - last.x, event.clientY - last.y);
        view.scrollLeft -= event.clientX - last.x;
        view.scrollTop -= event.clientY - last.y;
        last = { x: event.clientX, y: event.clientY };
    };
    const stop = (event: Event) => {
        if (event.type === 'mouseup' && went < POINTER_DRAG_THRESHOLD_PX) pressed?.();
        delete view.dataset.held;
        window.removeEventListener('mousemove', move);
        window.removeEventListener('mouseup', stop);
        window.removeEventListener('blur', stop);
    };
    view.dataset.held = '';
    useEditingContextStore.setState({ followPlayhead: false });
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', stop);
    window.addEventListener('blur', stop);
}

export function useTimelineRing(scrollRef: RefObject<HTMLElement | null>): { ring: ReactNode; onMouseDown: (event: MouseEvent) => void; onContextMenu: (event: MouseEvent) => void } {
    const [ring, setRing] = useState<OpenRing | null>(null);
    const rings = useRef(0);
    const gone = useCallback((id: number) => setRing((now) => (now?.id === id ? null : now)), []);

    const pan = useCallback((from: Position, pressed?: () => void) => { if (scrollRef.current) holdView(scrollRef.current, from, pressed); }, [scrollRef]);

    /** What the hand points at is chosen, unless it is among what is. */
    const open = useCallback((thing: HTMLElement, at: Position, by: By) => {
        const { kind, id } = named(thing);
        const chosen = () => chosenOf(kind);
        if (kind !== 'line' && kind !== 'marked' && !chosen().includes(id)) useEditingContextStore.getState().setSelection('arrangement', { [kind]: [id] });
        useEditingContextStore.setState({ followPlayhead: false });
        const ticks = () => (by === 'key' ? [editPoint()] : ticksAt(thing, at.x));
        const own = kind === 'noteIds' ? noteTools(ticks()) : kind === 'clipIds' ? clipTools(ticks()) : kind === 'line' ? lineTools(id) : kind === 'marked' ? stretchTools() : laneTools();
        if (!own.length) return;
        const song = useArrangementStore.getState().arrangement;
        // Up asks, as on a card.
        const tools: RingTool[] = [{ id: 'ask', way: 0, icon: <IconAsk />, hint: { ...HINTS.cardAsk, keys: keysOf('commandBar.toggle') }, run: () => openAsk({ over: at }) }, ...own];
        setRing({
            id: ++rings.current,
            title: thing.getAttribute('aria-label') ?? '',
            at,
            by,
            tools,
            ground: {
                room: () => ({ x: 0, y: 0, width: window.innerWidth, height: window.innerHeight }),
                follow: (from, moved) => {
                    const view = scrollRef.current;
                    const { scrollLeft = 0, scrollTop = 0 } = view ?? {};
                    const { pxPerTick } = useEditingContextStore.getState().viewports.arrangement;
                    const onScroll = () => moved(view && { x: from.x - (view.scrollLeft - scrollLeft), y: from.y - (view.scrollTop - scrollTop) });
                    view?.addEventListener('scroll', onScroll);
                    const stops = [
                        // Zoomed, or what it is about not chosen any more: it was for another view.
                        useEditingContextStore.subscribe((now) => (now.viewports.arrangement.pxPerTick !== pxPerTick || !chosen().includes(id)) && moved(null)),
                        // A tool that shows what it would do puts the song back as it was.
                        useArrangementStore.subscribe(({ arrangement: now, isGestureOpen }) => !isGestureOpen() && (now?.tracks !== song?.tracks || now?.locations !== song?.locations) && moved(null)),
                    ];
                    return () => {
                        view?.removeEventListener('scroll', onScroll);
                        stops.forEach((stop) => stop());
                    };
                },
            },
        });
    }, [scrollRef]);

    // The menu key, about the last one chosen.
    useBindingSet(useMemo(() => ({
        id: 'timeline-ring',
        scope: 'surface' as const,
        surface: 'arrangement' as const,
        entries: [{
            actionId: 'arrangement.tools',
            inherit: true,
            run: () => {
                const { noteIds, clipIds, trackIds, timeRange } = chosenIds();
                const [kind, last] = noteIds.length ? ['note', noteIds.at(-1)] : clipIds.length ? ['clip', clipIds.at(-1)] : ['track', trackIds.at(-1)];
                const thing = document.querySelector<HTMLElement>(timeRange ? '.arrangement-marked' : `${kind === 'track' ? '.arrangement-track' : ''}[data-${kind}-id="${CSS.escape(last ?? '')}"]`);
                if (!thing) return true;
                const { left, top, width, height } = (thing.querySelector('.arrangement-track__header') ?? thing).getBoundingClientRect();
                open(thing, { x: left + width / 2, y: top + height / 2 }, 'key');
                return true;
            },
        }],
    }), [open]));

    return {
        ring: ring && <ToolRing key={ring.id} ring={ring} onPast={(from) => pan(from)} onGone={gone} />,
        onMouseDown: (event) => {
            if (event.button !== 2 || (event.target as Element).closest('input, select')) return;
            event.preventDefault();
            const at = { x: event.clientX, y: event.clientY };
            const thing = thingUnder(event);
            if (thing) open(thing, at, 'hold');
            else if (scrollRef.current?.contains(event.target as Node)) pan(at, () => askOnOpenGround({ clientX: at.x, clientY: at.y }));
        },
        // The mouse has opened the ring already; a finger held down opens it here.
        onContextMenu: (event) => {
            if ((event.target as Element).closest('input, select')) return;
            event.preventDefault();
            const thing = (event.nativeEvent as PointerEvent).pointerType === 'touch' && thingUnder(event);
            if (thing) open(thing, { x: event.clientX, y: event.clientY }, 'press');
        },
    };
}
