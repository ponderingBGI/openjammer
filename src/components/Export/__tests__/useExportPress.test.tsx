/** The export button: a press writes the song, a held or a right press opens the choices. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { HELD_MS, useExportPress } from '../useExportPress';

const asked: string[] = [];
const hear = (event: Event) => void asked.push(event.type.replace('openjammer:export-', ''));

function Button() {
    return <button type="button" {...useExportPress()}>Export song</button>;
}

beforeEach(() => {
    asked.length = 0;
    vi.useFakeTimers();
    window.addEventListener('openjammer:export-song', hear);
    window.addEventListener('openjammer:export-as', hear);
    render(<Button />);
});
afterEach(() => {
    cleanup();
    vi.useRealTimers();
    window.removeEventListener('openjammer:export-song', hear);
    window.removeEventListener('openjammer:export-as', hear);
});

const press = (held: number) => {
    const button = screen.getByRole('button');
    fireEvent.pointerDown(button, { button: 0 });
    act(() => { vi.advanceTimersByTime(held); });
    fireEvent.pointerUp(button, { button: 0 });
    fireEvent.click(button, { detail: 1 });
};

it('writes the song at a press, and at a key', () => {
    press(50);
    fireEvent.click(screen.getByRole('button'), { detail: 0 });
    act(() => { vi.advanceTimersByTime(HELD_MS * 2); });
    expect(asked).toEqual(['song', 'song']);
});

it('opens the choices when it is held, and writes nothing then', () => {
    press(HELD_MS + 10);
    expect(asked).toEqual(['as']);
    press(50);
    expect(asked).toEqual(['as', 'song']);
});

it('opens them with the right button, once, and a key writes the song after that', () => {
    const button = screen.getByRole('button');
    fireEvent.pointerDown(button, { button: 2 });
    fireEvent.contextMenu(button);
    fireEvent.pointerUp(button, { button: 2 });
    fireEvent.click(button, { detail: 0 });
    expect(asked).toEqual(['as', 'song']);
});

it('forgets a press that is drawn away', () => {
    const button = screen.getByRole('button');
    fireEvent.pointerDown(button, { button: 0 });
    fireEvent.pointerLeave(button);
    act(() => { vi.advanceTimersByTime(HELD_MS * 2); });
    expect(asked).toEqual([]);
});
