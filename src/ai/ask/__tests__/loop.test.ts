/** One ask from beginning to end, with a model that is a script. */

import { describe, expect, it } from 'vitest';
import { askText, runAsk, shortened, type LoopWork } from '../loop';
import type { CallResult, Conversation, Reply } from '../talk';

function script(replies: Reply[]) {
    const said: string[] = [];
    const answered: CallResult[][] = [];
    const conversation: Conversation = {
        say: (text) => void said.push(text),
        answer: (results) => void answered.push([...results]),
        next: async () => replies.shift() ?? { text: 'Done.', calls: [] },
    };
    return { said, answered, conversation };
}
const work = (more: Partial<LoopWork> & Pick<LoopWork, 'start'>): LoopWork => ({
    account: { service: 'own', key: '', model: 'm' },
    tools: [],
    kinds: '',
    patch: 'node osc audio.sine',
    ask: { words: 'louder' },
    before: [],
    run: async () => ({ ok: true, text: 'Done.' }),
    signal: new AbortController().signal,
    ...more,
});

describe('an ask', () => {
    it('tells the model where they pointed, what they chose, and what was asked before', () => {
        const text = askText({ patch: '', ask: { words: 'like this', spoken: true, pointing: 'lp', chosen: ['lp', 'osc'] }, before: [{ words: 'add a filter', answer: 'Soft filter.', touched: ['lp'] }] });
        expect(text).toContain('(empty)');
        expect(text).toContain('They point at: lp');
        expect(text).toContain('They have chosen: osc');
        expect(text).toContain('"add a filter" - Soft filter. (lp)');
        expect(text).toMatch(/They say \(heard .*\): like this$/);
    });

    it('carries the calls out one after another and gives the answers back', async () => {
        const { answered, conversation } = script([{ text: '', calls: [{ id: '1', name: 'edit', args: { lines: 'a' } }, { id: '2', name: 'edit', args: null }] }, { text: ' Louder now. ', calls: [] }]);
        const ran: unknown[] = [];
        const done = await runAsk(work({
            start: async () => conversation,
            run: async (name, args, place) => {
                ran.push([name, args, place.label]);
                return { ok: true, text: 'ok', touched: ['osc'], changed: true };
            },
        }));
        expect(done).toMatchObject({ text: 'Louder now.', touched: ['osc'], changed: true });
        // The one that was not whole never ran, and the model is told.
        expect(ran).toEqual([['edit', { lines: 'a' }, 'louder']]);
        expect(answered[0]).toEqual([{ id: '1', ok: true, text: 'ok' }, { id: '2', ok: false, text: expect.stringContaining('not whole') as string }]);
    });

    it('stops between two calls when the person stops it', async () => {
        const stop = new AbortController();
        const call = (id: string) => ({ id, name: 'edit', args: {} });
        const { conversation } = script([{ text: '', calls: [call('1'), call('2')] }]);
        let ran = 0;
        const asked = runAsk(work({
            signal: stop.signal,
            start: async () => conversation,
            run: async () => {
                ran++;
                stop.abort();
                return { ok: true, text: '' };
            },
        }));
        await expect(asked).rejects.toMatchObject({ name: 'AbortError' });
        expect(ran).toBe(1);
    });

    it('does not go on for ever', async () => {
        const start = async (): Promise<Conversation> => ({ say: () => {}, answer: () => {}, next: async () => ({ text: '', calls: [{ id: 'x', name: 'look', args: {} }] }) });
        await expect(runAsk(work({ start }))).rejects.toThrow('too many steps');
    });
});

describe('a song that is too long to be told whole', () => {
    const patch = ['piano: instrument.piano', 'track lead', ...Array.from({ length: 300 }, (_, bar) => `notes lead ${bar} C4:1 E4:1 G4:1`), 'section verse 1..8'].join('\n');

    it('is told whole where there is room', () => expect(shortened(patch, 1e6)).toBe(patch));
    it('leaves out the notes first, and says where they are', () => {
        const told = shortened(patch, 1000);
        expect(new TextEncoder().encode(told).length).toBeLessThanOrEqual(1000);
        expect(told).toContain('section verse 1..8');
        expect(told).not.toContain('notes lead');
        expect(told).toContain('`look` at song');
    });
    it('fits, however long the rest is', () => {
        const told = shortened(Array.from({ length: 400 }, (_, n) => `köntact${n}: audio.gain level=1`).join('\n'), 2000);
        expect(new TextEncoder().encode(told).length).toBeLessThanOrEqual(2000);
        expect(told).toContain('there is more');
    });
});
