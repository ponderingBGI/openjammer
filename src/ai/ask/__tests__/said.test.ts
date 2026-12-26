/** What was asked is told to whoever does not know it, also after a new start, and a note is asked for now and then. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { partsOfDeed, useHistoryStore } from '../../../store/historyStore';
import { unheard } from '../loop';
import { noteIsDue, noteKept, nothingSaid, nowSaid, saidBefore } from '../said';

const said = (words: string, where?: string) => ({ words, answer: `${words}: done`, touched: [], in: where });

beforeEach(() => nothingSaid());

describe('what was said', () => {
    it('is the last twelve, and still there when the app is started again', async () => {
        for (let i = 0; i < 14; i++) nowSaid(said(`ask ${i}`, 'codex a'));
        expect(saidBefore().map(({ words }) => words)).toEqual(Array.from({ length: 12 }, (_, i) => `ask ${i + 2}`));
        vi.resetModules();
        const again = await import('../said');
        expect(again.saidBefore()).toEqual(saidBefore());
    });

    it('is not told to the conversation that knows it, but that it was undone is, once', () => {
        nowSaid(said('louder', 'codex a'));
        nowSaid(said('by claude', 'claude b'));
        expect(unheard(saidBefore(), 'codex a').map(({ words }) => words)).toEqual(['by claude']);
        expect(unheard(saidBefore(), undefined)).toHaveLength(2);
        const undone = saidBefore().map((one) => ({ ...one, undone: one.words === 'louder' }));
        expect(unheard(undone, 'codex a').map(({ words }) => words)).toEqual(['louder', 'by claude']);
        // It was told so with the next ask.
        nowSaid(said('softer', 'codex a'), undone);
        const later = saidBefore().map((one) => ({ ...one, undone: one.words === 'louder' }));
        expect(unheard(later, 'codex a').map(({ words }) => words)).toEqual(['by claude']);
        // Put back again that is news, and so is the next time they take it back.
        expect(unheard(saidBefore(), 'codex a').map(({ words }) => words)).toEqual(['louder', 'by claude']);
        nowSaid(said('and now', 'codex a'), saidBefore());
        expect(unheard(saidBefore(), 'codex a').map(({ words }) => words)).toEqual(['by claude']);
        expect(unheard(saidBefore().map((one) => ({ ...one, undone: one.words === 'louder' })), 'codex a').map(({ words }) => words)).toEqual(['louder', 'by claude']);
    });

    it('tells two asks apart that were the same words with the same answer', () => {
        nowSaid(said('louder', 'codex a'));
        nowSaid(said('louder', 'codex a'));
        const second = () => saidBefore().map((one, i) => ({ ...one, undone: i === 1 }));
        nowSaid(said('softer', 'codex a'), second());
        expect(unheard(second(), 'codex a')).toEqual([]);
    });

    it('is taken back after a new start too, when that was the last thing they did', async () => {
        const deed = {};
        useHistoryStore.getState().record([{ domain: 'core', verb: { lines: [] } }], [{ domain: 'core', verb: { lines: [] } }], 'louder');
        partsOfDeed(useHistoryStore.getState().entries, deed);
        nowSaid({ ...said('louder', 'codex a'), deed });
        useHistoryStore.getState().undo();
        vi.resetModules();
        expect((await import('../said')).saidBefore()).toMatchObject([{ words: 'louder', undone: true }]);
    });

    it('is nothing where what is kept cannot be read', async () => {
        localStorage.setItem('openjammer.assistant.said', '{"words":1}');
        vi.resetModules();
        expect((await import('../said')).saidBefore()).toEqual([]);
    });

    it('asks for a note after six without one, and not again at once', () => {
        for (let i = 0; i < 5; i++) nowSaid(said(`${i}`));
        expect(noteIsDue()).toBe(false);
        nowSaid(said('6'));
        expect(noteIsDue()).toBe(true);
        expect(noteIsDue()).toBe(false);
        for (let i = 0; i < 5; i++) nowSaid(said(`${i}`));
        noteKept();
        nowSaid(said('7'));
        expect(noteIsDue()).toBe(false);
    });
});
