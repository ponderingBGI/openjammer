/**
 * The one dB scale every level meter in the app draws on, kept apart from any
 * engine so a face on the core and the old engine's meters share it.
 */

/** The bottom of the meter's scale. Below this the bars sit at their floor. */
export const METER_FLOOR_DB = -60;

/** Linear amplitude -> the 0..1 the meter draws. 0 dBFS lands exactly on 1. */
export function meterScale(level: number): number {
    if (!Number.isFinite(level) || level <= 0) return 0;
    const db = 20 * Math.log10(level);
    return Math.max(0, Math.min(1, 1 + db / -METER_FLOOR_DB));
}

/** Linear 0..1 to the dB a person reads, `-∞ dB` at the floor. */
export function formatDb(level: number): string {
    if (!Number.isFinite(level) || level <= 0) return '-∞ dB';
    const db = 20 * Math.log10(level);
    return db <= METER_FLOOR_DB + 0.5 ? '-∞ dB' : `${db.toFixed(1)} dB`;
}
