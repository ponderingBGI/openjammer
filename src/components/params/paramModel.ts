export const MAX_PINNED_PARAMS = 8;
/** Up to this many parameters a panel is a face of knobs; above it, a table of rows. */
export const KNOB_LIMIT = 6;
/** Above this many parameters a table is long: it has a filter, pins, and scrolls. */
export const LONG_TABLE = 24;
export function togglePinnedParam(current: readonly number[], id: number): number[] { return current.includes(id) ? current.filter((value) => value !== id) : [...current, id].slice(-MAX_PINNED_PARAMS); }
export function seededParamIds(pinned: readonly number[], touched: readonly number[]): number[] { return pinned.length > 0 ? [...pinned] : [...new Set(touched)].slice(-4); }
export function formatParamValue(value: number, pluginText?: string | null): string { return pluginText == null || pluginText === '' ? value.toFixed(2) : pluginText; }
