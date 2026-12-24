/** A card that has a key of its own begins in the key of the song (`inSongKey`), against the kinds as they ship. */

import { afterEach, describe, expect, it } from 'vitest';
import { emptySong } from '../../song/emptySong';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { inSongKey } from '../inSongKey';
import type { Kind } from '../protocol';
import shipped from './fixtures/kinds';

const kind = (id: string) => (shipped as Kind[]).find((one) => one.id === id);
const song = (key?: string) => useArrangementStore.setState({ arrangement: { ...emptySong(), key } as Arrangement });
const before = useArrangementStore.getState();
afterEach(() => useArrangementStore.setState(before, true));

describe('the key of what is added', () => {
    it('is the one the song is set to', () => {
        song('A minor');
        expect(inSongKey(kind('note.chord'))).toEqual({ key: 9, scale: 1 });
        expect(inSongKey(kind('audio.tune'))).toEqual({ key: 9, scale: 2 });
    });

    it('is the nearest it has for chords, and none for what would move a right note', () => {
        song('D dorian');
        expect(inSongKey(kind('note.chord'))).toEqual({ key: 2, scale: 1 });
        expect(inSongKey(kind('audio.tune'))).toBeUndefined();
        song('G major pentatonic');
        expect(inSongKey(kind('audio.tune'))).toEqual({ key: 7, scale: 3 });
    });

    it('is left alone where the song has none, and for what has no key', () => {
        song();
        expect(inSongKey(kind('note.chord'))).toBeUndefined();
        song('A minor');
        expect(inSongKey(kind('audio.gain'))).toBeUndefined();
        expect(inSongKey(undefined)).toBeUndefined();
    });
});
