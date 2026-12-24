import { describe, expect, it } from 'vitest';
import type { CoreSession } from '../../core/CoreSession';
import { StepLog } from '../log';
import { readNotes, writeNotes, type Note } from '../recipe';

const step = (id: number): Note => ({ k: 'step', id, t: id, says: `step ${id}`, lines: [`set a.x ${id}`] });

/** An engine that keeps the file, and a way to it that can be cut. */
function engine() {
    const file: string[] = [];
    let live = true;
    /** The next line is written, and its answer lost on the way. */
    let lose = false;
    const heard = new Set<(status: string) => void>();
    const session = {
        on: (_what: string, listener: (status: string) => void) => {
            heard.add(listener);
            return () => heard.delete(listener);
        },
        request: async (line: string) => {
            await Promise.resolve();
            if (!live) return { ok: false, gone: true, lines: [], reasons: [] };
            const add = /^steps add (.*)$/.exec(line)?.[1];
            if (add) file.push(add);
            if (add && lose) {
                cut();
                return { ok: false, gone: true, lines: [], reasons: [] };
            }
            const lines = add || line === 'steps pen' ? [] : file.map((rest) => ({ head: 'steps-line', rest }));
            return { ok: true, gone: false, reasons: [], lines: [...lines, { head: 'steps-pen', rest: 'yes' }] };
        },
    } as unknown as CoreSession;
    const cut = () => {
        live = false;
        for (const listener of heard) listener('connecting');
    };
    return { file, session, cut, loseAnswer: () => { lose = true; }, back: () => { live = true; lose = false; } };
}

describe('the pen after the way to the engine was cut', () => {
    const begun = async () => {
        const there = engine();
        const log = new StepLog(there.session);
        await log.read();
        log.add(step(1));
        await log.written();
        return { ...there, log };
    };

    it('goes on with what waited when nobody else wrote', async () => {
        const { file, log, cut, back } = await begun();
        cut();
        log.add(step(2));
        await log.written();
        back();
        // Not before it is known that nobody else had the pen.
        log.add(step(3));
        await log.written();
        expect(file).toHaveLength(1);
        expect(await log.take()).toBe('kept');
        await log.written();
        expect(readNotes(file).notes).toEqual([step(1), step(2), step(3)]);
    });

    it('knows a line of its own whose answer was lost', async () => {
        const { file, log, loseAnswer, back } = await begun();
        loseAnswer();
        log.add(step(2));
        await log.written();
        back();
        expect(await log.take()).toBe('kept');
        await log.written();
        expect(readNotes(file).notes).toEqual([step(1), step(2)]);
    });

    it('is another one when somebody wrote meanwhile, or the file is another one', async () => {
        const one = await begun();
        one.cut();
        one.log.add(step(2));
        one.back();
        one.file.push(...writeNotes([{ ...step(2), says: 'theirs' } as Note], 2));
        expect(await one.log.take()).toBe('new');
        // Nothing of before is written after steps this page has not read.
        one.log.add(step(2));
        await one.log.written();
        expect(one.file).toHaveLength(2);
        await one.log.read();
        one.log.add(step(3));
        await one.log.written();
        expect(readNotes(one.file).notes.map((note) => 'says' in note && note.says)).toEqual(['step 1', 'theirs', 'step 3']);
        const other = await begun();
        other.cut();
        other.file.length = 0;
        other.back();
        expect(await other.log.take()).toBe('new');
    });
});
