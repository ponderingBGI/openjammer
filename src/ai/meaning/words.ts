/**
 * What words mean, as numbers: two that mean alike point the same way. A table
 * has a row for each piece of a word, and a phrase is the mean of its rows
 * (`scripts/meaning-model.ts` says whose table it is). Nothing leaves the
 * computer, and there is no network in it to run: a phrase takes some
 * microseconds.
 */

const ALONE = String.raw`\p{P}$+<=>^\x60|~\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff`;
const PIECES = new RegExp(`[${ALONE}]|[^\\s${ALONE}]+`, 'gu');
/** Longer than this it is no word. */
const LONGEST = 100;
/** Cap on cached word segmentations per table so memory stays bounded. */
const WORD_CACHE_MAX = 16_384;
/** Cap on cached phrase embeddings per Meanings instance. */
const PHRASE_CACHE_MAX = 250_000;

/**
 * Exact ASCII classification matching `PIECES` for code points 0..127:
 * 0 = whitespace (`\s`), 1 = standalone punctuation/symbol (`ALONE`), 2 = word character.
 */
const ASCII_CLASS = (() => {
    const table = new Uint8Array(128);
    const alone = '!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~';
    for (let c = 0; c < 128; c++) {
        const ch = String.fromCharCode(c);
        if (/\s/.test(ch)) table[c] = 0;
        else if (alone.includes(ch)) table[c] = 1;
        else table[c] = 2;
    }
    return table;
})();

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

function appendWordPieces(
    pieces: ReadonlyMap<string, number>,
    index: PieceIndex,
    word: string,
    all: number[],
): void {
    if (word.length > LONGEST) return;
    const { maxStart, maxSub, words } = index;
    const cached = words.get(word);
    if (cached !== undefined) {
        for (let j = 0; j < cached.length; j++) all.push(cached[j]!);
        return;
    }
    const whole = pieces.get(word);
    if (whole !== undefined) {
        if (words.size >= WORD_CACHE_MAX) words.clear();
        words.set(word, [whole]);
        all.push(whole);
        return;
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

/** Tokenize `phrase` into `out` (reusing `out` to avoid per-phrase allocations in `Meanings.hold`). */
function piecesInto(pieces: ReadonlyMap<string, number>, index: PieceIndex, phrase: string, out: number[]): void {
    out.length = 0;
    const len = phrase.length;
    if (len === 0) return;

    // Fast zero-regex ASCII path: scan code points directly; bail out to exact Unicode NFD + PIECES on any char >= 128.
    let i = 0;
    while (i < len) {
        const code = phrase.charCodeAt(i);
        if (code >= 128) {
            out.length = 0;
            const matched = phrase.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '').match(PIECES);
            if (!matched) return;
            for (let m = 0; m < matched.length; m++) appendWordPieces(pieces, index, matched[m]!, out);
            return;
        }
        const cls = ASCII_CLASS[code]!;
        if (cls === 0) {
            i++;
            continue;
        }
        if (cls === 1) {
            const p = pieces.get(phrase[i]!);
            if (p !== undefined) out.push(p);
            i++;
            continue;
        }
        const start = i;
        let hasUpper = code >= 65 && code <= 90;
        i++;
        while (i < len) {
            const c = phrase.charCodeAt(i);
            if (c >= 128) {
                out.length = 0;
                const matched = phrase.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '').match(PIECES);
                if (!matched) return;
                for (let m = 0; m < matched.length; m++) appendWordPieces(pieces, index, matched[m]!, out);
                return;
            }
            if (ASCII_CLASS[c]! !== 2) break;
            if (c >= 65 && c <= 90) hasUpper = true;
            i++;
        }
        const slice = phrase.slice(start, i);
        appendWordPieces(pieces, index, hasUpper ? slice.toLowerCase() : slice, out);
    }
}

/** The pieces the table has of a phrase: the longest first, as it was made. A word it has no pieces for says nothing. */
export function piecesOf({ pieces }: Pick<Table, 'pieces'>, phrase: string): number[] {
    const out: number[] = [];
    piecesInto(pieces, indexOfPieces(pieces), phrase, out);
    return out;
}

/** Accumulate and L2-normalize `pieces` into `sum`; returns false if zero/invalid. */
function accumulateNormalized(table: Table, pieceIds: readonly number[], sum: Float32Array): boolean {
    const { rows, scales, dims } = table;
    sum.fill(0);
    for (let i = 0; i < pieceIds.length; i++) {
        const piece = pieceIds[i]!;
        const scale = scales[piece]!;
        const base = piece * dims;
        for (let d = 0; d < dims; d++) sum[d] = sum[d]! + rows[base + d]! * scale;
    }
    let normSq = 0;
    for (let d = 0; d < dims; d++) {
        const v = sum[d]!;
        normSq += v * v;
    }
    if (normSq === 0) return false;
    const inv = Number.isFinite(normSq) && normSq > 1e-300 ? 1 / Math.sqrt(normSq) : 1 / Math.hypot(...sum);
    if (!Number.isFinite(inv) || inv === 0) return false;
    for (let d = 0; d < dims; d++) sum[d] = sum[d]! * inv;
    return true;
}

/** Where a phrase points, one long; null when the table knows none of it. */
export function meaningOf(table: Table, phrase: string): Float32Array | null {
    const pieces = piecesOf(table, phrase);
    if (pieces.length === 0) return null;
    const sum = new Float32Array(table.dims);
    return accumulateNormalized(table, pieces, sum) ? sum : null;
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

function growFloat32(arr: Float32Array<ArrayBuffer>, minLen: number): Float32Array<ArrayBuffer> {
    let cap = Math.max(1024, arr.length);
    while (cap < minLen) cap <<= 1;
    const next = new Float32Array(cap);
    next.set(arr);
    return next;
}

function growInt32(arr: Int32Array<ArrayBuffer>, minLen: number): Int32Array<ArrayBuffer> {
    let cap = Math.max(1024, arr.length);
    while (cap < minLen) cap <<= 1;
    const next = new Int32Array(cap);
    next.set(arr);
    return next;
}

export class Meanings {
    private readonly table: Table;
    private readonly pieceIndex: PieceIndex;
    private readonly half: number;
    private readonly loDims: number;
    private readonly hiDims: number;

    /** Flat embedding cache slab: `knownSlot.get(phrase)` is `-1` (unknown) or slot index `>= 0`. */
    private readonly knownSlot = new Map<string, number>();
    private cacheCount = 0;
    private cacheCap = 0;
    private cacheLo: Float32Array<ArrayBuffer> = new Float32Array(0);
    private cacheHi: Float32Array<ArrayBuffer> = new Float32Array(0);
    private cacheTail: Float32Array<ArrayBuffer> = new Float32Array(0);

    /** Reusable scratch buffers for zero-alloc embedding during `hold()` and `near()`. */
    private readonly scratchPieces: number[] = [];
    private readonly scratchSum: Float32Array<ArrayBuffer>;

    /** Held thing ids (only things with at least one known embedding). */
    private ids: string[] = [];
    /** Number of unique normalized phrase vectors currently indexed. */
    private vecCount = 0;
    /** First `half` dims of each unique vector (or full `dims` when `half === 0`). */
    private vecsLo: Float32Array<ArrayBuffer> = new Float32Array(0);
    /** Remaining `dims - half` dims of each unique vector when `half > 0`. */
    private vecsHi: Float32Array<ArrayBuffer> = new Float32Array(0);
    /** L2 norm of the tail `vecsHi[u]` for exact Cauchy-Schwarz pruning. */
    private tailNorm: Float32Array<ArrayBuffer> = new Float32Array(0);
    /** CSR offsets mapping unique phrase index `u` -> slice of `phraseThings`. */
    private phraseOffsets: Int32Array<ArrayBuffer> = new Int32Array(0);
    /** Thing indices referenced by each unique phrase. */
    private phraseThings: Int32Array<ArrayBuffer> = new Int32Array(0);
    /** Reusable scratch score per held thing (cleared sparsely after each query). */
    private thingScores: Float64Array<ArrayBuffer> = new Float64Array(0);

    constructor(table: Table) {
        this.table = table;
        this.pieceIndex = indexOfPieces(table.pieces);
        const half = table.dims >= 8 ? (table.dims >>> 1) & ~3 : 0;
        this.half = half;
        this.loDims = half > 0 ? half : table.dims;
        this.hiDims = half > 0 ? table.dims - half : 0;
        this.scratchSum = new Float32Array(table.dims);
    }

    private ensureCacheSlot(slot: number): void {
        if (slot < this.cacheCap) return;
        let nextCap = Math.max(1024, this.cacheCap);
        while (nextCap <= slot) nextCap <<= 1;
        this.cacheCap = nextCap;
        this.cacheLo = growFloat32(this.cacheLo, nextCap * this.loDims);
        if (this.hiDims > 0) {
            this.cacheHi = growFloat32(this.cacheHi, nextCap * this.hiDims);
            this.cacheTail = growFloat32(this.cacheTail, nextCap);
        }
    }

    private cachePhrase(phrase: string): number {
        const existing = this.knownSlot.get(phrase);
        if (existing !== undefined) return existing;
        const pieceIds = this.scratchPieces;
        piecesInto(this.table.pieces, this.pieceIndex, phrase, pieceIds);
        const pieceCount = pieceIds.length;
        if (pieceCount === 0) {
            this.knownSlot.set(phrase, -1);
            return -1;
        }
        const { rows, scales, dims } = this.table;
        const sum = this.scratchSum;
        const unroll = dims & ~3;

        // First piece initializes `sum` directly (no separate `sum.fill(0)` pass).
        const p0 = pieceIds[0]!;
        const s0 = scales[p0]!;
        const b0 = p0 * dims;
        let d = 0;
        for (; d < unroll; d += 4) {
            sum[d] = rows[b0 + d]! * s0;
            sum[d + 1] = rows[b0 + d + 1]! * s0;
            sum[d + 2] = rows[b0 + d + 2]! * s0;
            sum[d + 3] = rows[b0 + d + 3]! * s0;
        }
        for (; d < dims; d++) sum[d] = rows[b0 + d]! * s0;

        for (let i = 1; i < pieceCount; i++) {
            const p = pieceIds[i]!;
            const s = scales[p]!;
            const b = p * dims;
            d = 0;
            for (; d < unroll; d += 4) {
                sum[d] = sum[d]! + rows[b + d]! * s;
                sum[d + 1] = sum[d + 1]! + rows[b + d + 1]! * s;
                sum[d + 2] = sum[d + 2]! + rows[b + d + 2]! * s;
                sum[d + 3] = sum[d + 3]! + rows[b + d + 3]! * s;
            }
            for (; d < dims; d++) sum[d] = sum[d]! + rows[b + d]! * s;
        }

        const loDims = this.loDims;
        const hiDims = this.hiDims;
        let loSq = 0;
        for (let k = 0; k < loDims; k++) {
            const v = sum[k]!;
            loSq += v * v;
        }
        let hiSq = 0;
        for (let k = loDims; k < dims; k++) {
            const v = sum[k]!;
            hiSq += v * v;
        }
        const normSq = loSq + hiSq;
        if (normSq === 0) {
            this.knownSlot.set(phrase, -1);
            return -1;
        }
        const inv = Number.isFinite(normSq) && normSq > 1e-300 ? 1 / Math.sqrt(normSq) : 1 / Math.hypot(...sum);
        if (!Number.isFinite(inv) || inv === 0) {
            this.knownSlot.set(phrase, -1);
            return -1;
        }

        // Normalize and scatter directly into `cacheLo`/`cacheHi`/`cacheTail` in one pass.
        const slot = this.cacheCount++;
        this.ensureCacheSlot(slot);
        const cacheLo = this.cacheLo;
        const loBase = slot * loDims;
        const loUnroll = loDims & ~3;
        d = 0;
        for (; d < loUnroll; d += 4) {
            cacheLo[loBase + d] = sum[d]! * inv;
            cacheLo[loBase + d + 1] = sum[d + 1]! * inv;
            cacheLo[loBase + d + 2] = sum[d + 2]! * inv;
            cacheLo[loBase + d + 3] = sum[d + 3]! * inv;
        }
        for (; d < loDims; d++) cacheLo[loBase + d] = sum[d]! * inv;

        if (hiDims > 0) {
            const cacheHi = this.cacheHi;
            const hiBase = slot * hiDims;
            const hiUnroll = hiDims & ~3;
            d = 0;
            for (; d < hiUnroll; d += 4) {
                cacheHi[hiBase + d] = sum[loDims + d]! * inv;
                cacheHi[hiBase + d + 1] = sum[loDims + d + 1]! * inv;
                cacheHi[hiBase + d + 2] = sum[loDims + d + 2]! * inv;
                cacheHi[hiBase + d + 3] = sum[loDims + d + 3]! * inv;
            }
            for (; d < hiDims; d++) cacheHi[hiBase + d] = sum[loDims + d]! * inv;
            this.cacheTail[slot] = Math.sqrt(hiSq) * inv;
        }
        this.knownSlot.set(phrase, slot);
        return slot;
    }

    hold(things: readonly Thing[]): void {
        const ids: string[] = [];
        const phraseToIdx = new Map<string, number>();

        // Evict stale cache entries up front (never mid-loop) only when distinct uncached phrases
        // would exceed PHRASE_CACHE_MAX, so repeated 100k holds with unchanged phrases stay warm.
        let phraseBudget = 0;
        for (let i = 0; i < things.length; i++) phraseBudget += things[i]!.says.length;
        if (this.knownSlot.size > 0 && this.knownSlot.size + phraseBudget > PHRASE_CACHE_MAX) {
            const uncachedLimit = PHRASE_CACHE_MAX - this.knownSlot.size;
            const uncached = new Set<string>();
            let exceeds = false;
            outer: for (let i = 0; i < things.length; i++) {
                const says = things[i]!.says;
                for (let j = 0; j < says.length; j++) {
                    const phrase = says[j]!;
                    if (!this.knownSlot.has(phrase)) {
                        uncached.add(phrase);
                        if (uncached.size > uncachedLimit) {
                            exceeds = true;
                            break outer;
                        }
                    }
                }
            }
            if (exceeds) {
                this.knownSlot.clear();
                this.cacheCount = 0;
            }
        }

        const estUnique = Math.min(Math.max(things.length, 64), Math.max(phraseBudget, 64));
        let activeSlots: Int32Array<ArrayBuffer> = new Int32Array(estUnique);
        let phraseCounts: Int32Array<ArrayBuffer> = new Int32Array(estUnique);
        const estEdges = Math.max(phraseBudget, 128);
        let linkPhrase: Int32Array<ArrayBuffer> = new Int32Array(estEdges);
        let linkThing: Int32Array<ArrayBuffer> = new Int32Array(estEdges);
        let vecCount = 0;
        let edgeCount = 0;
        let sequential = true;

        for (let i = 0; i < things.length; i++) {
            const thing = things[i]!;
            const says = thing.says;
            let thingIdx = -1;
            let seenLocal: Set<number> | null = null;
            let firstU = -1;
            for (let j = 0; j < says.length; j++) {
                const phrase = says[j]!;
                let u = phraseToIdx.get(phrase);
                if (u === undefined) {
                    const slot = this.cachePhrase(phrase);
                    if (slot < 0) continue;
                    u = vecCount++;
                    phraseToIdx.set(phrase, u);
                    if (u >= activeSlots.length) {
                        activeSlots = growInt32(activeSlots, u + 1);
                        phraseCounts = growInt32(phraseCounts, u + 1);
                    }
                    activeSlots[u] = slot;
                    if (slot !== u) sequential = false;
                }
                if (thingIdx === -1) {
                    thingIdx = ids.length;
                    ids.push(thing.id);
                    firstU = u;
                } else if (u === firstU) {
                    continue;
                } else {
                    if (seenLocal === null) seenLocal = new Set<number>([firstU]);
                    if (seenLocal.has(u)) continue;
                    seenLocal.add(u);
                }
                if (edgeCount >= linkPhrase.length) {
                    linkPhrase = growInt32(linkPhrase, edgeCount + 1);
                    linkThing = growInt32(linkThing, edgeCount + 1);
                }
                linkPhrase[edgeCount] = u;
                linkThing[edgeCount] = thingIdx;
                edgeCount++;
                phraseCounts[u] = phraseCounts[u]! + 1;
            }
        }

        this.ids = ids;
        this.vecCount = vecCount;
        this.thingScores = this.thingScores.length >= ids.length ? this.thingScores.fill(0, 0, ids.length) : new Float64Array(ids.length);

        // Two-pass flat CSR packing (zero per-phrase JS array allocations).
        const phraseOffsets = new Int32Array(vecCount + 1);
        let totalLinks = 0;
        for (let u = 0; u < vecCount; u++) {
            phraseOffsets[u] = totalLinks;
            totalLinks += phraseCounts[u]!;
        }
        phraseOffsets[vecCount] = totalLinks;
        const phraseThings = new Int32Array(totalLinks);
        const cursor = phraseOffsets.slice(0, vecCount);
        for (let e = 0; e < edgeCount; e++) {
            const u = linkPhrase[e]!;
            const dst = cursor[u]!;
            cursor[u] = dst + 1;
            phraseThings[dst] = linkThing[e]!;
        }
        this.phraseOffsets = phraseOffsets;
        this.phraseThings = phraseThings;

        // Zero-copy alias into cache slab when active phrases occupy slots 0..vecCount-1 sequentially.
        if (sequential && vecCount > 0) {
            this.vecsLo = this.cacheLo;
            this.vecsHi = this.cacheHi;
            this.tailNorm = this.cacheTail;
        } else if (vecCount === 0) {
            this.vecsLo = new Float32Array(0);
            this.vecsHi = new Float32Array(0);
            this.tailNorm = new Float32Array(0);
        } else {
            const loDims = this.loDims;
            const hiDims = this.hiDims;
            const vecsLo = new Float32Array(vecCount * loDims);
            const vecsHi = hiDims > 0 ? new Float32Array(vecCount * hiDims) : new Float32Array(0);
            const tailNorm = hiDims > 0 ? new Float32Array(vecCount) : new Float32Array(0);
            for (let u = 0; u < vecCount; u++) {
                const slot = activeSlots[u]!;
                const srcLo = slot * loDims;
                const dstLo = u * loDims;
                for (let d = 0; d < loDims; d++) vecsLo[dstLo + d] = this.cacheLo[srcLo + d]!;
                if (hiDims > 0) {
                    const srcHi = slot * hiDims;
                    const dstHi = u * hiDims;
                    for (let d = 0; d < hiDims; d++) vecsHi[dstHi + d] = this.cacheHi[srcHi + d]!;
                    tailNorm[u] = this.cacheTail[slot]!;
                }
            }
            this.vecsLo = vecsLo;
            this.vecsHi = vecsHi;
            this.tailNorm = tailNorm;
        }
    }

    /** Those that come near to it, the nearest first. */
    near(words: string): Meant[] {
        const vecCount = this.vecCount;
        if (vecCount === 0) return [];
        piecesInto(this.table.pieces, this.pieceIndex, words, this.scratchPieces);
        if (this.scratchPieces.length === 0 || !accumulateNormalized(this.table, this.scratchPieces, this.scratchSum)) return [];
        const wanted = this.scratchSum;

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
