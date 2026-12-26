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

export interface Table {
    /** The pieces, by the number of their row; one that goes on a word begins with `##`. */
    pieces: ReadonlyMap<string, number>;
    rows: Int8Array;
    /** What each row is times. */
    scales: Float32Array;
    dims: number;
}

/** The pieces the table has of a phrase: the longest first, as it was made. A word it has no pieces for says nothing. */
export function piecesOf({ pieces }: Pick<Table, 'pieces'>, phrase: string): number[] {
    const all: number[] = [];
    for (const word of phrase.toLowerCase().normalize('NFD').replace(/\p{Mn}/gu, '').match(PIECES) ?? []) {
        if (word.length > LONGEST) continue;
        const own: number[] = [];
        for (let at = 0; at < word.length;) {
            let to = word.length;
            let piece: number | undefined;
            for (; to > at && piece === undefined; to--) piece = pieces.get((at ? '##' : '') + word.slice(at, to));
            if (piece === undefined) {
                own.length = 0;
                break;
            }
            own.push(piece);
            at = to + 1;
        }
        all.push(...own);
    }
    return all;
}

/** Where a phrase points, one long; null when the table knows none of it. */
export function meaningOf(table: Table, phrase: string): Float32Array | null {
    const { rows, scales, dims } = table;
    const sum = new Float32Array(dims);
    for (const piece of piecesOf(table, phrase)) for (let d = 0; d < dims; d++) sum[d]! += rows[piece * dims + d]! * scales[piece]!;
    const long = Math.hypot(...sum);
    return long ? sum.map((n) => n / long) : null;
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

export class Meanings {
    private readonly known = new Map<string, Float32Array | null>();
    private things: readonly { id: string; at: readonly Float32Array[] }[] = [];

    private readonly table: Table;

    constructor(table: Table) {
        this.table = table;
    }

    hold(things: readonly Thing[]): void {
        const at = (phrase: string) => {
            if (!this.known.has(phrase)) this.known.set(phrase, meaningOf(this.table, phrase));
            return this.known.get(phrase) ?? [];
        };
        this.things = things.map(({ id, says }) => ({ id, at: says.flatMap((phrase) => { const one = at(phrase); return one instanceof Float32Array ? [one] : []; }) }));
    }

    /** Those that come near to it, the nearest first. */
    near(words: string): Meant[] {
        const wanted = meaningOf(this.table, words);
        if (!wanted) return [];
        const all = this.things.map(({ id, at }) => ({ id, near: at.reduce((best, one) => Math.max(best, one.reduce((sum, n, d) => sum + n * wanted[d]!, 0)), 0) })).sort((a, b) => b.near - a.near);
        return all.filter(({ near }) => near >= NEAR && near >= all[0]!.near - BEHIND);
    }
}
