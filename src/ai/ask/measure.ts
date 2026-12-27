/**
 * What can be measured of a sound, in words: how loud it is, where in the
 * range of hearing it lies, and how it goes on from bar to bar. For one who
 * cannot hear it is all there is, and it keeps one who can from guessing.
 */

import { Loudness } from '../../core/loudness';

const BANDS: ReadonlyArray<readonly [name: string, upTo: number]> = [
    ['sub', 60],
    ['bass', 250],
    ['low mid', 500],
    ['mid', 2_000],
    ['high mid', 6_000],
    ['top', Infinity],
];
const WINDOW = 4_096;
/** So many windows over a sound, evenly: more tell nothing new. */
const MOST_WINDOWS = 200;

export const inDb = (level: number): string => (level > 0 ? (20 * Math.log10(level)).toFixed(1) : '-inf');

/** The spectrum of `WINDOW` samples, in place: `re` in, power out in its first half. */
function powers(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    for (let i = 1, j = 0; i < n; i++) {
        let bit = n >> 1;
        for (; j & bit; bit >>= 1) j ^= bit;
        j ^= bit;
        if (i < j) [re[i], re[j]] = [re[j]!, re[i]!];
    }
    im.fill(0);
    for (let size = 2; size <= n; size *= 2) {
        const half = size / 2;
        for (let k = 0; k < half; k++) {
            const angle = (-2 * Math.PI * k) / size;
            const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
            for (let at = k; at < n; at += size) {
                const other = at + half;
                const [r, i] = [re[other]! * cos - im[other]! * sin, re[other]! * sin + im[other]! * cos];
                [re[other], im[other]] = [re[at]! - r, im[at]! - i];
                re[at]! += r;
                im[at]! += i;
            }
        }
    }
    for (let k = 0; k < n / 2; k++) re[k] = re[k]! ** 2 + im[k]! ** 2;
}

/** How its power is shared among the bands, each in hundredths. */
export function bandsOf(sound: Float32Array, rate: number): number[] {
    const sums = BANDS.map(() => 0);
    const [re, im] = [new Float64Array(WINDOW), new Float64Array(WINDOW)];
    const step = Math.max(WINDOW / 2, Math.floor(sound.length / MOST_WINDOWS));
    for (let from = 0; from < sound.length; from += step) {
        for (let k = 0; k < WINDOW; k++) re[k] = (sound[from + k] ?? 0) * (0.5 - 0.5 * Math.cos((2 * Math.PI * k) / WINDOW));
        powers(re, im);
        for (let k = 1, band = 0; k < WINDOW / 2; k++) {
            while ((k * rate) / WINDOW >= BANDS[band]![1]) band++;
            sums[band]! += re[k]!;
        }
    }
    const all = sums.reduce((sum, one) => sum + one, 0);
    return sums.map((one) => (all ? Math.round((100 * one) / all) : 0));
}

/** The loudest of the bands first, those that carry something. */
const saidBands = (bands: readonly number[]): string =>
    bands
        .map((share, at) => ({ share, name: BANDS[at]![0] }))
        .filter(({ share }) => share >= 3)
        .sort((a, b) => b.share - a.share)
        .map(({ share, name }) => `${name} ${share}%`)
        .join(', ');

export const SILENT = 'silent';

/** `sides` as one line: loudness, peak and where it lies. */
export function measured(sides: readonly Float32Array[], rate: number): string {
    const all = new Loudness(rate, sides.length);
    const { length } = sides[0]!;
    const samples = new Float32Array(length * sides.length);
    let over = 0;
    sides.forEach((side, at) => {
        for (let k = 0; k < length; k++) {
            samples[k * sides.length + at] = side[k]!;
            if (Math.abs(side[k]!) >= 1) over++;
        }
    });
    all.push(samples);
    if (all.peak < 1e-4) return SILENT;
    const loud = all.lufs === null ? '' : `${all.lufs.toFixed(1)} LUFS, `;
    return `${loud}peak ${inDb(all.peak)} dB${over ? `, ${over} samples too loud and cut off` : ''}; ${saidBands(bandsOf(mono(sides), rate))}`;
}

/** Both sides as one. */
export const mono = (sides: readonly Float32Array[]): Float32Array =>
    sides.length === 1 ? sides[0]! : sides[0]!.map((sample, i) => (sample + sides[1]![i]!) / 2);

/** How loud each stretch from one of `starts` (in seconds) to the next is, in dB: where it grows and where it breaks off. */
export function course(sides: readonly Float32Array[], rate: number, starts: readonly number[]): string {
    const one = mono(sides);
    return starts
        .map((start, at) => {
            const [from, to] = [Math.round(start * rate), Math.min(one.length, Math.round((starts[at + 1] ?? one.length / rate) * rate))];
            let sum = 0;
            for (let k = from; k < to; k++) sum += one[k]! ** 2;
            return to > from && sum > 1e-10 ? Math.round(10 * Math.log10(sum / (to - from))) : '-inf';
        })
        .join(' ');
}
