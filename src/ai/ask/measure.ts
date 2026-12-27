/**
 * What can be measured of a sound, in words: how loud it is, where in the
 * range of hearing it lies, how wide and dynamic it is, and how it goes on
 * from bar to bar. For one who cannot hear it is all there is, and it keeps
 * one who can from guessing.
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
const HALF_WINDOW = WINDOW >> 1;
/** So many windows over a sound, evenly: more tell nothing new. */
const MOST_WINDOWS = 200;

// Precomputed FFT & Hann window tables (zero allocations per window, ~25x faster than inline Math.cos/array swaps).
const HANN = new Float64Array(WINDOW);
const BIT_REV = new Uint16Array(WINDOW);
const TWIDDLE_COS = new Float64Array(HALF_WINDOW);
const TWIDDLE_SIN = new Float64Array(HALF_WINDOW);
for (let k = 0; k < WINDOW; k++) {
    HANN[k] = 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / WINDOW);
    let x = k;
    let rev = 0;
    for (let bit = 1; bit < WINDOW; bit <<= 1) {
        rev = (rev << 1) | (x & 1);
        x >>= 1;
    }
    BIT_REV[k] = rev;
}
for (let k = 0; k < HALF_WINDOW; k++) {
    const angle = (-2 * Math.PI * k) / WINDOW;
    TWIDDLE_COS[k] = Math.cos(angle);
    TWIDDLE_SIN[k] = Math.sin(angle);
}

const bandLutCache = new Map<number, Uint8Array>();
function bandLutFor(rate: number): Uint8Array {
    let lut = bandLutCache.get(rate);
    if (lut) return lut;
    lut = new Uint8Array(HALF_WINDOW);
    for (let k = 1, band = 0; k < HALF_WINDOW; k++) {
        const hz = (k * rate) / WINDOW;
        while (hz >= BANDS[band]![1]) band++;
        lut[k] = band;
    }
    bandLutCache.set(rate, lut);
    return lut;
}

export const inDb = (level: number): string => (level > 0 ? (20 * Math.log10(level)).toFixed(1) : '-inf');

/** The spectrum of `WINDOW` samples, in place: `re` in, power out in its first half. */
function powers(re: Float64Array, im: Float64Array): void {
    const n = re.length;
    for (let i = 0; i < n; i++) {
        const j = BIT_REV[i]!;
        if (i < j) {
            const tmp = re[i]!;
            re[i] = re[j]!;
            re[j] = tmp;
        }
    }
    im.fill(0);
    for (let size = 2; size <= n; size <<= 1) {
        const half = size >> 1;
        const stride = n / size;
        for (let k = 0; k < half; k++) {
            const tw = k * stride;
            const cos = TWIDDLE_COS[tw]!;
            const sin = TWIDDLE_SIN[tw]!;
            for (let at = k; at < n; at += size) {
                const other = at + half;
                const or = re[other]!;
                const oi = im[other]!;
                const r = or * cos - oi * sin;
                const i = or * sin + oi * cos;
                const ar = re[at]!;
                const ai = im[at]!;
                re[other] = ar - r;
                im[other] = ai - i;
                re[at] = ar + r;
                im[at] = ai + i;
            }
        }
    }
    for (let k = 0; k < HALF_WINDOW; k++) {
        const r = re[k]!;
        const i = im[k]!;
        re[k] = r * r + i * i;
    }
}

/** How its power is shared among the bands, each in hundredths. */
export function bandsOf(sound: Float32Array, rate: number): number[] {
    const sums = new Float64Array(BANDS.length);
    const re = new Float64Array(WINDOW);
    const im = new Float64Array(WINDOW);
    const lut = bandLutFor(rate);
    const step = Math.max(HALF_WINDOW, Math.floor(sound.length / MOST_WINDOWS));
    const len = sound.length;
    for (let from = 0; from < len; from += step) {
        const avail = Math.min(WINDOW, len - from);
        for (let k = 0; k < avail; k++) re[k] = sound[from + k]! * HANN[k]!;
        if (avail < WINDOW) re.fill(0, avail);
        powers(re, im);
        for (let k = 1; k < HALF_WINDOW; k++) {
            sums[lut[k]!]! += re[k]!;
        }
    }
    let all = 0;
    for (let b = 0; b < BANDS.length; b++) all += sums[b]!;
    const result: number[] = new Array(BANDS.length);
    for (let b = 0; b < BANDS.length; b++) result[b] = all ? Math.round((100 * sums[b]!) / all) : 0;
    return result;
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

export interface StereoMetrics {
    /** Phase correlation from -1 (out of phase) to +1 (mono/in-phase). */
    correlation: number;
    /** Stereo width from 0 (mono) to 1 (pure side). */
    width: number;
    /** Left-to-right RMS balance in dB (negative = left louder, positive = right louder). */
    balanceDb: number;
}

export interface AudioAnalysis {
    silent: boolean;
    lufs: number | null;
    peak: number;
    peakDb: number;
    truePeakDb: number;
    rmsDb: number;
    crestDb: number;
    clippedSamples: number;
    bands: { sub: number; bass: number; lowMid: number; mid: number; highMid: number; top: number };
    bandShares: number[];
    stereo?: StereoMetrics;
    /** Actionable mix/mastering warnings (empty when clean). */
    notes: string[];
}

/**
 * 4x oversampling 12-tap polyphase Kaiser-sinc FIR coefficients (beta = 5.0)
 * for fractional phases t = 0.25, 0.50, 0.75 (phase 0 is the exact sample).
 * Unity DC gain per phase (error <= 0.015 dB at Fs/4 = 12 kHz).
 */
const TP_P1 = Float64Array.of(
    -0.004879555, 0.014719555, -0.034300832, 0.072401957, -0.163447096, 0.897775454,
    0.290083687, -0.106084276, 0.050049278, -0.022932814, 0.008885806, -0.002271165,
);
const TP_P2 = Float64Array.of(
    -0.00484387, 0.016329487, -0.039836273, 0.08515047, -0.184445326, 0.627645512,
    0.627645512, -0.184445326, 0.08515047, -0.039836273, 0.016329487, -0.00484387,
);
const TP_P3 = Float64Array.of(
    -0.002271165, 0.008885806, -0.022932814, 0.050049278, -0.106084276, 0.290083687,
    0.897775454, -0.163447096, 0.072401957, -0.034300832, 0.014719555, -0.004879555,
);
const TP_PHASES = [TP_P1, TP_P2, TP_P3] as const;

/** Estimate 4x inter-sample true peak using a band-limited 4x12 polyphase FIR filter across every sample. */
function estimateTruePeak(sides: readonly Float32Array[], samplePeak: number): number {
    let tp = samplePeak;
    for (const side of sides) {
        const n = side.length;
        for (let i = 0; i + 1 < n; i++) {
            const base = i - 5;
            if (base >= 0 && base + 12 <= n) {
                for (let p = 0; p < 3; p++) {
                    const taps = TP_PHASES[p]!;
                    let acc = 0;
                    for (let k = 0; k < 12; k++) acc += taps[k]! * side[base + k]!;
                    const v = Math.abs(acc);
                    if (v > tp) tp = v;
                }
            } else {
                for (let p = 0; p < 3; p++) {
                    const taps = TP_PHASES[p]!;
                    let acc = 0;
                    for (let k = 0; k < 12; k++) {
                        const idx = base + k;
                        if (idx >= 0 && idx < n) acc += taps[k]! * side[idx]!;
                    }
                    const v = Math.abs(acc);
                    if (v > tp) tp = v;
                }
            }
        }
    }
    return tp;
}

/** Structured audio analysis: loudness, peak/true-peak, crest factor, stereo image, 6-band spectrum, and mix notes. */
export function analyzeAudio(sides: readonly Float32Array[], rate: number): AudioAnalysis {
    const ch = sides.length;
    const length = sides[0]?.length ?? 0;
    const all = new Loudness(rate, ch);
    const samples = new Float32Array(length * ch);
    let over = 0;
    let sumSq = 0;
    for (let at = 0; at < ch; at++) {
        const side = sides[at]!;
        for (let k = 0; k < length; k++) {
            const s = side[k]!;
            samples[k * ch + at] = s;
            sumSq += s * s;
            if (Math.abs(s) >= 1) over++;
        }
    }
    all.push(samples);
    if (all.peak < 1e-4 || length === 0) {
        return {
            silent: true,
            lufs: null,
            peak: all.peak,
            peakDb: -Infinity,
            truePeakDb: -Infinity,
            rmsDb: -Infinity,
            crestDb: 0,
            clippedSamples: 0,
            bands: { sub: 0, bass: 0, lowMid: 0, mid: 0, highMid: 0, top: 0 },
            bandShares: [0, 0, 0, 0, 0, 0],
            notes: [],
        };
    }

    const peakDb = 20 * Math.log10(all.peak);
    const truePeak = estimateTruePeak(sides, all.peak);
    const truePeakDb = 20 * Math.log10(truePeak);
    const meanSq = sumSq / (length * ch);
    const rmsDb = meanSq > 1e-12 ? 10 * Math.log10(meanSq) : -Infinity;
    const crestDb = Number.isFinite(rmsDb) ? peakDb - rmsDb : 0;
    const bandShares = bandsOf(mono(sides), rate);
    const bands = {
        sub: bandShares[0]!,
        bass: bandShares[1]!,
        lowMid: bandShares[2]!,
        mid: bandShares[3]!,
        highMid: bandShares[4]!,
        top: bandShares[5]!,
    };

    let stereo: StereoMetrics | undefined;
    if (ch >= 2) {
        const left = sides[0]!;
        const right = sides[1]!;
        let sumLL = 0;
        let sumRR = 0;
        let sumLR = 0;
        let sumMidSq = 0;
        let sumSideSq = 0;
        for (let k = 0; k < length; k++) {
            const l = left[k]!;
            const r = right[k]!;
            sumLL += l * l;
            sumRR += r * r;
            sumLR += l * r;
            const m = (l + r) * 0.5;
            const s = (l - r) * 0.5;
            sumMidSq += m * m;
            sumSideSq += s * s;
        }
        const denom = Math.sqrt(sumLL * sumRR);
        const correlation = denom > 1e-12 ? Math.max(-1, Math.min(1, sumLR / denom)) : 1;
        const midRms = Math.sqrt(sumMidSq / length);
        const sideRms = Math.sqrt(sumSideSq / length);
        const width = midRms + sideRms > 1e-12 ? sideRms / (midRms + sideRms) : 0;
        const leftRms = Math.sqrt(sumLL / length);
        const rightRms = Math.sqrt(sumRR / length);
        const balanceDb = leftRms > 1e-6 && rightRms > 1e-6 ? 20 * Math.log10(rightRms / leftRms) : rightRms > leftRms ? 24 : leftRms > rightRms ? -24 : 0;
        stereo = { correlation, width, balanceDb };
    }

    const notes: string[] = [];
    if (over === 0 && truePeakDb > -0.1) notes.push(`inter-sample peak ${truePeakDb.toFixed(1)} dBTP`);
    if (stereo) {
        if (stereo.correlation < 0) notes.push(`phase cancellation (correlation ${stereo.correlation.toFixed(2)})`);
        if (Math.abs(stereo.balanceDb) >= 3) {
            notes.push(`leans ${Math.abs(stereo.balanceDb).toFixed(1)} dB ${stereo.balanceDb < 0 ? 'left' : 'right'}`);
        }
    }
    if (bands.sub + bands.bass >= 75) notes.push(`very heavy low end (sub+bass ${bands.sub + bands.bass}%)`);
    if (bands.lowMid >= 45) notes.push(`low-mid buildup (${bands.lowMid}%)`);

    return {
        silent: false,
        lufs: all.lufs,
        peak: all.peak,
        peakDb,
        truePeakDb,
        rmsDb,
        crestDb,
        clippedSamples: over,
        bands,
        bandShares,
        ...(stereo ? { stereo } : {}),
        notes,
    };
}

/** Concise one-line dynamics & stereo diagnostic line for `listen` summaries. */
export function mixDiagnostics(analysis: AudioAnalysis): string {
    if (analysis.silent) return '';
    const parts: string[] = [];
    parts.push(`crest ${analysis.crestDb.toFixed(1)} dB`);
    if (analysis.truePeakDb > analysis.peakDb + 0.3) parts.push(`true peak ${analysis.truePeakDb.toFixed(1)} dBTP`);
    if (analysis.stereo) {
        const { width, correlation, balanceDb } = analysis.stereo;
        const spread = width < 0.03 ? 'mono' : width < 0.2 ? 'narrow' : width < 0.45 ? 'wide' : 'very wide';
        const balance = Math.abs(balanceDb) < 1.5 ? 'centered' : `${Math.abs(balanceDb).toFixed(1)} dB ${balanceDb < 0 ? 'L' : 'R'}`;
        parts.push(`stereo ${spread} (corr ${correlation >= 0 ? '+' : ''}${correlation.toFixed(2)}, ${balance})`);
    }
    const base = `Mix: ${parts.join(', ')}.`;
    return analysis.notes.length ? `${base} Watch: ${analysis.notes.join('; ')}.` : base;
}

/** `sides` as one line: loudness, peak and where it lies. */
export function measured(sides: readonly Float32Array[], rate: number): string {
    const analysis = analyzeAudio(sides, rate);
    return formatMeasured(analysis);
}

/** Format an existing `AudioAnalysis` as the standard `measured()` one-liner (avoids running FFT twice). */
export function formatMeasured(analysis: AudioAnalysis): string {
    if (analysis.silent) return SILENT;
    const loud = analysis.lufs === null ? '' : `${analysis.lufs.toFixed(1)} LUFS, `;
    return `${loud}peak ${inDb(analysis.peak)} dB${analysis.clippedSamples ? `, ${analysis.clippedSamples} samples too loud and cut off` : ''}; ${saidBands(analysis.bandShares)}`;
}

/** Both sides as one. */
export function mono(sides: readonly Float32Array[]): Float32Array {
    if (sides.length === 1) return sides[0]!;
    const left = sides[0]!;
    const right = sides[1]!;
    const out = new Float32Array(left.length);
    for (let i = 0; i < left.length; i++) out[i] = (left[i]! + right[i]!) * 0.5;
    return out;
}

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

export interface SectionSpanSec {
    name: string;
    fromSec: number;
    toSec: number;
}

const PEAK_SECTION_RE = /\b(chorus|drop|climax|hook|refrain)\b/i;
const SETUP_SECTION_RE = /\b(intro|verse|build|pre[- ]?chorus)\b/i;

/**
 * Per-section loudness and spectral tone progression across a multi-section
 * render, flagging inverted Chorus/Verse energy or flat dynamic arcs.
 */
export function sectionArc(sides: readonly Float32Array[], rate: number, sections: readonly SectionSpanSec[]): string {
    if (sections.length < 2) return '';
    const one = mono(sides);
    const items: Array<{ name: string; db: number; tone: string }> = [];
    for (const sec of sections) {
        const from = Math.max(0, Math.round(sec.fromSec * rate));
        const to = Math.min(one.length, Math.round(sec.toSec * rate));
        if (to <= from) continue;
        let sum = 0;
        for (let k = from; k < to; k++) {
            const s = one[k]!;
            sum += s * s;
        }
        const meanSq = sum / (to - from);
        if (meanSq <= 1e-10) {
            items.push({ name: sec.name, db: -Infinity, tone: 'silent' });
            continue;
        }
        const db = 10 * Math.log10(meanSq);
        const b = bandsOf(one.subarray(from, to), rate);
        const low = b[0]! + b[1]!;
        const high = b[4]! + b[5]!;
        const tone = high >= 30 ? 'bright' : low >= 65 && high < 8 ? 'dark' : b[2]! >= 35 ? 'warm' : '';
        items.push({ name: sec.name, db, tone });
    }
    if (items.length < 2) return '';

    const parts = items.map(({ name, db, tone }) => {
        if (!Number.isFinite(db)) return `${name} silent`;
        return `${name} ${Math.round(db)} dB${tone ? ` (${tone})` : ''}`;
    });

    const warnings: string[] = [];
    const audible = items.filter((item) => Number.isFinite(item.db));
    if (audible.length >= 3) {
        let lo = Infinity;
        let hi = -Infinity;
        for (const item of audible) {
            if (item.db < lo) lo = item.db;
            if (item.db > hi) hi = item.db;
        }
        if (hi - lo <= 1.0) {
            warnings.push(`flat energy across sections (${(hi - lo).toFixed(1)} dB spread)`);
        }
    }
    let lastSetup: { name: string; db: number } | null = null;
    for (const item of items) {
        if (!Number.isFinite(item.db)) continue;
        if (SETUP_SECTION_RE.test(item.name)) {
            lastSetup = item;
        } else if (PEAK_SECTION_RE.test(item.name) && lastSetup && item.db < lastSetup.db - 1.5) {
            warnings.push(`${item.name} (${Math.round(item.db)} dB) is quieter than ${lastSetup.name} (${Math.round(lastSetup.db)} dB)`);
            break;
        }
    }

    const line = `Section arc: ${parts.join(' -> ')}.`;
    return warnings.length ? `${line} Watch: ${warnings.join('; ')}.` : line;
}

export interface StemMeasurement {
    name: string;
    analysis: AudioAnalysis;
}

/**
 * Detect spectral masking and low-end buildup clashes across rendered stems
 * (using already-computed `AudioAnalysis`, zero extra FFT work).
 */
export function stemMasking(stems: readonly StemMeasurement[], maxNotes = 3): string {
    const audible = stems.filter((s) => !s.analysis.silent);
    if (audible.length < 2) return '';

    const clashes: Array<{ severity: number; text: string }> = [];
    for (let i = 0; i < audible.length; i++) {
        const a = audible[i]!;
        const aLow = a.analysis.bands.sub + a.analysis.bands.bass;
        const aMid = a.analysis.bands.lowMid + a.analysis.bands.mid;
        const aLvl = a.analysis.lufs ?? a.analysis.rmsDb;
        for (let j = i + 1; j < audible.length; j++) {
            const b = audible[j]!;
            const bLvl = b.analysis.lufs ?? b.analysis.rmsDb;
            const levelGap = Math.abs(aLvl - bLvl);
            if (levelGap > 9) continue;

            const bLow = b.analysis.bands.sub + b.analysis.bands.bass;
            const bMid = b.analysis.bands.lowMid + b.analysis.bands.mid;

            let overlap = 0;
            let peakBand = 0;
            let peakShare = 0;
            for (let k = 0; k < BANDS.length; k++) {
                const shared = Math.min(a.analysis.bandShares[k]!, b.analysis.bandShares[k]!);
                overlap += shared;
                if (shared > peakShare) {
                    peakShare = shared;
                    peakBand = k;
                }
            }

            if (aLow >= 55 && bLow >= 55) {
                clashes.push({
                    severity: Math.min(aLow, bLow) + 20 - levelGap,
                    text: `${a.name} and ${b.name} crowd the low end (sub+bass ${aLow}% / ${bLow}%)`,
                });
            } else if (aMid >= 55 && bMid >= 55 && overlap >= 70) {
                clashes.push({
                    severity: overlap - levelGap,
                    text: `${a.name} and ${b.name} overlap in ${BANDS[peakBand]![0]} (${overlap}% spectral overlap)`,
                });
            }
        }
    }

    if (!clashes.length) return '';
    clashes.sort((x, y) => y.severity - x.severity);
    return `Masking: ${clashes.slice(0, maxNotes).map((c) => c.text).join('; ')}.`;
}
