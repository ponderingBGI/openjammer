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
let pending = () => false;

/** Set by the song binding while it runs, with whether any of its edits waits; `null` when it stops (only if `was` is still the one set). */
export function setSongQueue(next: Drain | null, was?: Drain, waits = () => false): void {
    if (next === null && was !== undefined && drain !== was) return;
    drain = next;
    pending = waits;
}

/** Whether a song edit is queued that the engine has not answered. */
export const songEditsWait = (): boolean => pending();

/**
 * Wait until every song edit queued before this call has been answered by the
 * engine. Resolves to why the engine refused any of them (none: `[]`). With no
 * song binding there is nothing to wait for.
 */
export function songEditsSent(): Promise<string[]> {
    return drain ? drain() : Promise.resolve([]);
}

/**
 * The bookkeeping behind a queue's wait: edits numbered as they are queued,
 * the last one answered, and the engine's refusals by number. A wait reads
 * the refusals among the edits queued and not answered when it began. A
 * refusal is let go only once no wait still running, nor any wait to come,
 * can cover it: two exports waiting on the same refused edit both hear it.
 */
export class EditLog {
    private last = 0;
    private done = 0;
    private refusals: Array<{ at: number; why: string }> = [];
    /** The `from` of each wait still running. */
    private readonly waiting: number[] = [];

    /** Whether an edit has no answer yet. */
    get busy(): boolean {
        return this.done < this.last;
    }

    /** Number the next edit queued. */
    queue(): number {
        return ++this.last;
    }

    /** Whether an edit queued waits for its answer. */
    get pending(): boolean {
        return this.done < this.last;
    }

    /** The edit numbered `at` was answered, refused with `why` when given. */
    answer(at: number, why?: string): void {
        this.done = Math.max(this.done, at);
        if (why !== undefined) this.refusals.push({ at, why });
    }

    /**
     * Wait for `settled` (the queue as it stands now) and say the refusals
     * among the edits queued and unanswered when this was called.
     */
    async wait(settled: Promise<unknown>): Promise<string[]> {
        const from = this.done;
        const to = this.last;
        this.waiting.push(from);
        try {
            await settled;
            return this.refusals.filter((r) => r.at > from && r.at <= to).map((r) => r.why);
        } finally {
            this.waiting.splice(this.waiting.indexOf(from), 1);
            // A wait to come starts from what is answered then; one running, from its own start.
            const keepAbove = Math.min(this.done, ...this.waiting);
            this.refusals = this.refusals.filter((r) => r.at > keepAbove);
        }
    }

    /** Refusals kept (for tests). */
    get kept(): number {
        return this.refusals.length;
    }
}

