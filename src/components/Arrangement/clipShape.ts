/**
 * A clip's gain and fades, as the arrangement draws and edits them: the
 * curves the engine plays (`core/oj-timeline`, `Curve`), the height the gain
 * line stands at, and the words a readout says. Pure, so it is tested alone.
 */

import { swellAt } from '../../song/envelope';
import type { ArrangementClip, ClipFade, FadeShape } from '../../song/types';
import { placeOfGain } from './laneLevel';

/** The curves in the order a double-click on a fade handle goes through them. */
export const FADE_SHAPES: readonly FadeShape[] = ['linear', 'constantPower', 'fast', 'slow', 'symmetric'];

/** What each curve is called on screen. */
const FADE_SHAPE_LABEL: Record<FadeShape, string> = {
    linear: 'Linear',
    constantPower: 'Constant power',
    fast: 'Fast',
    slow: 'Slow',
    symmetric: 'S-curve',
};

/**
 * The gain of a fade in when `x` of it has gone, 0 (silent) to 1: the same
 * curves the engine plays. A fade out is the same curve played backwards.
 */
export function fadeGain(shape: FadeShape | undefined, x: number): number {
    const t = Math.max(0, Math.min(1, x));
    switch (shape ?? 'linear') {
        case 'constantPower': return Math.sin(t * Math.PI / 2);
        case 'fast': return 1 - (1 - t) * (1 - t);
        case 'slow': return t * t;
        case 'symmetric': return 0.5 - 0.5 * Math.cos(t * Math.PI);
        default: return t;
    }
}

/** The curve after `shape`, round again to the first. */
export function nextShape(shape: FadeShape | undefined): FadeShape {
    const at = FADE_SHAPES.indexOf(shape ?? 'linear');
    return FADE_SHAPES[(at + 1) % FADE_SHAPES.length]!;
}

/** The quietest the gain line goes before it is silence, in dB. */
const GAIN_FLOOR_DB = -60;
/** The loudest a clip's gain goes: four times, as the song holds it. */
const GAIN_CEILING_DB = 12;

/** A linear gain in dB: `-Infinity` for silence. */
export function gainToDb(gain: number | undefined): number {
    const g = gain ?? 1;
    return g > 0 ? 20 * Math.log10(g) : -Infinity;
}

/** A gain in dB as a linear one: at or below the floor is silence. Rounded to a tenth of a dB. */
export function dbToGain(db: number): number {
    if (!(db > GAIN_FLOOR_DB)) return 0;
    const tenth = Math.round(Math.min(GAIN_CEILING_DB, db) * 10) / 10;
    return Math.pow(10, tenth / 20);
}

/** Where the gain line stands in a clip, 0 at its bottom to 1 at its top: by the law of a lane's level, so 0 dB is a little above the middle. */
export const gainHeight = (gain: number | undefined): number => placeOfGain(gain ?? 1);

/** How loud a clip is `tick` ticks into it: its gain, where the line of it is there. */
export const levelAt = ({ gain = 1, envelope }: Pick<ArrangementClip, 'gain' | 'envelope'>, tick: number): number => gain * swellAt(envelope, tick);

/** The line of a clip's gain where it bends, as an SVG path in a box `height` high: straight from point to point, as it is heard. */
export function levelPath({ gain = 1, envelope = [], lengthTick }: Pick<ArrangementClip, 'gain' | 'envelope' | 'lengthTick'>, height: number, pxPerTick: number): string {
    const at = (tick: number, by: number) => `${(tick * pxPerTick).toFixed(2)},${(height * (1 - gainHeight(gain * by))).toFixed(2)}`;
    return `M${[at(0, swellAt(envelope.slice(0, 1), 0)), ...envelope.map((point) => at(point.tick, point.gain)), at(lengthTick, envelope.at(-1)?.gain ?? 1)].join(' L')}`;
}

/** A hand this near to 0 dB is on it. */
const HOLDS_PX = 3;

/** The gain of a line that stands at `place`, in a clip `height` pixels tall. 0 dB holds it, but for a `fine` hand. */
export function gainAt(place: number, height: number, fine = false): number {
    if (!fine && Math.abs(place - gainHeight(1)) * height < HOLDS_PX) return 1;
    return dbToGain(gainToDb(dbToGain(GAIN_CEILING_DB) * Math.max(0, Math.min(1, place)) ** 3));
}

/** The gain of another clip that goes along, `gain` so far, when the hand has pulled one from `from` to `to`: they keep their distance. */
export function movedInDb(gain: number | undefined, from: number, to: number): number {
    const by = gainToDb(to) - gainToDb(from);
    return to === 0 ? 0 : dbToGain(gainToDb(gain) + (Number.isFinite(by) ? by : gainToDb(to)));
}

/** A gain in words: `0.0 dB`, `-6.0 dB`, `+3.5 dB`, or `-inf dB`. */
export function gainLabel(gain: number | undefined): string {
    const db = gainToDb(gain);
    if (!Number.isFinite(db)) return '-inf dB';
    const tenth = Math.round(db * 10) / 10;
    return `${tenth > 0 ? '+' : tenth < 0 ? '-' : ''}${Math.abs(tenth).toFixed(1)} dB`;
}

/** A fade's length in words, in milliseconds at the tempo: `Fade in 125 ms, S-curve`. */
export function fadeLabel(edge: 'in' | 'out', fade: ClipFade | undefined, ppq: number, bpm: number): string {
    const ticks = fade?.lengthTick ?? 0;
    const name = edge === 'in' ? 'Fade in' : 'Fade out';
    if (ticks <= 0) return `${name}: none`;
    const ms = (ticks / Math.max(1, ppq)) * (60_000 / Math.max(1, bpm));
    const time = ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${Math.round(ms)} ms`;
    return `${name} ${time}, ${FADE_SHAPE_LABEL[fade?.shape ?? 'linear']}`;
}

/**
 * The outline of the part of a fade that is taken away, in a box `width` by
 * `height` whose fade lasts `length` pixels from its left (a fade in) or up
 * to its right (a fade out): an SVG path, closed along the top.
 */
export function fadePath(edge: 'in' | 'out', shape: FadeShape | undefined, length: number, width: number, height: number, top = 0): string {
    if (!(length > 0)) return '';
    const steps = Math.max(2, Math.min(48, Math.ceil(length / 3)));
    const points: string[] = [];
    for (let i = 0; i <= steps; i += 1) {
        const x = (i / steps) * length;
        const g = fadeGain(shape, i / steps);
        const px = edge === 'in' ? x : width - x;
        points.push(`${px.toFixed(2)},${(top + height * (1 - g)).toFixed(2)}`);
    }
    const start = edge === 'in' ? 0 : width;
    const end = edge === 'in' ? length : width - length;
    return `M${start},${top} L${points.join(' L')} L${end.toFixed(2)},${top} Z`;
}

/** The line of a fade's curve alone, for its stroke. */
export function fadeLine(edge: 'in' | 'out', shape: FadeShape | undefined, length: number, width: number, height: number, top = 0): string {
    const path = fadePath(edge, shape, length, width, height, top);
    if (!path) return '';
    // Drop the closing run along the top: the first move and the last two points.
    const parts = path.replace(/^M[^L]*L/, '').replace(/ L[^L]* Z$/, '');
    return `M${parts}`;
}
