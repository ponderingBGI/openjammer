/** The table is read and asked here, so that the page draws on meanwhile. */

import { Meanings, type Meant, type Thing } from './words';

export type Ask = { from: string } | { hold: readonly Thing[] } | { ask: number; words: string };
export type Answer = { ask: number; meant: Meant[] };

const port = globalThis as unknown as { onmessage: (event: MessageEvent<Ask>) => void; postMessage: (answer: Answer) => void };

let ready: Promise<Meanings | null> = Promise.resolve(null);
/** Latest catalog queued while the table is still loading, so startup indexes only once. */
let pendingHold: readonly Thing[] | null = null;

async function read(from: string): Promise<Meanings | null> {
    try {
        const [words, scales, rows] = await Promise.all(['pieces.txt', 'scales.f32', 'rows.i8'].map(async (file) => {
            const answer = await fetch(from + file);
            // A server that has no such file may answer with the page.
            if (!answer.ok || answer.headers.get('content-type')?.includes('text/html')) throw new Error(`there is no ${file}`);
            return answer.arrayBuffer();
        }));
        const list = new TextDecoder().decode(words!).split('\n');
        const pieces = new Map<string, number>();
        for (let n = 0; n < list.length; n++) pieces.set(list[n]!, n);
        return new Meanings({ pieces, scales: new Float32Array(scales!), rows: new Int8Array(rows!), dims: rows!.byteLength / pieces.size });
    } catch {
        // Without it the search finds by name alone.
        return null;
    }
}

port.onmessage = ({ data }) => {
    if ('from' in data) ready = read(data.from);
    else if ('hold' in data) {
        const next = data.hold;
        pendingHold = next;
        ready = ready.then((all) => {
            if (all && pendingHold === next) {
                pendingHold = null;
                all.hold(next);
            }
            return all;
        });
    } else void ready.then((all) => port.postMessage({ ask: data.ask, meant: all?.near(data.words) ?? [] }));
};
