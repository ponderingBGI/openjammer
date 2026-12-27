/** The search by meaning, for the page and the tools: asked of a worker, which reads its table with the first question. */

import type { Answer, Ask } from './meaning.worker';
import type { Meant, Thing } from './words';

let worker: Worker | null = null;
let asked = 0;
let held: readonly Thing[] | null = null;
const waits = new Map<number, (meant: Meant[]) => void>();

const say = (ask: Ask) => worker?.postMessage(ask);

/** The table is 28 MB in memory: not where there is little of it, nor over a connection that is to be spared. */
function canAsk(): boolean {
    const { deviceMemory = 8, connection } = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
    return typeof Worker !== 'undefined' && deviceMemory >= 4 && !connection?.saveData;
}

/** What `words` mean among `things`, the nearest first; nothing where the computer has no table. */
export async function meant(words: string, things: readonly Thing[]): Promise<Meant[]> {
    if (!canAsk()) return [];
    if (!worker) {
        worker = new Worker(new URL('./meaning.worker.ts', import.meta.url), { type: 'module', name: 'meaning' });
        worker.onmessage = ({ data }: MessageEvent<Answer>) => {
            waits.get(data.ask)?.(data.meant);
            waits.delete(data.ask);
        };
        // One that does not start finds nothing, and nobody waits for it.
        worker.onerror = () => {
            for (const done of waits.values()) done([]);
            waits.clear();
        };
        say({ from: new URL(`${import.meta.env.BASE_URL ?? '/'}meaning/`, location.href).href });
    }
    if (held !== things) say({ hold: (held = things) });
    const ask = ++asked;
    return new Promise((resolve) => {
        waits.set(ask, resolve);
        say({ ask, words });
    });
}
