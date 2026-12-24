import { isTauri } from '../ai/tauri';

/**
 * WebKitGTK (2.52.6), the window of the desktop app on Linux, shows a canvas
 * that it draws with the graphics card as empty once the page is laid out in
 * other layers, by a look at the table of songs for example, until it is painted
 * again. What is on it is all there. A canvas in plain memory is part of the page
 * and stays, so every flat one is asked for that way there. Before the first
 * canvas is painted: the kind of a canvas is settled for good by who asks first.
 */
export function keepCanvases(canvas: { prototype: HTMLCanvasElement } = HTMLCanvasElement, linuxApp = isTauri() && /Linux/.test(navigator.userAgent)): void {
    if (!linuxApp) return;
    const { getContext } = canvas.prototype;
    canvas.prototype.getContext = function (this: HTMLCanvasElement, kind: string, options?: CanvasRenderingContext2DSettings) {
        return getContext.call(this, kind, kind === '2d' ? { willReadFrequently: true, ...options } : options);
    } as HTMLCanvasElement['getContext'];
}
