/**
 * What words mean, as numbers: two that mean alike point the same way. A table
 * has a row for each piece of a word, and a phrase is the mean of its rows
 * (`scripts/meaning-model.ts` says whose table it is). Nothing leaves the
 * computer, and there is no network in it to run: a phrase takes some
 * microseconds.
 */

const ALONE = String.raw`\p{P}$+<=>^\x60|~\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff`;
const PIECES = new RegExp(`[${ALONE}]|[^\\s${ALONE}]+`, 'gu');
/** Exact ASCII equivalent of PIECES (all 32 ASCII punctuation/symbol chars), avoiding Unicode property scans on ASCII phrases. */
const ASCII_PIECES = /[!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]|[^\s!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~]+/g;
// eslint-disable-next-line no-control-regex
const NON_ASCII = /[^\x00-\x7f]/;
/** Longer than this it is no word. */
const LONGEST = 100;
/** Cap on cached word segmentations per table so memory stays bounded. */
const WORD_CACHE_MAX = 16_384;
/** Cap on cached phrase embeddings per Meanings instance. */
const PHRASE_CACHE_MAX = 250_000;

export interface Table {
    /** The pieces, by the number of their row; one that goes on a word begins with `##`. */
    pieces: ReadonlyMap<string, number>;
    rows: Int8Array;
    /** What each row is times. */
    scales: Float32Array;
    dims: number;
}

interface PieceIndex {
    maxStart: number;
    maxSub: number;
    words: Map<string, readonly number[]>;
}

const pieceIndexes = new WeakMap<ReadonlyMap<string, number>, PieceIndex>();

function indexOfPieces(pieces: ReadonlyMap<string, number>): PieceIndex {
    let index = pieceIndexes.get(pieces);
    if (!index) {
        let maxStart = 0;
        let maxSub = 0;
        for (const piece of pieces.keys()) {
            if (piece.startsWith('##')) {
                const len = piece.length - 2;
                if (len > maxSub) maxSub = len;
            } else if (piece.length > maxStart) {
                maxStart = piece.length;
            }
        }
        index = { maxStart, maxSub, words: new Map() };
        pieceIndexes.set(pieces, index);
    }
    return index;
}

/** The pieces the table has of a phrase: the longest first, as it was made. A word it has no pieces for says nothing. */
export function piecesOf({ pieces }: Pick<Table, 'pieces'>, phrase: string): number[] {
    const lower = phrase.toLowerCase();
    const matched = NON_ASCII.test(lower)
        ? lower.normalize('NFD').replace(/\p{Mn}/gu, '').match(PIECES)
        : lower.match(ASCII_PIECES);
    if (!matched) return [];
    const index = indexOfPieces(pieces);
    const { maxStart, maxSub, words } = index;
    const all: number[] = [];
    for (let i = 0; i < matched.length; i++) {
        const word = matched[i]!;
        if (word.length > LONGEST) continue;
        const cached = words.get(word);
        if (cached !== undefined) {
            for (let j = 0; j < cached.length; j++) all.push(cached[j]!);
            continue;
        }
        const whole = pieces.get(word);
        if (whole !== undefined) {
            if (words.size >= WORD_CACHE_MAX) words.clear();
            words.set(word, [whole]);
            all.push(whole);
            continue;
        }
        const own: number[] = [];
        for (let at = 0; at < word.length;) {
            const limit = Math.min(word.length, at + (at ? maxSub : maxStart));
            let to = limit;
            let piece: number | undefined;
            if (at === 0) {
                for (; to > at && piece === undefined; to--) piece = pieces.get(word.slice(at, to));
            } else {
                for (; to > at && piece === undefined; to--) piece = pieces.get(`##${word.slice(at, to)}`);
            }
            if (piece === undefined) {
                own.length = 0;
                break;
            }
            own.push(piece);
            at = to + 1;
        }
        if (words.size >= WORD_CACHE_MAX) words.clear();
        words.set(word, own);
        for (let j = 0; j < own.length; j++) all.push(own[j]!);
    }
    return all;
}

/** Where a phrase points, one long; null when the table knows none of it. */
export function meaningOf(table: Table, phrase: string): Float32Array | null {
    const pieces = piecesOf(table, phrase);
    if (pieces.length === 0) return null;
    const { rows, scales, dims } = table;
    const sum = new Float32Array(dims);
    for (let i = 0; i < pieces.length; i++) {
        const piece = pieces[i]!;
        const scale = scales[piece]!;
        const base = piece * dims;
        for (let d = 0; d < dims; d++) sum[d] = sum[d]! + rows[base + d]! * scale;
    }
    let normSq = 0;
    for (let d = 0; d < dims; d++) {
        const v = sum[d]!;
        normSq += v * v;
    }
    if (normSq === 0) return null;
    const inv = Number.isFinite(normSq) && normSq > 1e-300 ? 1 / Math.sqrt(normSq) : 1 / Math.hypot(...sum);
    if (!Number.isFinite(inv) || inv === 0) return null;
    for (let d = 0; d < dims; d++) sum[d] = sum[d]! * inv;
    return sum;
}

/** A thing by all the ways it is said: what is meant is as near as the nearest of them. */
export interface Thing {
    id: string;
    says: readonly string[];
}
export interface Meant {
    id: string;
    near: number;
}

/** Less than this is chance. */
const NEAR = 0.5;
/** And further than this behind the best is not what was meant. */
const BEHIND = 0.25;
/** Safety margin on the Cauchy-Schwarz upper bound to absorb float32 rounding. */
const BOUND_EPS = 1e-5;

export class Meanings {
    private readonly known = new Map<string, Float32Array | null>();
    private readonly table: Table;

    /** Held thing ids (only things with at least one known embedding). */
    private ids: string[] = [];
    /** Number of unique normalized phrase vectors currently indexed. */
    private vecCount = 0;
    /** Split point for Cauchy-Schwarz early exit (`0` when `dims < 8`). */
    private half = 0;
    /** First `half` dims of each unique vector (or full `dims` when `half === 0`). */
    private vecsLo = new Float32Array(0);
    /** Remaining `dims - half` dims of each unique vector when `half > 0`. */
    private vecsHi = new Float32Array(0);
    /** L2 norm of the tail `vecsHi[u]` for exact Cauchy-Schwarz pruning. */
    private tailNorm = new Float32Array(0);
    /** CSR offsets mapping unique phrase index `u` -> slice of `phraseThings`. */
    private phraseOffsets = new Int32Array(0);
    /** Thing indices referenced by each unique phrase. */
    private phraseThings = new Int32Array(0);
    /** Reusable scratch score per held thing (cleared sparsely after each query). */
    private thingScores = new Float64Array(0);

    constructor(table: Table) {
        this.table = table;
    }

    hold(things: readonly Thing[]): void {
        const { dims } = this.table;
        const ids: string[] = [];
        const uniqueVecs: Float32Array[] = [];
        const phraseToIdx = new Map<string, number>();
        const owners: number[][] = [];

        for (let i = 0; i < things.length; i++) {
            const thing = things[i]!;
            const says = thing.says;
            let thingIdx = -1;
            // Deduplicate identical phrases within the same thing.
            let seenLocal: Set<number> | null = null;
            let firstU = -1;
            for (let j = 0; j < says.length; j++) {
                const phrase = says[j]!;
                let u = phraseToIdx.get(phrase);
                if (u === undefined) {
                    let vec = this.known.get(phrase);
                    if (vec === undefined) {
                        vec = meaningOf(this.table, phrase);
                        if (this.known.size >= PHRASE_CACHE_MAX) this.known.clear();
                        this.known.set(phrase, vec);
                    }
                    if (!vec) continue;
                    u = uniqueVecs.length;
                    phraseToIdx.set(phrase, u);
                    uniqueVecs.push(vec);
                    owners.push([]);
                }
                if (thingIdx === -1) {
                    thingIdx = ids.length;
                    ids.push(thing.id);
                    firstU = u;
                    owners[u]!.push(thingIdx);
                } else if (u !== firstU) {
                    if (seenLocal === null) {
                        seenLocal = new Set<number>([firstU]);
                    }
                    if (!seenLocal.has(u)) {
                        seenLocal.add(u);
                        owners[u]!.push(thingIdx);
                    }
                }
            }
        }

        const vecCount = uniqueVecs.length;
        this.ids = ids;
        this.vecCount = vecCount;
        this.thingScores = new Float64Array(ids.length);

        // Pack CSR phrase -> things adjacency.
        const phraseOffsets = new Int32Array(vecCount + 1);
        let totalLinks = 0;
        for (let u = 0; u < vecCount; u++) {
            phraseOffsets[u] = totalLinks;
            totalLinks += owners[u]!.length;
        }
        phraseOffsets[vecCount] = totalLinks;
        const phraseThings = new Int32Array(totalLinks);
        for (let u = 0; u < vecCount; u++) {
            const list = owners[u]!;
            const start = phraseOffsets[u]!;
            for (let k = 0; k < list.length; k++) phraseThings[start + k] = list[k]!;
        }
        this.phraseOffsets = phraseOffsets;
        this.phraseThings = phraseThings;

        // Pack unique vectors into contiguous typed arrays, splitting into lo/hi halves for exact Cauchy-Schwarz pruning.
        const half = dims >= 8 ? (dims >>> 1) & ~3 : 0;
        this.half = half;
        if (half > 0) {
            const hiDims = dims - half;
            const vecsLo = new Float32Array(vecCount * half);
            const vecsHi = new Float32Array(vecCount * hiDims);
            const tailNorm = new Float32Array(vecCount);
            for (let u = 0; u < vecCount; u++) {
                const v = uniqueVecs[u]!;
                const loBase = u * half;
                for (let d = 0; d < half; d++) vecsLo[loBase + d] = v[d]!;
                const hiBase = u * hiDims;
                let hiSq = 0;
                for (let d = 0; d < hiDims; d++) {
                    const x = v[half + d]!;
                    vecsHi[hiBase + d] = x;
                    hiSq += x * x;
                }
                tailNorm[u] = Math.sqrt(hiSq);
            }
            this.vecsLo = vecsLo;
            this.vecsHi = vecsHi;
            this.tailNorm = tailNorm;
        } else {
            const vecsLo = new Float32Array(vecCount * dims);
            for (let u = 0; u < vecCount; u++) {
                vecsLo.set(uniqueVecs[u]!, u * dims);
            }
            this.vecsLo = vecsLo;
            this.vecsHi = new Float32Array(0);
            this.tailNorm = new Float32Array(0);
        }
    }

    /** Those that come near to it, the nearest first. */
    near(words: string): Meant[] {
        const vecCount = this.vecCount;
        if (vecCount === 0) return [];
        const wanted = meaningOf(this.table, words);
        if (!wanted) return [];

        const { dims } = this.table;
        const half = this.half;
        const vecsLo = this.vecsLo;
        const vecsHi = this.vecsHi;
        const tailNorm = this.tailNorm;
        const phraseOffsets = this.phraseOffsets;
        const phraseThings = this.phraseThings;
        const scores = this.thingScores;
        const ids = this.ids;

        let best = 0;
        let threshold = NEAR;
        const candidates: number[] = [];

        if (half > 0) {
            const hiDims = dims - half;
            let qHiSq = 0;
            for (let d = half; d < dims; d++) {
                const qv = wanted[d]!;
                qHiSq += qv * qv;
            }
            const qTailNorm = Math.sqrt(qHiSq);
            const hiUnroll = hiDims & ~3;

            for (let u = 0, loBase = 0; u < vecCount; u++, loBase += half) {
                let s0 = 0;
                let s1 = 0;
                let s2 = 0;
                let s3 = 0;
                for (let d = 0; d < half; d += 4) {
                    s0 += vecsLo[loBase + d]! * wanted[d]!;
                    s1 += vecsLo[loBase + d + 1]! * wanted[d + 1]!;
                    s2 += vecsLo[loBase + d + 2]! * wanted[d + 2]!;
                    s3 += vecsLo[loBase + d + 3]! * wanted[d + 3]!;
                }
                const dotLo = s0 + s1 + s2 + s3;
                // Exact Cauchy-Schwarz bound: dotLo + ||v_hi|| * ||q_hi|| >= dot(v, q).
                if (dotLo + tailNorm[u]! * qTailNorm + BOUND_EPS < threshold) continue;

                const hiBase = u * hiDims;
                let h0 = 0;
                let h1 = 0;
                let h2 = 0;
                let h3 = 0;
                let d = 0;
                for (; d < hiUnroll; d += 4) {
                    h0 += vecsHi[hiBase + d]! * wanted[half + d]!;
                    h1 += vecsHi[hiBase + d + 1]! * wanted[half + d + 1]!;
                    h2 += vecsHi[hiBase + d + 2]! * wanted[half + d + 2]!;
                    h3 += vecsHi[hiBase + d + 3]! * wanted[half + d + 3]!;
                }
                let dot = dotLo + h0 + h1 + h2 + h3;
                for (; d < hiDims; d++) dot += vecsHi[hiBase + d]! * wanted[half + d]!;

                if (dot < threshold) continue;
                if (dot > best) {
                    best = dot;
                    const nextThreshold = best - BEHIND;
                    if (nextThreshold > threshold) threshold = nextThreshold;
                }
                const start = phraseOffsets[u]!;
                const end = phraseOffsets[u + 1]!;
                for (let k = start; k < end; k++) {
                    const t = phraseThings[k]!;
                    const prev = scores[t]!;
                    if (prev === 0) candidates.push(t);
                    if (dot > prev) scores[t] = dot;
                }
            }
        } else {
            for (let u = 0, base = 0; u < vecCount; u++, base += dims) {
                let dot = 0;
                for (let d = 0; d < dims; d++) dot += vecsLo[base + d]! * wanted[d]!;
                if (dot < threshold) continue;
                if (dot > best) {
                    best = dot;
                    const nextThreshold = best - BEHIND;
                    if (nextThreshold > threshold) threshold = nextThreshold;
                }
                const start = phraseOffsets[u]!;
                const end = phraseOffsets[u + 1]!;
                for (let k = start; k < end; k++) {
                    const t = phraseThings[k]!;
                    const prev = scores[t]!;
                    if (prev === 0) candidates.push(t);
                    if (dot > prev) scores[t] = dot;
                }
            }
        }

        if (candidates.length === 0) return [];
        const cutoff = Math.max(NEAR, best - BEHIND);
        const kept: number[] = [];
        for (let i = 0; i < candidates.length; i++) {
            const t = candidates[i]!;
            if (scores[t]! >= cutoff) kept.push(t);
            else scores[t] = 0;
        }
        kept.sort((a, b) => scores[b]! - scores[a]! || a - b);
        const result: Meant[] = new Array(kept.length);
        for (let i = 0; i < kept.length; i++) {
            const t = kept[i]!;
            result[i] = { id: ids[t]!, near: scores[t]! };
            scores[t] = 0;
        }
        return result;
    }
}
