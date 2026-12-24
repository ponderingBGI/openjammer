/**
 * Going dark or light. Where the browser can, the new light spreads over
 * everything from the place it was switched on, as a lamp fills a room; the
 * sound goes on, since none of it is made here.
 */

import { applyTheme, getThemeById, saveThemeId } from '@openjammer/oj-tokens';

/** Put a theme on and keep it. False when there is none of that name. */
export function changeTheme(id: string, from?: Element | null): boolean {
    const theme = getThemeById(id);
    if (!theme) return false;
    const put = () => {
        applyTheme(theme);
        saveThemeId(id);
    };
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!from || still || typeof document.startViewTransition !== 'function') {
        put();
        return true;
    }
    const box = from.getBoundingClientRect();
    const x = box.left + box.width / 2;
    const y = box.top + box.height / 2;
    const reach = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
    document.startViewTransition(put).ready.then(
        () => document.documentElement.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${reach}px at ${x}px ${y}px)`] },
            { duration: 560, easing: 'cubic-bezier(0.3, 0, 0.2, 1)', pseudoElement: '::view-transition-new(root)' },
        ),
        // Left out, as in a tab that is not seen: the theme is on all the same.
        () => {},
    );
    return true;
}
