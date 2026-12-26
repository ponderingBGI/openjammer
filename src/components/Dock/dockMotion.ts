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
import { DOCK_SIZE, useUiViewStore } from '../../store/uiViewStore';
import { settleDock } from './dockRest';

/** The bar at the top stays clear of the dock at its tallest. */
const TOP = 46;
/** Less than this and nothing in the dock can be used. */
const LEAST = 120;
/** The transport's place above the dock's edge. */
const PILL = 72;

const viewportHeight = (): number => (typeof window === 'undefined' ? 0 : window.innerHeight);
const tallest = (): number => Math.max(LEAST, viewportHeight() - (document.documentElement.classList.contains('oj-chromeless') ? 0 : TOP));

function restingRise(): number {
    const { dockOpen, dockSize } = useUiViewStore.getState();
    if (!isAddonOn('timeline')) return 0;
    return dockOpen ? Math.min(tallest(), Math.max(LEAST, Math.round(dockSize * viewportHeight()))) : 0;
}

/** How high the dock is once it has come to rest. */
export function useDockRest(): number {
    useAddonOn('timeline');
    return useUiViewStore(restingRise);
}

const followers = new Set<HTMLElement>();
/** The room's own height: never less than what shows, so opening lays it out once. */
let panel = 0;
let shown = false;
let held = false;
const watchers = new Set<() => void>();

/** How far the patch has slid up for the dock. */
let given = 0;
/** The way it slides: from what it had given at one height of the dock to what it gives at another. */
let slide = { from: 0, had: 0, to: 0, gives: 0 };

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
    const { from, had, to, gives } = slide;
    const along = to === from ? 0 : Math.max(0, Math.min(1, (rise - from) / (to - from)));
    const wanted = had + (gives - had) * along;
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
        hides(held ? 0 : Math.max(0, rise));
        if (rise <= 0) {
            slide = { from: 0, had: 0, to: 0, gives: 0 };
            show(false);
            return;
        }
        panel = rise;
        for (const element of followers) write(element, rise);
    },
});

/** What a dock of this height would hide of the cards now in sight, as far as they can move up and stay whole. */
function measureRoom(rise: number): number {
    const { pan, zoom } = useCanvasStore.getState();
    const end = viewportHeight() - (spring.value > 0 ? spring.value + PILL : 0);
    // Only for what is in sight: cards panned away, or under the dock already, stay where they were put.
    const bounds = levelBounds((y, height) => y * zoom + pan.y < end && (y + height) * zoom + pan.y > 0);
    if (!bounds) return 0;
    const top = bounds.y * zoom + pan.y + given;
    const bottom = top + bounds.height * zoom;
    return Math.max(0, Math.min(bottom - (viewportHeight() - rise - PILL), top - TOP - 16));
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
    hides(rise);
    useUiViewStore.subscribe((state, before) => {
        if (held || (state.dockOpen === before.dockOpen && state.dockSize === before.dockSize)) return;
        head();
    });
    useAddons.subscribe((state, before) => {
        if (!held && isAddonOn('timeline', state.addons) !== isAddonOn('timeline', before.addons)) head();
    });
    // A level is entered with its own view: the room made on the old one is not taken back from it.
    useCanvasNavigationStore.subscribe((state, before) => {
        if (state.currentViewNodeId === before.currentViewNodeId) return;
        given = 0;
        slide = { from: 0, had: 0, to: 0, gives: 0 };
    });
    window.addEventListener('resize', () => {
        if (!held) {
            cover(restingRise());
            panel = restingRise() || panel;
            slide = { from: 0, had: 0, to: restingRise(), gives: given };
            spring.jump(restingRise());
            hides(restingRise());
        }
    });
}

/** What of the canvas the dock hides, for what is under it to rest. */
function hides(underDock: number): void {
    if (useCanvasStore.getState().underDock !== underDock) useCanvasStore.setState({ underDock });
}

/** What a dock of this height covers of the canvas, the transport above it included. */
function cover(rise: number): void {
    const bottom = Math.max(rise, 20) + PILL;
    setCanvasCovered({ bottom });
    // What it still slides over is seen until it has arrived (`onRest`).
    hides(Math.min(rise, spring.value));
    document.documentElement.style.setProperty('--oj-dock-covers', `${Math.round(bottom)}px`);
}

function head(options?: { velocity?: number; damping?: number }): void {
    const rise = restingRise();
    cover(rise);
    slide = { from: spring.value, had: given, to: rise, gives: rise > 0 ? measureRoom(rise) : 0 };
    panel = Math.max(panel, rise);
    spring.to(rise, options);
}

/** Take the dock's edge in hand. */
export function holdDock(): { move: (rise: number) => void; release: (velocity: number) => void; from: number } {
    held = true;
    spring.stop();
    // The hand may uncover any of it.
    hides(0);
    const from = spring.value;
    const open = useUiViewStore.getState().dockOpen;
    const to = open ? from : DOCK_SIZE * viewportHeight();
    slide = { from: 0, had: 0, to, gives: open ? given : measureRoom(to) };
    return {
        from,
        move: (rise) => spring.jump(rubberBand(rise, 0, tallest())),
        release: (velocity) => {
            held = false;
            const height = viewportHeight();
            const rest = settleDock(spring.value, velocity, height, tallest());
            const view = useUiViewStore.getState();
            held = true;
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
