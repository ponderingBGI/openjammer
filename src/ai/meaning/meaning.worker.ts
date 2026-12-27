/** The table is read and asked here, so that the page draws on meanwhile. */

import { Meanings, type Meant, type Thing } from './words';

export type Ask = { from: string } | { hold: readonly Thing[] } | { ask: number; words: string };
export type Answer = { ask: number; meant: Meant[] };

const port = globalThis as unknown as { onmessage: (event: MessageEvent<Ask>) => void; postMessage: (answer: Answer) => void };

interface PendingHold {
    things: readonly Thing[];
    /** True once an `ask` was queued after this `hold`, so it cannot be skipped by a later `hold`. */
    needed: boolean;
}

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

export function createWorkerHandler(
    load: (from: string) => Promise<Meanings | null>,
    reply: (answer: Answer) => void,
): (data: Ask) => void {
    let ready: Promise<Meanings | null> = Promise.resolve(null);
    let latestHold: PendingHold | null = null;
    return (data: Ask) => {
        if ('from' in data) {
            ready = load(data.from);
        } else if ('hold' in data) {
            const entry: PendingHold = { things: data.hold, needed: false };
            latestHold = entry;
            ready = ready.then((all) => {
                if (all && (entry.needed || latestHold === entry)) {
                    all.hold(entry.things);
                }
                return all;
            });
        } else {
            if (latestHold) latestHold.needed = true;
            const { ask, words } = data;
            ready = ready.then((all) => {
                reply({ ask, meant: all?.near(words) ?? [] });
                return all;
            });
        }
    };
}

const handle = createWorkerHandler(read, (answer) => port.postMessage(answer));
port.onmessage = ({ data }) => handle(data);
