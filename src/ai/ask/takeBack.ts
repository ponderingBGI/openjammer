/**
 * The undo of an agent: the last thing it changed itself, and nothing of the
 * person's. The history is one line of steps, so its own can go only while it
 * is the newest; what came after it stays, and the agent is told of it.
 */

import type { CoreGraphBinding } from '../../core/coreGraph';
import { songEditsSent } from '../../core/coreSongQueue';
import { partsOfDeed, useHistoryStore, type HistoryEntry } from '../../store/historyStore';
import type { Found } from './runTool';

/** Whose step it is, and in which of its calls it came about. */
const made = new WeakMap<HistoryEntry, { who: string; call: object }>();
/** What an agent took back itself, for the next `undo` to go on before it. */
const gone = new WeakSet<HistoryEntry>();

export function madeBy(who: string, entries: readonly HistoryEntry[]): void {
    const call = {};
    for (const entry of entries) made.set(entry, { who, call });
}

/** How long the engine has to take it back. */
const MOST_MS = 5_000;

/** Take back what the last call of `who` changed. */
export async function takeBack(binding: CoreGraphBinding, who: string): Promise<Found> {
    await songEditsSent();
    const { entries, cursor, open } = useHistoryStore.getState();
    const own = entries.filter((entry) => made.get(entry)?.who === who && !gone.has(entry));
    const last = own.at(-1);
    if (!last) return { ok: false, summary: 'there is no change of yours to take back' };
    if (entries.indexOf(last) >= cursor) return { ok: false, summary: 'they took your last change back themselves' };
    if (open) return { ok: false, summary: 'they are in the middle of a change of their own: try again once it is done' };
    const those = own.filter((entry) => made.get(entry)!.call === made.get(last)!.call);
    const other = entries.slice(cursor - those.length, cursor).filter((entry) => !those.includes(entry)).at(-1);
    if (other) return { ok: false, summary: `"${other.label}" came after your last change and is not yours, so it stays: change back what you mean with lines of its own` };

    // Of all that one ask changed, this is the part that goes.
    partsOfDeed(those, {});
    let held = '';
    const off = binding.onNotice(({ level, text }) => { if (level === 'conflict') held = text; });
    try {
        useHistoryStore.getState().undo();
        const isBack = () => useHistoryStore.getState().cursor <= cursor - those.length;
        // Without an engine under it a step of the song alone goes at once, and each that has one waits for the one before.
        for (const end = performance.now() + MOST_MS; !held && performance.now() < end; await new Promise((resolve) => setTimeout(resolve, 20))) {
            await binding.idle();
            if (isBack() || held) break;
        }
        // The nodes that went are gone from the patch too, so that their names are free for what comes next.
        await binding.idle();
        const refused = await songEditsSent();
        if (!isBack() || refused.length) return { ok: false, summary: held || refused.join('; ') || 'the engine did not take it back' };
        for (const entry of those) gone.add(entry);
        return { ok: true, summary: 'Taken back: it is as it was before your last change.' };
    } finally {
        off();
    }
}
