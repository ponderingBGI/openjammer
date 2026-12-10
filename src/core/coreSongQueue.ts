/**
 * The song binding's queue of edits, as something to wait for: `coreSong.ts`
 * sends the song's ops (and the patch edits a track needs) one after another,
 * each once the one before it is answered, so an edit the arrangement already
 * shows may still be on its way to the engine. A render snapshots the song the
 * engine holds when it is asked, so an export waits here first.
 *
 * A leaf with no imports, so the export dialog can wait without loading the
 * song binding.
 */

/** Waits until the edits queued so far are answered; resolves to the engine's refusals among them. */
type Drain = () => Promise<string[]>;

let drain: Drain | null = null;

/** Set by the song binding while it runs; `null` when it stops (only if `was` is still the one set). */
export function setSongQueue(next: Drain | null, was?: Drain): void {
    if (next === null && was !== undefined && drain !== was) return;
    drain = next;
}

/**
 * Wait until every song edit queued before this call has been answered by the
 * engine. Resolves to why the engine refused any of them (none: `[]`). With no
 * song binding there is nothing to wait for.
 */
export function songEditsSent(): Promise<string[]> {
    return drain ? drain() : Promise.resolve([]);
}
