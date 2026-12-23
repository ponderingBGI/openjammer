const MAX_PINNED_PARAMS = 8;
/** Up to this many parameters a panel is a face of knobs; above it, a table of rows. */
export const KNOB_LIMIT = 9;
/** Up to this many knobs stand in one row on a card at rest; more stand three to a row. */
export const KNOBS_IN_A_ROW = 6;
/** Above this many parameters a table is long: it has a filter, pins, and scrolls. */
export const LONG_TABLE = 24;
export function togglePinnedParam(current: readonly number[], id: number): number[] { return current.includes(id) ? current.filter((value) => value !== id) : [...current, id].slice(-MAX_PINNED_PARAMS); }
export function seededParamIds(pinned: readonly number[], touched: readonly number[]): number[] { return pinned.length > 0 ? [...pinned] : [...new Set(touched)].slice(-4); }
import type { ParamDecl } from '../../engine/manifest';

/** How far one move of a parameter's slider goes: 1 for a stepped one, else about a hundredth of its range, rounded to a power of ten. */
export function stepFor(param: ParamDecl): number {
    if (param.stepped || param.choices) return 1;
    const span = param.max - param.min;
    if (span <= 0) return 0.01;
    const raw = span / 100;
    return 10 ** Math.floor(Math.log10(raw));
}

/** Whether a parameter counts in whole numbers: its default, min and max are whole, and its slider moves by whole steps. */
export function isWholeParam(param: ParamDecl): boolean {
    return Number.isInteger(param.min) && Number.isInteger(param.max) && Number.isInteger(param.default) && stepFor(param) >= 1;
}

/** Units a kind spells out, as a dial has room for them. */
const SHORT_UNITS: Readonly<Record<string, string>> = { semitones: 'st' };

/**
 * A parameter's value as its row and dial show it: the plugin's own text when
 * it gives one, else the number (whole for a whole parameter, "20", else with
 * two decimals, "0.60") and its unit ("600 s").
 */
export function formatParam(param: ParamDecl, value: number): string {
    if (param.valueText != null && param.valueText !== '') return param.valueText;
    if (param.choices) return param.choices[Math.round(value)] ?? String(value);
    const number = isWholeParam(param) && Number.isInteger(value) ? String(value) : value.toFixed(2);
    return param.suffix ? `${number} ${SHORT_UNITS[param.suffix] ?? param.suffix}` : number;
}
