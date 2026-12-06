/**
 * The page's line to the desktop app in core mode (`?core=1&desktop=1`): the
 * app's `invoke` and `listen` from `window.__TAURI__`, and the project choices
 * the File menu offers there. A leaf with no imports, so the always-loaded menu
 * can use it without pulling in the core's chunk.
 */

/** What the page needs of the app. */
export interface DesktopBridge {
    invoke<T>(command: string, args?: Record<string, unknown>): Promise<T>;
    listen<T>(event: string, handler: (payload: T) => void): Promise<() => void>;
}

interface TauriGlobal {
    core?: { invoke?: (command: string, args?: Record<string, unknown>) => Promise<unknown> };
    event?: { listen?: (event: string, handler: (e: { payload: unknown }) => void) => Promise<() => void> };
}

/** The app's bridge, or null outside the desktop app. */
export function tauriBridge(): DesktopBridge | null {
    const tauri = typeof window === 'undefined' ? undefined : (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;
    const invoke = tauri?.core?.invoke;
    const listen = tauri?.event?.listen;
    if (!invoke || !listen) return null;
    return {
        invoke: <T>(command: string, args?: Record<string, unknown>) => invoke(command, args) as Promise<T>,
        listen: <T>(event: string, handler: (payload: T) => void) => listen(event, (e) => handler(e.payload as T)),
    };
}

/**
 * Which project the app serves next. `open` and `new` let the person choose a
 * folder in the system's chooser (the page never names a path); `default` is
 * `<Documents>/OpenJammer/Untitled`.
 */
export type DesktopProjectChoice = 'open' | 'new' | 'default';

/**
 * Ask the app to serve another project. Resolves to the patch it serves now,
 * or null when the person cancelled; rejects with the app's reason (a folder
 * without a patch, one with several). The page reloads once the app says the
 * engine serves the new patch.
 */
export function askDesktopProject(choice: DesktopProjectChoice, bridge: DesktopBridge | null = tauriBridge()): Promise<string | null> {
    if (!bridge) return Promise.reject(new Error('projects are opened this way in the desktop app only'));
    return bridge.invoke<string | null>('core_project', { choice });
}
