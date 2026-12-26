/** The conversation at the pebble: what is seen of it, whoever began it. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { _resetAsksForTests, useAskStore, type Ask, type Talk } from '../../../store/askStore';
import { AskTalk } from '../AskTalk';

const end = vi.fn();
const press = vi.fn();
const talk: Talk = { up: false, theirs: '', its: '', hears: () => 0, says: () => 0, since: 3, muted: false, press, end, hangUp: end };
const ask: Ask = { id: 4, words: 'darker', phase: 'working', text: '', touched: [], changed: false };
const now = (part: Partial<Talk>, asks: Ask[] = []) => act(() => useAskStore.setState({ talk: { ...talk, ...part }, asks }));
const shown = vi.fn();
const words = () => document.querySelector('.ask-talk__words')?.textContent;

beforeEach(() => {
    vi.useFakeTimers();
    render(<AskTalk pebble={{ x: 0, y: 0, width: 46, height: 46 }} under={false} pad="Tap" strand={() => {}} onTall={() => {}} onShown={shown} />);
});
afterEach(() => {
    // Before the clock is real again: what still waits would end in the next test.
    cleanup();
    vi.useRealTimers();
    vi.clearAllMocks();
    _resetAsksForTests();
});

it('shows that it listens, what it hears and what it answers', () => {
    expect(words()).toBeUndefined();
    now({});
    expect(words()).toBe('One moment');
    now({ up: true });
    expect(words()).toBe('I’m listening.Tap again to mute yourself');
    now({ up: true, theirs: 'make it darker' });
    expect(words()).toBe('make it darker');
    now({ up: true, theirs: 'make it darker' }, [{ ...ask, doing: 'edit' }]);
    expect(words()).toBe('make it darkerChanging it');
    now({ up: true, theirs: 'make it darker', its: 'Darker now.' }, [{ ...ask, phase: 'done' }]);
    expect(words()).toBe('make it darkerDarker now.');
    expect(screen.getByRole('status').textContent).toBe('Darker now.');
});

it('is a string alone again once there was time to read it, and not while the pointer rests on it', () => {
    now({ up: true, its: 'Darker now.' });
    const box = document.querySelector('.ask-talk')!;
    fireEvent.pointerEnter(box);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(words()).toBe('Darker now.');
    fireEvent.pointerLeave(box);
    act(() => void vi.advanceTimersByTime(20_000));
    expect(words()).toBeUndefined();
    expect(screen.getAllByRole('button', { name: 'Mute yourself' })).toHaveLength(2);
    now({ up: true, theirs: 'and now louder' });
    expect(words()).toBe('and now louder');
});

it('stays open while somebody speaks whose words are not known yet, and while they are found', () => {
    now({ up: true, theirs: '…' });
    act(() => void vi.advanceTimersByTime(30_000));
    expect(words()).toBe('I’m listening.');
    now({ up: true, theirs: '…' }, [{ ...ask, phase: 'hearing' }]);
    act(() => void vi.advanceTimersByTime(30_000));
    expect(words()).toBe('One moment');
    // A cough: nobody said anything.
    now({ up: true, theirs: '' });
    expect(words()).toBeUndefined();
});

it('only mutes them when it is pressed, and shows what it is still at', () => {
    now({ up: true });
    fireEvent.click(screen.getAllByRole('button', { name: 'Mute yourself' })[0]!);
    expect(press).toHaveBeenCalledOnce();
    expect(end).not.toHaveBeenCalled();
    now({ up: true, muted: true }, [{ ...ask, doing: 'edit' }]);
    expect(words()).toBe('On it');
    now({ up: true, muted: true });
    expect(words()).toBe('Muted. Tap to talk');
    expect(screen.getAllByRole('button', { name: 'Talk' })).toHaveLength(2);
});

it('ends by its cross, and gives the pebble its place back', () => {
    now({ up: true });
    expect(shown).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole('button', { name: 'End the talk' }));
    expect(end).toHaveBeenCalledOnce();
    act(() => useAskStore.setState({ talk: null }));
    act(() => void vi.advanceTimersByTime(1_000));
    expect(shown).toHaveBeenLastCalledWith(false);
    expect(document.querySelector('.ask-talk')).toBeNull();
});
