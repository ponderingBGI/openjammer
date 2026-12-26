/** The words that make the search smaller: what they are taken for, and what is then found. */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { EFFECTS, INSTRUMENTS, placeOf } from '../../../core/families';
import { RECORDED } from '../../../core/recorded';
import { kindActions } from '../../../core/kindActions';
import type { Kind } from '../../../core/protocol';
import { _resetForTests, registerAll, type ActionCtx } from '../../../store/commandRegistry';
import { settingActions } from '../../Settings/settings';
import { nameOf, scopeOf, sectionsIn } from '../commands';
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
