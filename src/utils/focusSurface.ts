import type { SurfaceId } from '../store/uiViewStore';

/** Give the keys to a surface: once what lay over it, or beside it, is gone. */
export function focusSurface(surface: SurfaceId): void {
    document.querySelector<HTMLElement>(`[data-surface-root="${surface}"]`)?.focus({ preventScroll: true });
}
