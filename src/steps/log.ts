/**
 * The file the steps are written down in, through the engine that keeps it
 * (`steps` in `core/docs/service.md`): read whole once, added to for as long
 * as this page has the pen.
 *
 * What is written waits here until the engine has it, in order, also while
 * the engine is away or its disk is full: the sound never waits for it, nor
 * does the hand. A line is never passed over, or the ones after it would not
 * mean what they say.
 */

import type { CoreSession } from '../core/CoreSession';
import { numberIn, readNotes, writeNotes, type Note } from './recipe';

/** How long after a line the engine could not write it is asked again, in milliseconds. */
const AGAIN = 5000;

export class StepLog {
    private readonly waiting: string[] = [];
    private writing: Promise<void> | null = null;
    private later: ReturnType<typeof setTimeout> | null = null;
    /** The number of the next line. */
    private next = 1;
    /** Whether this page writes the steps down, or another one does. */
    pen = false;
    /** The way to the engine was cut since: another page may have had the pen meanwhile, and nothing is written before that is known. */
    private unsure = false;
    private readonly session: CoreSession;
    private readonly off: () => void;

    constructor(session: CoreSession) {
        this.session = session;
        this.off = session.on('status', (status) => { if (status !== 'live') this.unsure = true; });
    }

    stop(): void {
        this.off();
        if (this.later) clearTimeout(this.later);
    }

    /** Every note of the project, first to last, and the pen if it is free. Null when the engine keeps none, `gone` when it went meanwhile. */
    async read(): Promise<Note[] | null | 'gone'> {
        const lines = await this.lines();
        if (!Array.isArray(lines)) return lines;
        const { notes, next } = readNotes(lines);
        // What the steps are now is what the file says: a line on its way was about the ones before.
        this.waiting.length = 0;
        this.next = next;
        this.unsure = false;
        return notes;
    }

    private async lines(): Promise<string[] | null | 'gone'> {
        const lines: string[] = [];
        for (let from: string | null = '0'; from !== null;) {
            const answer = await this.session.request(`steps ${from}`);
            if (answer.gone) return 'gone';
            if (!answer.ok) return null;
            from = null;
            for (const { head, rest } of answer.lines) {
                if (head === 'steps-line') lines.push(rest);
                if (head === 'steps-next') from = rest;
                if (head === 'steps-pen') this.pen = rest === 'yes';
            }
        }
        return lines;
    }

    /**
     * Ask for the pen: the engine is another one now, or the page that had it
     * went. What waits is written then if it was this page's all along; else
     * the other page's steps say it already, and all are read again.
     */
    async take(): Promise<'kept' | 'new' | 'no'> {
        const had = this.pen;
        const answer = await this.session.request('steps pen');
        if (answer.gone) return had ? 'kept' : 'no';
        this.pen = answer.lines.some(({ head, rest }) => head === 'steps-pen' && rest === 'yes');
        let kept = had && this.pen;
        if (kept && this.unsure) {
            const lines = await this.lines();
            // It went again: asked once it is back.
            if (lines === 'gone') return 'kept';
            kept = lines === null || this.wentOn(lines);
        }
        // Another one's steps are read before anything is written after them.
        this.unsure = !kept;
        void this.write();
        return !this.pen ? 'no' : kept ? 'kept' : 'new';
    }

    /** Whether the file ends with what this page wrote last: nobody else wrote since, and it is the same file. */
    private wentOn(lines: readonly string[]): boolean {
        const first = this.next - this.waiting.length;
        const numbers = new Map(lines.flatMap((line) => {
            const n = numberIn(line);
            return n === null ? [] : [[n, line] as const];
        }));
        if (first > 1 && !numbers.has(first - 1)) return false;
        // One of its own may be there though its answer was lost.
        return [...numbers].every(([n, line]) => n < first || this.waiting[n - first] === line);
    }

    add(note: Note): void {
        const lines = writeNotes([note], this.next);
        this.next += lines.length;
        this.waiting.push(...lines);
        void this.write();
    }

    /** Resolves once all is written, or it cannot be for now. */
    written(): Promise<void> {
        return this.write();
    }

    private write(): Promise<void> {
        this.writing ??= this.writeAll().finally(() => { this.writing = null; });
        return this.writing;
    }

    private async writeAll(): Promise<void> {
        if (this.later) clearTimeout(this.later);
        this.later = null;
        while (this.pen && !this.unsure && this.waiting.length) {
            const line = this.waiting[0]!;
            const answer = await this.session.request(`steps add ${line}`);
            // Asked again once the engine is back.
            if (answer.gone) return;
            if (!answer.ok) {
                console.warn(`[steps] not written down yet: ${answer.reasons.join('; ')}`);
                this.later = setTimeout(() => void this.write(), AGAIN);
                return;
            }
            if (this.waiting[0] === line) this.waiting.shift();
        }
    }
}
