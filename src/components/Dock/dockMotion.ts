/**
 * How the dock moves: one spring for its height, written straight onto the few
 * things that ride on it (its rooms, its edge, the transport, the cards in the
 * bottom corners), never onto the document, so a big patch is not styled again
 * on every frame.
 *
 * The canvas below makes room: what the dock would cover slides up with it, and
 * slides back when it closes.
 */

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import { isAddonOn, useAddonOn, useAddons } from '../../core/addons';
import { rubberBand, Spring } from '../../motion/spring';
import { setCanvasCovered, useCanvasStore } from '../../store/canvasStore';
import { levelBounds } from '../Canvas/levelBounds';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useArrangementStore } from '../../store/arrangementStore';
import { DOCK_SIZE, useUiViewStore } from '../../store/uiViewStore';
import { settleDock } from './dockRest';

/** The bar at the top stays clear of the dock at its tallest. */
const TOP = 46;
/** Less than this and nothing in the dock can be used. */
const LEAST = 180;
/** The transport's place above a shut dock. */
const PILL = 72;

const viewportHeight = (): number => (typeof window === 'undefined' ? 0 : window.innerHeight);
const tallest = (): number => Math.max(LEAST, viewportHeight() - (document.documentElement.classList.contains('oj-chromeless') ? 0 : TOP));

/** Whether a hand gave the dock its height while there was nothing in it. */
let sized = false;

/** With nothing in it the dock is only a strip; the first notes make it grow to its own height. */
const small = (): boolean => !sized && useArrangementStore.getState().arrangement === null;

function restingRise(): number {
    const { dockOpen, dockSize } = useUiViewStore.getState();
    if (!isAddonOn('timeline')) return 0;
    if (dockOpen && small()) return LEAST;
    return dockOpen ? Math.min(tallest(), Math.max(LEAST, Math.round(dockSize * viewportHeight()))) : 0;
}

const followers = new Set<HTMLElement>();
/** The room's own height: never less than what shows, so opening lays it out once. */
let panel = 0;
let shown = false;
let held = false;
const watchers = new Set<() => void>();

/** How far the patch would slide up for an open dock, and how far it has. */
let room = 0;
let given = 0;

function show(next: boolean): void {
    if (next === shown) return;
    shown = next;
    for (const watcher of watchers) watcher();
}

function write(element: HTMLElement, rise: number): void {
    element.style.setProperty('--oj-dock-rise', `${rise.toFixed(2)}px`);
    element.style.setProperty('--oj-dock-height', `${Math.round(panel)}px`);
}

function makeRoom(rise: number): void {
    const full = restingRise() || panel || 1;
    const wanted = room * Math.max(0, Math.min(1, rise / full));
    if (Math.abs(wanted - given) < 0.01) return;
    useCanvasStore.getState().panBy({ x: 0, y: given - wanted });
    given = wanted;
}

const spring = new Spring(0, {
    response: 0.42,
    onFrame: (rise) => {
        panel = Math.max(panel, rise);
        show(rise > 0.5 || held || useUiViewStore.getState().dockOpen);
        makeRoom(rise);
        for (const element of followers) write(element, rise);
    },
    onRest: (rise) => {
        if (rise <= 0) {
            room = 0;
            show(false);
            return;
        }
        panel = rise;
        for (const element of followers) write(element, rise);
    },
});

/** What of the patch an open dock of this height would hide, as far as it can move up and stay whole. */
function measureRoom(rise: number): number {
    const { pan, zoom } = useCanvasStore.getState();
    const bounds = levelBounds();
    if (!bounds) return 0;
    const top = bounds.y * zoom + pan.y + given;
    const bottom = top + bounds.height * zoom;
    // Only for what is on screen: a patch panned away stays where it was put.
    if (top > viewportHeight() || bottom < 0) return 0;
    return Math.max(0, Math.min(bottom - (viewportHeight() - rise - 24), top - TOP - 16));
}

let connected = false;
/** The dock follows the store from the first follower on. */
function connect(): void {
    if (connected || typeof window === 'undefined') return;
    connected = true;
    const rise = restingRise();
    panel = rise;
    cover(rise);
    shown = rise > 0;
    spring.jump(rise);
    useUiViewStore.subscribe((state, before) => {
        if (held || (state.dockOpen === before.dockOpen && state.dockSize === before.dockSize)) return;
        head();
    });
    useArrangementStore.subscribe((state, before) => {
        if (!held && (state.arrangement === null) !== (before.arrangement === null)) head();
    });
    useAddons.subscribe((state, before) => {
        if (!held && isAddonOn('timeline', state.addons) !== isAddonOn('timeline', before.addons)) head();
    });
    // A level is entered with its own view: the room made on the old one is not taken back from it.
    useCanvasNavigationStore.subscribe((state, before) => {
        if (state.currentViewNodeId === before.currentViewNodeId) return;
        room = 0;
        given = 0;
    });
    window.addEventListener('resize', () => {
        if (!held) {
            cover(restingRise());
            panel = restingRise() || panel;
            spring.jump(restingRise());
        }
    });
}

/** What an open dock of this height covers of the canvas, the transport on it included. */
const cover = (rise: number): void => setCanvasCovered(rise > 0 ? rise : PILL + 20);

function head(options?: { velocity?: number; damping?: number }): void {
    const rise = restingRise();
    cover(rise);
    if (rise > 0) room = measureRoom(rise);
    panel = Math.max(panel, rise);
    spring.to(rise, options);
}

/** Take the dock's edge in hand. */
export function holdDock(): { move: (rise: number) => void; release: (velocity: number) => void; from: number } {
    held = true;
    spring.stop();
    const from = spring.value;
    if (!useUiViewStore.getState().dockOpen) room = measureRoom(DOCK_SIZE * viewportHeight());
    return {
        from,
        move: (rise) => spring.jump(rubberBand(rise, 0, tallest())),
        release: (velocity) => {
            held = false;
            const height = viewportHeight();
            const rest = settleDock(spring.value, velocity, height, tallest());
            const view = useUiViewStore.getState();
            held = true;
            sized = true;
            if (rest > 0) view.setDockSize(rest / height);
            view.setDockOpen(rest > 0);
            held = false;
            // Thrown, it swings past a little; let go, it just arrives.
            head({ velocity, damping: Math.abs(velocity) > 600 ? 0.82 : 1 });
        },
    };
}

/** A closed dock lifts its edge a little towards a pointer that comes near. */
export function peekDock(near: boolean): void {
    if (held || useUiViewStore.getState().dockOpen) return;
    spring.to(near ? 8 : 0);
}

/** A ref for something that rides on the dock: it reads `--oj-dock-rise` and `--oj-dock-height`. */
export function useFollowsDock<T extends HTMLElement>(): (element: T | null) => void {
    const at = useRef<T | null>(null);
    return useCallback((element: T | null) => {
        if (at.current) followers.delete(at.current);
        at.current = element;
        if (!element) return;
        connect();
        followers.add(element);
        write(element, spring.value);
    }, []);
}

/** Whether any of the dock can be seen, open or on its way. */
function useDockShown(): boolean {
    return useSyncExternalStore(
        (changed) => {
            connect();
            watchers.add(changed);
            return () => { watchers.delete(changed); };
        },
        () => shown || useUiViewStore.getState().dockOpen,
    );
}

/**
 * The timeline is an add-on: taken out, it leaves with its edge and its key;
 * put in, it comes up. The engine's first word on it is neither: the dock is
 * then as it was left, and until that word nothing of one that was out shows.
 */
export function useTimelineAddon(): { timeline: boolean; dockShown: boolean } {
    const timeline = useAddonOn('timeline');
    const listed = useAddons((state) => state.addons.length > 0);
    const dockOpen = useUiViewStore((state) => state.dockOpen);
    const shows = useDockShown();
    const was = useRef<boolean | null>(null);
    useEffect(() => {
        if (listed && !timeline && dockOpen) useUiViewStore.getState().setDockOpen(false);
        if (listed && timeline && was.current === false) useUiViewStore.getState().setDockOpen(true);
        was.current = listed ? timeline : null;
    }, [listed, timeline, dockOpen]);
    return { timeline, dockShown: shows && (timeline || listed) };
}
