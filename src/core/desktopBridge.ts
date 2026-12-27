/**
 * The page's line to the desktop app in core mode (`?core=1&desktop=1`): the
 * app's `invoke` and `listen` from `window.__TAURI__`, and the project choices
 * the page offers there. A leaf with no imports but a type, so what is always
 * loaded can use it without pulling in the core's chunk.
 */

import type { KeptFiles } from './sheetLook';

/** What a command is given: its arguments by name, or bytes as they are. */
export type DesktopArgs = Record<string, unknown> | Uint8Array;

/** What the page needs of the app. */
export interface DesktopBridge {
    invoke<T>(command: string, args?: DesktopArgs): Promise<T>;
    listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

interface TauriGlobal {
    core?: { invoke?: (command: string, args?: DesktopArgs) => Promise<unknown> };
    event?: { listen?: (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void> };
}

/** The app's bridge, or null outside the desktop app. */
export function tauriBridge(): DesktopBridge | null {
    const tauri = typeof window === 'undefined' ? undefined : (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;
    const invoke = tauri?.core?.invoke;
    const listen = tauri?.event?.listen;
    if (!invoke || !listen) return null;
    return {
        invoke: <T>(command: string, args?: DesktopArgs) => invoke(command, args) as Promise<T>,
        listen: <T>(event: string, handler: (payload: T) => void) => listen(event, (e) => handler(e.payload as T)),
    };
}

/**
 * Ask the app for another project: the person chooses its folder in the
 * system's chooser. Resolves to its patch, or null when the person cancelled;
 * rejects with the app's reason (a folder without a patch, one with several).
 * With `serve` the app starts an engine for it, which cuts what plays; without,
 * the engine that runs is to go on to it. The page reloads once the app says
 * the engine serves the new patch.
 */
export function askDesktopProject(serve: boolean, bridge: DesktopBridge | null = tauriBridge()): Promise<string | null> {
    if (!bridge) return Promise.reject(new Error('projects are opened this way in the desktop app only'));
    return bridge.invoke<string | null>('core_project', { serve });
}

/** A project the app served before, one of the sheets among the songs. */
export interface DesktopRecentProject {
    /** The patch's name, without `.oj`. */
    name: string;
    /** The patch file, as the app named it. */
    patch: string;
}

/** The projects the app served lately (the last first) and the default project's patch. */
export interface DesktopProjects {
    recent: DesktopRecentProject[];
    default: string;
}

/** What the app remembers of the projects it served. */
export function desktopProjects(bridge: DesktopBridge | null = tauriBridge()): Promise<DesktopProjects> {
    if (!bridge) return Promise.reject(new Error('the desktop app keeps its recent projects'));
    return bridge.invoke<DesktopProjects>('core_projects');
}

/**
 * Serve a project from the app's recent list again. The app takes only a patch
 * it listed, so the page still never names a path of its own.
 */
export function openRecentDesktopProject(patch: string, bridge: DesktopBridge | null = tauriBridge()): Promise<string> {
    if (!bridge) return Promise.reject(new Error('projects are opened this way in the desktop app only'));
    return bridge.invoke<string>('core_open_recent', { patch });
}

/** The starter sets the app makes a project of (`src-tauri/src/core_engine/starters.rs`). */
export const DESKTOP_STARTERS: readonly string[] = ['beat', 'loop-station', 'lofi', 'night-train'];

/** Make a new project of a starter, or a plain one (`song`), in a folder of its own beside the default one. `serve` as in {@link askDesktopProject}. */
export function newDesktopStarter(starter: string, serve: boolean, bridge: DesktopBridge | null = tauriBridge()): Promise<string> {
    if (!bridge) return Promise.reject(new Error('projects are made this way in the desktop app only'));
    return bridge.invoke<string>('core_new_starter', { starter, serve });
}

/** The files of a project the app's list names, as they are kept, to draw it without serving it. */
export function lookAtDesktopProject(patch: string, bridge: DesktopBridge | null = tauriBridge()): Promise<KeptFiles> {
    if (!bridge) return Promise.reject(new Error('the desktop app reads its projects'));
    return bridge.invoke<KeptFiles>('core_look', { patch });
}

/** The files a starter set makes a project of. */
export function lookAtDesktopStarter(starter: string, bridge: DesktopBridge | null = tauriBridge()): Promise<KeptFiles> {
    if (!bridge) return Promise.reject(new Error('the desktop app reads its starter sets'));
    return bridge.invoke<KeptFiles>('core_look_at_starter', { starter });
}

/**
 * Copy the served project (its patch, layout, stored bytes, plugin copies and
 * kinds) into a new folder inside one the person picks. Resolves to that
 * folder, or null when the person cancelled.
 */
export function exportDesktopProject(bridge: DesktopBridge | null = tauriBridge()): Promise<string | null> {
    if (!bridge) return Promise.reject(new Error('the desktop app exports the project it serves'));
    return bridge.invoke<string | null>('core_export_project');
}
