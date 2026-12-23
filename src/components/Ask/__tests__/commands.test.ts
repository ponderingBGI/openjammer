/** A name is a command, a sentence is an ask. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildPaletteCtx } from '../../../store/actionContext';
import { _resetForTests, register } from '../../../store/commandRegistry';
import { usePaletteLearningStore } from '../../../store/paletteLearningStore';
import { fittingCommands, pickCommand } from '../commands';

const run = vi.fn();
const add = (id: string, title: string, more: { keywords?: string[]; disabledReason?: string } = {}) => register({ id, title, group: 'Nodes', targets: ['global'], run, ...more });
const fitting = (words: string) => fittingCommands(words, buildPaletteCtx()).map(({ action, named }) => [action.title, named]);

beforeEach(() => {
    _resetForTests();
    usePaletteLearningStore.getState().resetAll();
    run.mockClear();
    add('reverb', 'Add Reverb', { keywords: ['room'] });
    add('recorder', 'Add Recorder');
    add('undo', 'Undo');
    add('soon', 'Add Reverser', { disabledReason: 'later' });
});
afterEach(() => _resetForTests());

describe('the commands that fit', () => {
    it('are those whose name begins so, never one that cannot be used', () => {
        expect(fitting('rev')).toEqual([['Add Reverb', true]]);
        expect(fitting('undo')).toEqual([['Undo', true]]);
    });

    it('are found by another word for them, but that does not name them', () => {
        expect(fitting('room')).toEqual([['Add Reverb', false]]);
    });

    it('are none for a sentence', () => {
        expect(fitting('put a reverb after this')).toEqual([]);
        expect(fitting(' ')).toEqual([]);
    });

    it('come with the one the person picks first', () => {
        const ctx = buildPaletteCtx();
        const recorder = fittingCommands('re', ctx).find(({ action }) => action.id === 'recorder')!.action;
        pickCommand(recorder, ctx, 're');
        expect(run).toHaveBeenCalledOnce();
        expect(fitting('re')[0]).toEqual(['Add Recorder', true]);
    });
});
