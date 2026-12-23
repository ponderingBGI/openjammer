import { DOCK_SIZE } from '../../store/uiViewStore';

/**
 * Where the dock comes to rest when the hand lets go at `rise` px, moving at
 * `velocity` px a second: where the throw would carry it, then shut, the usual
 * height or full when one of those is near, else right there.
 */
export function settleDock(rise: number, velocity: number, window: number, tallest: number): number {
    const landing = rise + velocity * 0.18;
    const usual = window * DOCK_SIZE;
    if (landing < usual * 0.5) return 0;
    if (landing > tallest - window * 0.12) return tallest;
    if (Math.abs(landing - usual) < window * 0.05) return usual;
    return Math.max(usual * 0.6, landing);
}
