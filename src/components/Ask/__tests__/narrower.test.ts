/** The words that make the search smaller: what they are taken for, and what is then found. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EFFECTS, INSTRUMENTS, placeOf } from '../../../core/families';
import { RECORDED } from '../../../core/recorded';
import { kindActions } from '../../../core/kindActions';
import type { Kind } from '../../../core/protocol';
import { _resetForTests, registerAll, type ActionCtx } from '../../../store/commandRegistry';
import { keybindingActions } from '../../../store/keybindingsStore';
import { settingActions } from '../../Settings/settings';
import type { ShelfRow } from '../../Library/shelf';
import { fittingCommands, moreOf, nameOf, placesHere, scopeOf, sectionsIn, soundsFor } from '../commands';
import { nextScope, SCOPES, scopeSaid, wordsFor } from '../narrower';

const kind = (id: string, more: Partial<Kind> = {}) => ({ id, in: [], out: [], ...more }) as unknown as Kind;
const plugin = (id: string, name: string, instrument: boolean, features: string[]) => kind(`clap.${id}`, { plugin: { format: 'clap', id, name, vendor: 'V', instrument, installed: true, features } as never });
const ctx: ActionCtx = { targetKinds: ['global', 'canvasPoint', 'selection'], selectedIds: [] };

beforeEach(() => {
    registerAll([
        ...kindActions([
            ...RECORDED.map(({ kind: id }) => kind(id)), kind('audio.reverb'), kind('audio.eq'), kind('audio.in'), kind('note.arp'),
            plugin('odin', 'Odin2', true, ['instrument', 'synthesizer']), plugin('hall', 'Big Hall', false, ['audio-effect', 'reverb']),
        ], () => {}),
        ...settingActions(),
        { id: 'song.undo', title: 'Undo', group: 'Song', targets: ['global'], run: () => {} },
    ]);
});
afterEach(() => _resetForTests());

const path = (text: string) => scopeSaid(text)?.path.map(({ id }) => id);
const found = (text: string) => sectionsIn(scopeOf(text, ctx)!, ctx).map(({ name, things }) => [name, things.map(({ action }) => nameOf(action))]);
const all = (text: string) => found(text).flatMap(([, things]) => things);

describe('the words that make it smaller', () => {
    it('are the name of a group, before or after what is looked for in it', () => {
        expect(path('settings')).toEqual(['settings']);
        expect(path('Instruments Brass')).toEqual(['instruments', 'brass']);
        expect(path('brass instruments')).toEqual(['instruments', 'brass']);
        expect(scopeSaid('settings vol')).toMatchObject({ rest: 'vol' });
        expect(path('reverbs')).toEqual(['effects', 'space']);
        // Any other words are what they always were.
        for (const words of ['', 'set', 'warm brass', 'make the settings nicer please', 'reverb']) expect([words, path(words)]).toEqual([words, undefined]);
    });

    it('show only what is in it, and with more words only what is called so', () => {
        expect(all('settings')).toContain('Snap to the beat');
        expect(all('settings')).not.toContain('Piano');
        expect(all('settings snap')).toEqual(['Snap to the beat']);
        expect(all('actions')).toEqual(['Undo']);
        expect(all('brass')).toEqual(['Brass', 'Trumpet', 'French horn', 'Synth brass']);
        // Many of one instrument.
        expect(all('trumpets')).toEqual(['Trumpet']);
        expect(scopeOf('trumpet', ctx)).toBeUndefined();
    });

    it('are no group where all of them are the name of a command', () => {
        registerAll([{ id: 'note.quantize', title: 'Quantize notes', group: 'Song', aka: ['tighten notes'], targets: ['global'], run: () => {} }]);
        for (const words of ['quantize notes', 'Quantize selected notes', 'tighten notes']) {
            expect(scopeOf(words, ctx), words).toBeUndefined();
            expect(fittingCommands(words, ctx).map(({ action, named }) => [action.title, named]), words).toEqual([['Quantize notes', true]]);
        }
        expect(scopeOf('quantize notes please', ctx)).toBeUndefined();
        expect(scopeOf('notes arp', ctx)).toMatchObject({ rest: 'arp' });
        expect(scopeOf('settings nothing', ctx)).toMatchObject({ rest: 'nothing' });
    });

    it('show instruments and effects by what they are, and plugins after what comes with the app', () => {
        const [first] = found('instruments');
        expect(first).toEqual(['Keyboards', ['Piano', 'Electric piano', 'Electric grand', 'Organ', 'Pipe organ', 'Harpsichord']]);
        expect(found('instruments').at(-1)).toEqual(['Plugins', ['Odin2']]);
        expect(found('effects space')).toEqual([[undefined, ['Reverb', 'Hall', 'Room']], ['Plugins', ['Big Hall']]]);
    });

    it('are gone through by the Tab key, and back out', () => {
        let words = nextScope(undefined, 1)!;
        expect(words).toBe('instruments');
        words = nextScope(scopeSaid(words), 1)!;
        expect(words).toBe('instruments keyboards');
        words = nextScope(scopeSaid(words), -1)!;
        expect([words, nextScope(scopeSaid(words), -1)]).toEqual(['instruments', '']);
    });
});

describe('the rows that show more', () => {
    const more = (text: string) => moreOf(text, fittingCommands(text, ctx), ctx).map(({ action, say, count }) => [action.title, say, count]);

    it('lead to the group whose name was begun', () => {
        expect(more('bra')).toEqual([['All brass', 'instruments brass', 4]]);
        expect(more('reverb')).toEqual([['All reverbs', 'effects space', 4]]);
        expect(more('make the brass louder')).toEqual([]);
    });

    it('stand for the pages of the settings too', () => {
        registerAll([{ id: 'app.settings.look', title: 'Look settings', group: 'App', aka: ['appearance'], targets: ['global'], place: 'pages', run: () => {} }]);
        expect(fittingCommands('appearance', ctx)[0]).toMatchObject({ say: 'settings look' });
    });
});

describe('the words that put a level somewhere', () => {
    it('name it and say how much', () => {
        expect(fittingCommands('velocity 60', ctx)).toMatchObject([{ level: 0.6, named: true }]);
        expect(fittingCommands('key velocity to 45%', ctx)).toMatchObject([{ level: 0.45 }]);
        expect(fittingCommands('velocity 600', ctx).some(({ level }) => level !== undefined)).toBe(false);
    });
});

describe('the sounds of the person', () => {
    const row = (name: string, found = name) => ({ id: name, name, found: found.toLowerCase(), keys: new Set(), tags: [], groups: [] }) as unknown as ShelfRow;
    const rows = [row('Old kick'), row('Boom', 'Boom kicks'), row('Kick 2'), row('Kick'), row('Kicker'), row('Snare')];
    const names = (words: string, alone = false) => soundsFor(words, rows, () => {}, alone)?.things.map(({ action, sound, say }) => (sound ? action.title : say));

    it('are those called so before those that only lie there, and where there are more a row leads to all', () => {
        expect(names('kick')).toEqual(['Kick', 'Kick 2', 'Kicker', 'sounds kick']);
        expect(names('kick', true)).toEqual(['Kick', 'Kick 2', 'Kicker', 'Old kick', 'Boom']);
        // A letter more, and one less again.
        expect(names('kicke')).toEqual(['Kicker']);
        expect(names('kick', true)).toHaveLength(5);
        expect(names('zither')).toBeUndefined();
    });
});

describe('every thing has a place', () => {
    it('that can be looked in, by words that lead to it and nowhere else', () => {
        for (const top of SCOPES) {
            expect(path(wordsFor([top])), top.name).toEqual([top.id]);
            for (const part of top.parts) expect(path(wordsFor([top, part])), part.name).toEqual([top.id, part.id]);
        }
    });

    it('and each instrument is in one family', () => {
        for (const { kind: id } of RECORDED) expect(placeOf({ id }), id).toMatch(/^instruments\/\w/);
        const kinds = [...INSTRUMENTS, ...EFFECTS].flatMap(({ kinds: some = '' }) => some.split(' ')).filter(Boolean);
        expect(new Set(kinds).size).toBe(kinds.length);
    });
});

describe('the shortcuts', () => {
    const rows = (text: string) => sectionsIn(scopeOf(text, ctx)!, ctx);
    const titles = (text: string) => rows(text).flatMap(({ things }) => things.map(({ action }) => action.title));

    it('are all in one place, by where each is at hand', () => {
        for (const words of ['shortcuts', 'settings shortcuts', 'keyboard shortcuts', 'hotkeys']) expect(path(words), words).toEqual(['settings', 'keys']);
        expect(rows('shortcuts').map(({ name }) => name)).toEqual(['Everywhere', 'Canvas', 'Timeline', 'Inside a clip']);
        expect(titles('shortcuts')).toHaveLength(keybindingActions.length);
        // Those of a piano are something else.
        expect(path('keys')).not.toEqual(['settings', 'keys']);
    });

    it('are found by what they do and by their keys', () => {
        expect(titles('shortcuts undo')[0]).toBe('Undo');
        expect(titles('undo shortcut')[0]).toBe('Undo');
        expect(titles('shortcuts ctrl z')).toContain('Undo');
        expect(titles('shortcuts ctrl+z')).toContain('Undo');
        expect(titles('shortcuts ctrl z')).not.toContain('Delete Selected');
    });
});

describe('the words to press', () => {
    const shown = (text: string, places: readonly string[]) => places.filter(placesHere(scopeOf(text, ctx), ctx));

    it('are those that lead to something', () => {
        expect(shown('', ['instruments', 'effects', 'settings', 'actions', 'songs', 'pictures'])).toEqual(['instruments', 'effects', 'settings', 'actions']);
        expect(shown('effects reverb', EFFECTS.map(({ id }) => `effects/${id}`))).toEqual([placeOf(kind('audio.reverb'))]);
        expect(shown('settings', ['settings/keys', 'settings/look'])).toEqual(['settings/keys', 'settings/look']);
    });
});
