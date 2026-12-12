/**
 * The lines a served engine says of a render, read: a leaf with no imports but
 * the protocol's, so the session can read them (`coreRender.ts` follows one).
 */

import { unquoteText, words } from './protocol';

/** What the engine said of a finished render (`rendered <n> ...`). */
export interface Rendered {
    id: number;
    hash: string;
    /** The name the blob constant carries, with its extension. */
    name: string;
    /** `blob:<hash>:<name>`. */
    constant: string;
    /** Where the file lies on the engine's computer. */
    path: string;
    seconds: number;
    /** Seconds before the tail. */
    main: number;
    frames: number;
    rate: number;
    channels: number;
    bits: string;
    format: string;
    bytes: number;
    peak: number;
    /** dB of full scale; -200 for silence. */
    peakDb: number;
    clipped: number;
}

/** One piece of news of a render, as every client hears it. */
export type RenderNews =
    | { kind: 'progress'; fraction: number; seconds: number }
    | { kind: 'note'; text: string }
    | { kind: 'rendered'; rendered: Rendered }
    | { kind: 'failed'; why: string }
    | { kind: 'cancelled' };

/** Read a `rendered <n> ...` line (after `rendered `). */
export function parseRendered(rest: string): Rendered | null {
    const [id, constant, path, ...fields] = words(rest);
    const blob = /^blob:([0-9a-f]{64}):(.+)$/.exec(constant ?? '');
    if (!id || !/^\d+$/.test(id) || !blob || !path) return null;
    const field = new Map(fields.map((f) => [f.slice(0, f.indexOf('=')), f.slice(f.indexOf('=') + 1)] as const));
    const number = (key: string) => Number(field.get(key) ?? NaN);
    return {
        id: Number(id),
        hash: blob[1]!,
        name: blob[2]!,
        constant: constant!,
        path: unquoteText(path),
        seconds: number('seconds'),
        main: number('main'),
        frames: number('frames'),
        rate: number('rate'),
        channels: number('channels'),
        bits: field.get('bits') ?? '',
        format: field.get('format') ?? '',
        bytes: number('bytes'),
        peak: number('peak'),
        peakDb: number('peak_db'),
        clipped: number('clipped'),
    };
}

/**
 * Read a line of render news: `render <n> progress|note|failed|cancelled ...`
 * (head `render`) or `rendered <n> ...` (head `rendered`). `null` for anything else.
 */
export function parseRenderNews(head: string, rest: string): { id: number; news: RenderNews } | null {
    if (head === 'rendered') {
        const rendered = parseRendered(rest);
        return rendered ? { id: rendered.id, news: { kind: 'rendered', rendered } } : null;
    }
    if (head !== 'render') return null;
    const found = /^(\d+) (progress|note|failed|cancelled)(?: (.*))?$/.exec(rest);
    if (!found) return null;
    const id = Number(found[1]);
    const tail = found[3] ?? '';
    switch (found[2]) {
        case 'progress': {
            const [fraction, made] = tail.split(' ').map(Number);
            return { id, news: { kind: 'progress', fraction: Math.max(0, Math.min(1, fraction || 0)), seconds: made || 0 } };
        }
        case 'note':
            return { id, news: { kind: 'note', text: unquoteText(tail) } };
        case 'failed':
            return { id, news: { kind: 'failed', why: unquoteText(tail) } };
        default:
            return { id, news: { kind: 'cancelled' } };
    }
}
