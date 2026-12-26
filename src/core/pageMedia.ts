/** Whether the page can play a video or a song by itself. Asked before it tries: a webview on Linux that lacks a part of GStreamer ends instead of saying so (`src-tauri/src/media.rs`). */

import { tauriBridge } from './desktopBridge';

let known: Promise<boolean> | null = null;

export const pagePlays = (): Promise<boolean> => (known ??= tauriBridge()?.invoke<boolean>('media_plays').then((plays) => plays !== false, () => true) ?? Promise.resolve(true));
