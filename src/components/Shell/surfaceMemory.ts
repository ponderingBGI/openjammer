/**
 * How a patch opens, and what the address asks for.
 *
 * - `?view=arrangement` opens with the timeline up, `?view=canvas` with it
 *   down, `?view=studio` in Studio, whatever was kept: the address wins.
 * - `?chrome=0` hides the app's controls and the transport, so a view can sit
 *   inside another product.
 * - Otherwise the timeline is up, or as it was left for this patch in this
 *   browser (`localStorage`, one key per patch).
 */

import { useEffect, useLayoutEffect, useRef } from 'react';
import { inWebCore } from '../../core/coreSwitch';
import { useCoreRuntime } from '../../core/coreRuntime';
import { liveBinding } from '../../core/liveBinding';
import { fitLevel } from '../Canvas/levelBounds';
import { useGraphStore } from '../../store/graphStore';
import { coversCanvas, useUiViewStore, type SurfaceId } from '../../store/uiViewStore';

const KEY_PREFIX = 'openjammer:surface:';
/** Where the engine in a page keeps the project it opens (`web/webProjects.ts` `REMEMBERED`). */
const WEB_PROJECT = 'openjammer:core-web-project';

const KEPT: ReadonlySet<SurfaceId> = new Set(['canvas', 'arrangement', 'studio']);

/** The surface an address asks for (`?view=studio`), or null. */
export function viewFromAddress(search: string): SurfaceId | null {
    const view = new URLSearchParams(search).get('view');
    return view && KEPT.has(view as SurfaceId) ? (view as SurfaceId) : null;
}

/** Whether an address hides the app's chrome (`?chrome=0`). */
export function chromeHidden(search: string): boolean {
    return new URLSearchParams(search).get('chrome') === '0';
}

/** Whether the transport shows: never with `?chrome=0`, and never over what covers the canvas: Studio, which is pictures, not music, and ComfyUI's page. */
export function showsTransport(surface: SurfaceId, chromeless: boolean): boolean {
    return !chromeless && !coversCanvas(surface);
}

/**
 * The name a patch's choice is kept under: the patch's file where the app
 * knows it (the desktop app's engine), the project in a page, or one for
 * every patch an engine serves behind a door (whose address changes each time
 * it is served).
 */
export function patchKey(patch: string | undefined, web: boolean, project: string | null): string {
    if (patch) return `file:${patch}`;
    if (web) return `page:${project ?? ''}`;
    return 'door';
}

function storage(): Storage | null {
    try {
        return typeof localStorage === 'undefined' ? null : localStorage;
    } catch {
        return null;
    }
}

/** How a patch was left, or null. */
export function recallSurface(key: string): SurfaceId | null {
    const kept = storage()?.getItem(`${KEY_PREFIX}${key}`) ?? null;
    return kept && KEPT.has(kept as SurfaceId) ? (kept as SurfaceId) : null;
}

/** Keep how a patch was left: in Studio, with the timeline up, or with it down. */
export function rememberSurface(key: string, surface: SurfaceId): void {
    try {
        storage()?.setItem(`${KEY_PREFIX}${key}`, surface);
    } catch {
        // A full or refused storage keeps nothing: the canvas opens next time.
    }
}

/** The chrome is hidden for the whole page: the surfaces start at the top. Read once. */
export function applyChrome(search: string, root: HTMLElement = document.documentElement): boolean {
    const hidden = chromeHidden(search);
    root.classList.toggle('oj-chromeless', hidden);
    return hidden;
}

const leftAs = (state: { surface: SurfaceId; dockOpen: boolean }): SurfaceId =>
    (state.surface === 'studio' ? 'studio' : state.dockOpen ? 'arrangement' : 'canvas');

/** Open as the address asks, else as this patch was left, once the patch is known; keep every later choice for it. */
export function useSurfaceMemory(): void {
    const patch = useCoreRuntime((state) => state.engine?.patch);
    const live = useCoreRuntime((state) => state.binding !== null);
    const opened = useRef<string | null>(null);
    const asked = useRef(typeof window !== 'undefined' ? viewFromAddress(window.location.search) : null);
    // Whole in view before the first cards are painted, or they would show in one place and jump to another.
    const shown = useRef(false);
    const hasCards = useGraphStore((state) => state.nodes.size > 0);
    useLayoutEffect(() => {
        if (!hasCards || shown.current) return;
        shown.current = true;
        fitLevel();
    }, [hasCards]);
    useEffect(() => {
        if (!live) return undefined;
        const web = inWebCore();
        const key = patchKey(patch, web, web ? storage()?.getItem(WEB_PROJECT) ?? null : null);
        if (opened.current !== key) {
            opened.current = key;
            const wanted = asked.current ?? recallSurface(key);
            // The address is read for the first patch only: a patch opened later opens as it was kept.
            asked.current = null;
            const view = useUiViewStore.getState();
            if (wanted === 'studio') view.openStudio();
            else if (wanted) view.setDockOpen(wanted === 'arrangement');
            // And once more when all of it is drawn: a card can turn out larger, and the timeline be up or down.
            void liveBinding().then(() => requestAnimationFrame(() => requestAnimationFrame(fitLevel)));
        }
        return useUiViewStore.subscribe((state, before) => {
            if (leftAs(state) !== leftAs(before)) rememberSurface(key, leftAs(state));
        });
    }, [patch, live]);
}
