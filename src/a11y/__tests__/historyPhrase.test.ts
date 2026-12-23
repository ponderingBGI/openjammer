/**
 * U12 / HA-09 — "Undo" has to say what it will take back: here for the song and
 * the library, which are named by their label. The patch's own edits are in
 * `historyPhrase.core.test.ts`.
 */

import { describe, expect, it } from 'vitest';
import { describeHistoryEntry } from '../historyPhrase';
import type { HistoryEntry } from '../../store/historyStore';

const entry = (partial: Partial<HistoryEntry>): HistoryEntry => ({ verbs: [], inverse: [], label: 'Edit', scope: 'graph', ...partial });
const lookup = () => undefined;

describe('describeHistoryEntry', () => {
    it('says a label in both grammars', () => {
        const phrase = describeHistoryEntry(entry({ label: 'Rename Kick' }), lookup);
        // The imperative is what reads correctly after "Undo"; the past is what an announcement has to be.
        expect(phrase).toEqual({ name: 'Rename Kick', done: 'Renamed Kick' });
    });

    /*
     * The UX-1B gate saw the topbar render "Undo compound". `arrangementStore`
     * records `verbs.length === 1 ? verbs[0].kind : 'Edit timeline'`, so a single
     * wrapped timeline gesture is labelled with the bare machine word. A compound
     * entry must phrase as its label or its FIRST verb — never as "compound".
     */
    it('never says the word "compound"', () => {
        const phrase = describeHistoryEntry(
            entry({
                label: 'compound',
                scope: 'arrangement',
                verbs: [{
                    domain: 'arrangement',
                    verb: { kind: 'compound', verbs: [{ kind: 'moveClip' }, { kind: 'addClip' }] },
                } as never],
            }),
            lookup,
        );
        expect(phrase.name).toBe('Move clip');
        expect(phrase.done).toBe('Moved clip');
        expect(`${phrase.name} ${phrase.done}`).not.toMatch(/compound/i);
    });

    it('turns a leaked verb kind back into English', () => {
        const phrase = describeHistoryEntry(
            entry({ label: 'addClip', scope: 'arrangement', verbs: [{ domain: 'arrangement', verb: { kind: 'addClip' } } as never] }),
            lookup,
        );
        expect(phrase.name).toBe('Add clip');
        expect(phrase.done).toBe('Added clip');
    });

    it('falls back honestly rather than inventing a sentence', () => {
        const phrase = describeHistoryEntry(entry({}), lookup);
        expect(phrase).toEqual({ name: 'Edit', done: 'Edited' });
    });
});
