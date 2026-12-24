import type { SurfaceId } from '../store/uiViewStore';
import { isFocusableInOpenDialog } from './editableTarget';

/**
 * Give the keys to a surface: once what lay over it, or beside it, is gone.
 * That may take a moment, and who has opened something of their own by then
 * (the Ctrl+K field) goes on typing there.
 */
export function focusSurface(surface: SurfaceId): void {
    if (isFocusableInOpenDialog(document.activeElement)) return;
    document.querySelector<HTMLElement>(`[data-surface-root="${surface}"]`)?.focus({ preventScroll: true });
}
