import type { ParamDecl } from '../../engine/manifest';
import { choiceAt, portWords } from '../../core/portWords';
import { noteLabel } from '../controls/noteNames';

const MAX_PINNED_PARAMS = 8;
/** Up to this many parameters a panel is a face of knobs; above it, a table of rows. */
export const KNOB_LIMIT = 9;
/** Up to this many knobs stand in one row on a card at rest; more stand three to a row. */
export const KNOBS_IN_A_ROW = 6;
/** Above this many parameters a table is long: it has a filter, pins, and scrolls. */
export const LONG_TABLE = 24;
export function togglePinnedParam(current: readonly number[], id: number): number[] { return current.includes(id) ? current.filter((value) => value !== id) : [...current, id].slice(-MAX_PINNED_PARAMS); }
export function seededParamIds(pinned: readonly number[], touched: readonly number[]): number[] { return pinned.length > 0 ? [...pinned] : [...new Set(touched)].slice(-4); }

/** How far one move of a parameter's slider goes: its own step, else about a hundredth of its range, rounded to a power of ten. */
export function stepFor(param: ParamDecl): number {
    if (param.step) return param.step;
    const span = param.max - param.min;
    if (span <= 0) return 0.01;
    const raw = span / 100;
    return 10 ** Math.floor(Math.log10(raw));
}

/** A value put on a step of its parameter, where it has steps. */
export function onStep(param: ParamDecl, value: number): number {
    if (!param.step) return value;
    // Rounded again, for a step such as 0.1 is no number of the computer's.
    return Math.min(param.max, Math.max(param.min, Number((Math.round(value / param.step) * param.step).toPrecision(12))));
}

/** Whether a parameter counts in whole numbers: it says so, or its default, min and max are whole, and its slider moves by whole steps. */
export function isWholeParam(param: ParamDecl): boolean {
    if (param.step) return Number.isInteger(param.step);
    return !param.open && Number.isInteger(param.min) && Number.isInteger(param.max) && Number.isInteger(param.default) && stepFor(param) >= 1;
}

/** What a parameter is called on a face. */
export function displayName(param: ParamDecl): string {
    if (param.shownAs) return param.shownAs;
    const parts = param.module?.split('/').filter(Boolean) ?? [];
    return parts.length > 1 ? `${parts.slice(1).join(' › ')} › ${param.name}` : param.name || `Parameter ${param.id + 1}`;
}

/** Units a kind spells out, as a dial has room for them. */
const SHORT_UNITS: Readonly<Record<string, string>> = { semitones: 'st', x: '×' };

/** The digits that mean something, no more: none after a hundred, one after ten, else two. */
export const digits = (value: number): string => String(Number(value.toFixed(Math.abs(value) >= 100 ? 0 : Math.abs(value) >= 10 ? 1 : 2)));

/**
 * A parameter's value as its row and dial show it: the plugin's own text when
 * it gives one, a word where the value is one, else the number in the unit it
 * reads best in ("5 ms", "1.2 kHz", "+7 st", "L 30").
 */
export function formatParam(param: ParamDecl, value: number): string {
    if (param.valueText != null && param.valueText !== '') return param.valueText;
    if (param.choices) return portWords(param.choices[choiceAt(param.choices, value)]!);
    if (param.least && value <= param.min) return param.least;
    if (param.reads === 'key') return noteLabel(Math.round(value));
    if (param.reads === 'percent') return `${Number((value * 100).toFixed(value < 0.1 ? 1 : 0))}%`;
    if (param.name === 'pan' && param.min === -1 && param.max === 1) {
        const side = Math.round(value * 100);
        return side === 0 ? 'C' : `${side < 0 ? 'L' : 'R'} ${Math.abs(side)}`;
    }
    const unit = param.suffix;
    if (unit === 's' && Math.abs(value) < 1 && value !== 0) return `${digits(value * 1000)} ms`;
    if (unit === 'Hz' && Math.abs(value) >= 1000) return `${digits(value / 1000)} kHz`;
    const span = param.max - param.min;
    const number = isWholeParam(param) && (param.step || Number.isInteger(value)) ? String(Math.round(value))
        : unit || param.open ? digits(value)
        // A narrow range needs its last digits: 0.999 of a string is not 1.
        : value.toFixed(span > 0 && span < 1 ? 2 - Math.floor(Math.log10(span)) : 2);
    if (!unit) return number;
    return `${unit === 'semitones' && param.min < 0 && value > 0 ? '+' : ''}${number} ${SHORT_UNITS[unit] ?? unit}`;
}
