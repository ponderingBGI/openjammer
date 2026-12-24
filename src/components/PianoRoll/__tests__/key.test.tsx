/** The song's key inside a clip: its rows, the hand it holds, chords from it, and what the other tracks play. */

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Arrangement } from '../../../song/types';
import { useArrangementStore } from '../../../store/arrangementStore';
import { useEditingContextStore } from '../../../store/editingContextStore';
import { useHistoryStore } from '../../../store/historyStore';
import { by, chosen, click, drag, field, goInside, noteElement, noteOf, notes, on, place, press, rowHeight, SONG, stubBrowser, undoSteps } from './inside';

/** C minor: the line and, on another track, what is played over it. */
const MINOR: Arrangement = {
    ...SONG,
    sources: {
        ...SONG.sources,
        line: { id: 'line', kind: 'midi', name: 'Line', lengthTick: 7680, notes: [{ id: 'c', tick: 0, durTick: 1920, pitch: 48, vel: 96 }, { id: 'e', tick: 1920, durTick: 480, pitch: 51, vel: 40 }, { id: 'g', tick: 3840, durTick: 960, pitch: 55, vel: 96 }] },
        over: { id: 'over', kind: 'midi', name: 'Over', lengthTick: 3840, notes: [{ id: 'high', tick: 0, durTick: 960, pitch: 56 }, { id: 'low', tick: 960, durTick: 960, pitch: 46 }] },
    },
    tracks: [...SONG.tracks, { id: 'lead', ref: 'lead', name: 'Lead', clips: [{ id: 'over-1', sourceId: 'over', startTick: 3840, lengthTick: 3840 }] }],
};

beforeAll(stubBrowser);
beforeEach(() => { goInside('bass', 'line-1', MINOR); });
afterEach(cleanup);

const choose = (...noteIds: string[]) => act(() => useEditingContextStore.getState().setSelection('arrangement', { noteIds }));
const stay = () => act(() => useEditingContextStore.setState({ stayInKey: true }));
const pitchesAt = (tick: number) => notes().filter((note) => note.tick === tick).map((note) => note.pitch).sort((a, b) => a - b);
const chip = () => document.querySelector<HTMLElement>('.piano-roll__key')!;
const ghosts = () => [...document.querySelectorAll('[data-ghosts-of]')].map((path) => [path.getAttribute('data-ghosts-of'), path.getAttribute('d')!.match(/M/g)?.length ?? 0]);

describe('the key', () => {
    it('is found from the notes, and a hand sets it, as one step of undo', () => {
        expect(chip().textContent).toBe('C minor');
        fireEvent.click(chip());
        fireEvent.click(screen.getByRole('radio', { name: 'E♭' }));
        fireEvent.click(screen.getByRole('radio', { name: 'major' }));
        expect(useArrangementStore.getState().arrangement!.key).toBe('E♭ major');
        expect(chip().textContent).toBe('E♭ major');
        expect(undoSteps()).toBe(2);
        fireEvent.click(screen.getByRole('button', { name: 'Find' }));
        expect(useArrangementStore.getState().arrangement!.key).toBeUndefined();
        act(() => { useHistoryStore.getState().undo(); });
        expect(chip().textContent).toBe('E♭ major');
        fireEvent.keyDown(screen.getByRole('dialog', { name: 'Key' }), { key: 'Escape' });
        expect(screen.queryByRole('dialog', { name: 'Key' })).toBeNull();
        expect(document.querySelector('.piano-roll'), 'Escape was the panel’s').not.toBeNull();
    });

    it('says nothing on a kit, and rows are those of the keys', () => {
        goInside('drums', 'beat-1', MINOR);
        expect(chip()).toBeNull();
    });

    it('holds the hand once it is asked to: up and down by its steps, and a new note lands on it', () => {
        stay();
        click(field(), place(5760, 52));
        expect(noteOf(chosen().noteIds[0]!)!.pitch).toBe(51);
        choose('c', 'e');
        press('ArrowUp');
        expect([noteOf('c')!.pitch, noteOf('e')!.pitch]).toEqual([50, 53]);
        press('ArrowUp', { altKey: true });
        expect([noteOf('c')!.pitch, noteOf('e')!.pitch]).toEqual([62, 65]);
        act(() => { useHistoryStore.getState().undo(); useHistoryStore.getState().undo(); });
        // Four rows up from E flat is G, two steps of the key; C goes along by two.
        drag(noteElement('e'), on('e'), [by(on('e'), 0, -4 * rowHeight())]);
        expect([noteOf('c')!.pitch, noteOf('e')!.pitch]).toEqual([51, 55]);
    });
});

describe('a chord', () => {
    it('goes on every chosen note with C, and round with each press, each one step', () => {
        choose('c', 'g');
        press('c');
        expect([pitchesAt(0), pitchesAt(3840)]).toEqual([[48, 51, 55], [55, 58, 62]]);
        expect(notes().find((note) => note.pitch === 58)).toMatchObject({ durTick: 960, vel: 96 });
        press('c');
        expect(pitchesAt(0)).toEqual([51, 55, 60]);
        press('c');
        expect([pitchesAt(0), chosen().noteIds.length]).toEqual([[55, 60, 63], 6]);
        press('c');
        expect(pitchesAt(0)).toEqual([48, 51, 55, 58]);
        press('c');
        expect(pitchesAt(0)).toEqual([48, 51, 55, 58, 62]);
        expect(undoSteps()).toBe(5);
        press('c');
        expect([pitchesAt(0), pitchesAt(3840), chosen().noteIds.length]).toEqual([[48], [55], 2]);
    });
});

describe('a chord in the hand', () => {
    it('is put down again by a press, from the key under it, as a chord of the song and as long', () => {
        act(() => useEditingContextStore.setState({ drawLength: 960 }));
        choose('g');
        press('c');
        expect(pitchesAt(3840)).toEqual([55, 58, 62]);
        click(field(), place(5760 + 20, 53));
        // F minor in C minor, not the G minor moved down.
        expect(pitchesAt(5760)).toEqual([53, 56, 60]);
        expect(chosen().noteIds).toHaveLength(3);
        expect(undoSteps()).toBe(2);
        // And on it goes, until one lets go of it.
        click(field(), place(6720 + 20, 51));
        expect(pitchesAt(6720)).toEqual([51, 55, 58]);
        press('Escape');
        click(field(), place(960 + 20, 60));
        expect(pitchesAt(960)).toEqual([60]);
    });

    it('is not what several notes are that begin one after the other: a press only lets go of them', () => {
        choose('c', 'g');
        click(field(), place(5760, 53));
        expect([chosen().noteIds, notes().length]).toEqual([[], 3]);
    });

    it('begins on a beat when it is as long as a bar, wherever in the first cells the hand is', () => {
        act(() => useEditingContextStore.setState({ drawLength: 3840 }));
        click(field(), place(3840 + 200, 60));
        expect(pitchesAt(3840)).toEqual([55, 60]);
    });
});

describe('the other tracks', () => {
    it('show through while they play, but for drums, until they are sent away', () => {
        expect(ghosts()).toEqual([['lead', 2]]);
        press('v', { altKey: true });
        expect(ghosts()).toEqual([]);
        press('v', { altKey: true });
        expect(ghosts()).toHaveLength(1);
    });
});
