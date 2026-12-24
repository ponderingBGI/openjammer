/** What a musician types first finds something that sounds. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fittingCommands } from '../../components/Ask/commands';
import { buildPaletteCtx } from '../../store/actionContext';
import { _resetForTests, getCommand, registerAll } from '../../store/commandRegistry';
import { kindActions } from '../kindActions';
import type { Kind } from '../protocol';
import shipped from './fixtures/kinds';

const add = vi.fn();
beforeEach(() => {
    registerAll(kindActions(shipped as Kind[], add));
});
afterEach(() => _resetForTests());

/** What Enter adds for these words, or nothing when Enter asks instead. */
const enter = (words: string) => {
    const [first] = fittingCommands(words, buildPaletteCtx());
    return first?.named ? first.action.title.replace('Add ', '') : undefined;
};

describe('the words people have for things', () => {
    it.each([
        ['piano', 'Piano'], ['rhodes', 'Electric piano'], ['organ', 'Organ'], ['hammond', 'Organ'], ['church organ', 'Pipe organ'], ['guitar', 'Electric guitar'], ['ukulele', 'Nylon guitar'], ['bass', 'Bass'], ['upright bass', 'Double bass'],
        ['violin', 'Violin'], ['cello', 'Strings'], ['viola', 'Strings'], ['choir', 'Strings'], ['trumpet', 'Trumpet'], ['trombone', 'Brass'], ['tuba', 'Brass'], ['horn', 'French horn'],
        ['sax', 'Saxophone'], ['bassoon', 'Saxophone'], ['flute', 'Flute'], ['xylophone', 'Marimba'], ['celesta', 'Glockenspiel'], ['music box', 'Glockenspiel'], ['vibes', 'Vibraphone'],
        ['drums', 'Drums'], ['kick', 'Drums'], ['808', 'Drum machine'], ['synth bass', 'Synth bass'], ['percussion', 'Drums'], ['lead', 'Lead'], ['pad', 'Pad'], ['strings', 'Strings'],
        ['mic', 'Microphone'], ['microphone', 'Microphone'], ['sound in', 'Microphone'], ['speaker', 'Speaker'], ['echo', 'Delay'], ['eq', 'EQ'], ['octaver', 'Pitch shift'], ['volume', 'Gain'],
        ['clock', 'Transport'], ['sequencer', 'Steps'], ['swing', 'Steps'], ['arpeggiator', 'Arp'], ['hum', 'Sing'], ['keys', 'Keys'], ['synth', 'Synth'], ['reverb', 'Reverb'],
    ])('%s is %s', (words, title) => expect(enter(words)).toBe(title));

    it('offers each instrument once, and nothing of an older song', () => {
        for (const words of ['piano', 'drums', 'violin', 'bass', 'strings', 'instrument', 'voice', 'synth', 'organ']) {
            const offered = fittingCommands(words, buildPaletteCtx()).map(({ action }) => action);
            expect(new Set(offered.map(({ title }) => title)).size, words).toBe(offered.length);
            expect(offered.map(({ id }) => id).filter((id) => /audio\.(voice|drums|poly)$/.test(id)), words).toEqual([]);
        }
        expect(fittingCommands('piano', buildPaletteCtx()).map(({ action }) => action.title).slice(0, 2)).toEqual(['Add Piano', 'Add Electric piano']);
    });

    it('offers a guitar to play first, then to tune one', () => {
        const ways = fittingCommands('guitar', buildPaletteCtx()).map(({ action }) => action.title);
        expect(ways[0]).toMatch(/guitar$/);
        expect(ways).toContain('Add Tuner');
    });

    it('finds what an input is made for, not every instrument that has it', () => {
        expect(enter('room')).toBe('Room');
        expect(enter('space')).toBe('Reverb');
        expect(fittingCommands('attack', buildPaletteCtx()).map(({ action }) => action.group)).not.toContain('Instruments');
    });

    it('adds a synth', () => {
        getCommand(fittingCommands('pad', buildPaletteCtx())[0]!.action.id)!.run();
        expect(add).toHaveBeenCalledWith('instrument.synth-pad', undefined);
    });
});
