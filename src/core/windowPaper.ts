/**
 * The desktop app's window has the colour of the theme's canvas, also before
 * the page is there at the next start (`src-tauri/src/paper.rs`): else it
 * opens in white.
 */

import { getSavedThemeId, getThemeById } from '@openjammer/oj-tokens';
import type { DesktopBridge } from './desktopBridge';

export function keepWindowPaper(bridge: DesktopBridge): void {
    const say = () => void bridge.invoke('window_paper', { colour: getThemeById(getSavedThemeId())!.colors.bgCanvas }).catch((error: unknown) => console.warn('[desktop] the window keeps its colour:', error));
    window.addEventListener('openjammer:theme-change', say);
    say();
}
