/**
 * Which surface a patch opens on, and what the address asks for.
 *
 * - `?view=studio` (or `canvas`, `arrangement`) opens that surface, whatever
 *   was kept: the address Lycatra embeds wins.
 * - `?chrome=0` hides the app's top bar and transport pill, so a view can sit
 *   inside another product; the surfaces then start at the window's top.
 * - Otherwise the surface last chosen for this patch is kept in the browser
 *   (`localStorage`, one key per patch) and comes back when the patch is
 *   served again. The arrangement kept nothing before this; on the core,
 *   where there is a patch to keep it for, all three surfaces are kept the
 *   same way. Off the core the canvas opens, as always.
 */

import { useEffect, useRef } from 'react';
import { isCoreMode, inWebCore } from '../../core/coreSwitch';
import { pictureEmbed } from '../../core/pictureEmbedMode';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useUiViewStore, type SurfaceId } from '../../store/uiViewStore';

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

/** Whether the transport pill shows: never with `?chrome=0`, and never in Studio, which is pictures, not music. */
export function showsTransport(surface: SurfaceId, chromeless: boolean): boolean {
    return !chromeless && surface !== 'studio';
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

/** The surface kept for a patch, or null. */
export function recallSurface(key: string): SurfaceId | null {
    const kept = storage()?.getItem(`${KEY_PREFIX}${key}`) ?? null;
    return kept && KEPT.has(kept as SurfaceId) ? (kept as SurfaceId) : null;
}

/** Keep the surface chosen for a patch. The piano roll is kept as the arrangement it is a room of. */
export function rememberSurface(key: string, surface: SurfaceId): void {
    const kept = surface === 'pianoroll' ? 'arrangement' : surface;
    try {
        storage()?.setItem(`${KEY_PREFIX}${key}`, kept);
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

/**
 * Open the surface the address asks for, else the one kept for this patch, once
 * the patch is known; keep every later choice for it. On the core only.
 */
export function useSurfaceMemory(): void {
    const patch = useCoreRuntime((state) => state.engine?.patch);
    const live = useCoreRuntime((state) => state.binding !== null);
    const opened = useRef<string | null>(null);
    const asked = useRef(typeof window !== 'undefined' ? viewFromAddress(window.location.search) : null);
    useEffect(() => {
        if (!isCoreMode() || !live || pictureEmbed(window.location.search)) return undefined;
        const web = inWebCore();
        const key = patchKey(patch, web, web ? storage()?.getItem(WEB_PROJECT) ?? null : null);
        if (opened.current !== key) {
            opened.current = key;
            const wanted = asked.current ?? recallSurface(key);
            // The address is read for the first patch only: a patch opened later opens as it was kept.
            asked.current = null;
            const view = useUiViewStore.getState();
            if (wanted === 'studio') view.openStudio();
            else if (wanted && wanted !== view.surface) view.setSurface(wanted);
        }
        return useUiViewStore.subscribe((state, before) => {
            if (state.surface !== before.surface) rememberSurface(key, state.surface);
        });
    }, [patch, live]);
}
