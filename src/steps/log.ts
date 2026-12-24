/**
 * The file the steps are written down in, through the engine that keeps it
 * (`steps` in `core/docs/service.md`): read whole once, added to for as long
 * as this page has the pen.
 *
 * What is written waits here until the engine has it, in order, also while
 * the engine is away: the sound never waits for it, nor does the hand.
 */

import type { CoreSession } from '../core/CoreSession';
import { readNote, writeNote, type Note } from './recipe';

export class StepLog {
    private readonly waiting: string[] = [];
    private writing: Promise<void> | null = null;
    /** Whether this page writes the steps down, or another one does. */
    pen = false;
    private readonly session: CoreSession;

    constructor(session: CoreSession) {
        this.session = session;
    }

    /** Every note of the project, first to last, and the pen if it is free. Null when the engine keeps none. */
    async read(): Promise<Note[] | null> {
        const notes: Note[] = [];
        for (let from: string | null = '0'; from !== null;) {
            const answer = await this.session.request(`steps ${from}`);
            if (!answer.ok) return null;
            from = null;
            for (const { head, rest } of answer.lines) {
                const note = head === 'step' ? readNote(rest) : null;
                if (note) notes.push(note);
                if (head === 'steps-next') from = rest;
                if (head === 'steps-pen') this.pen = rest === 'yes';
            }
        }
        return notes;
    }

    /** Ask for the pen again: the engine is another one now, or the page that had it went. */
    async take(): Promise<boolean> {
        const answer = await this.session.request('steps pen');
        this.pen = answer.lines.some(({ head, rest }) => head === 'steps-pen' && rest === 'yes');
        if (this.pen) void this.write();
        return this.pen;
    }

    add(note: Note): void {
        this.waiting.push(...writeNote(note));
        void this.write();
    }

    /** Resolves once all is written, or the engine went away with some of it still to go. */
    written(): Promise<void> {
        return this.write();
    }

    private write(): Promise<void> {
        this.writing ??= this.writeAll().finally(() => { this.writing = null; });
        return this.writing;
    }

    private async writeAll(): Promise<void> {
        while (this.pen && this.waiting.length) {
            const answer = await this.session.request(`steps add ${this.waiting[0]}`);
            // Asked again once the engine is back.
            if (answer.gone) return;
            if (!answer.ok) console.warn(`[steps] a step was not written down: ${answer.reasons.join('; ')}`);
            this.waiting.shift();
        }
    }
}
