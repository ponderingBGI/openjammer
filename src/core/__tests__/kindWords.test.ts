/** What a musician types first finds something that sounds. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fittingCommands } from '../../components/Ask/commands';
import { buildPaletteCtx } from '../../store/actionContext';
import { _resetForTests, getCommand, registerAll } from '../../store/commandRegistry';
import { kindActions } from '../kindActions';
import { instrumentActions } from '../kindWords';
import type { Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const add = vi.fn();
beforeEach(() => {
    registerAll(kindActions(shipped as Kind[], () => {}));
    registerAll(instrumentActions(add));
});
afterEach(() => _resetForTests());

/** What Enter adds for these words, or nothing when Enter asks instead. */
const enter = (words: string) => {
    const [first] = fittingCommands(words, buildPaletteCtx());
    return first?.named ? first.action.title.replace('Add ', '') : undefined;
};

describe('the words people have for things', () => {
    it.each([
        ['piano', 'Piano'], ['drums', 'Drums'], ['kick', 'Drums'], ['bass', 'Bass'], ['trumpet', 'Brass'], ['violin', 'Strings'],
        ['mic', 'Microphone'], ['microphone', 'Microphone'], ['sound in', 'Microphone'], ['voice', 'Synth keys'], ['speaker', 'Speaker'], ['echo', 'Delay'], ['eq', 'Filter'], ['volume', 'Gain'],
        ['clock', 'Transport'], ['sequencer', 'Steps'], ['swing', 'Steps'], ['arpeggiator', 'Arp'], ['hum', 'Sing'], ['keys', 'Keys'], ['synth', 'Synth'], ['reverb', 'Reverb'],
    ])('%s is %s', (words, title) => expect(enter(words)).toBe(title));

    it('offers a guitar in the ways there are to play one', () => {
        const ways = fittingCommands('guitar', buildPaletteCtx()).map(({ action }) => action.title);
        // To play one first, then to tune one.
        expect(ways.slice(0, 2).sort()).toEqual(['Add Guitar', 'Add Pluck']);
        expect(ways.slice(2)).toEqual(['Add Tuner']);
    });

    it('adds the kind that plays it, set to it', () => {
        getCommand(fittingCommands('piano', buildPaletteCtx())[0]!.action.id)!.run();
        expect(add).toHaveBeenCalledWith('audio.voice', new Map([['family', 1]]), undefined);
    });
});
