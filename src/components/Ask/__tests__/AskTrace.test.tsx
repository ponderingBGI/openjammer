/** An ask's slip: what it says while the work goes on and after, and when it goes away. */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useRustWait } from '../../../core/rustWait';
import { _resetAsksForTests, useAskStore, type Ask } from '../../../store/askStore';
import { AskTrace } from '../AskTrace';

const working: Ask = { id: 1, words: 'an echo here', phase: 'working', text: '', touched: [], changed: false };
const slip = (ask: Ask) => <AskTrace ask={ask} spot={{ x: 0, y: 0 }} below={0} from={{ x: 0, y: 0, width: 10, height: 10 }} strand={() => {}} />;

beforeEach(() => {
    vi.useFakeTimers();
    useAskStore.setState({ asks: [working] });
});
afterEach(() => {
    // Before the clock is real again: what still waits would end in the next test.
    cleanup();
    vi.useRealTimers();
    _resetAsksForTests();
    useRustWait.setState({ fraction: null });
});

describe('an ask on the canvas', () => {
    it('shows what was asked while it works, and can be stopped', () => {
        render(slip(working));
        expect(screen.getByRole('status').textContent).toBe('an echo here');
        fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
        expect(useAskStore.getState().asks).toEqual([]);
    });

    it('says what is there now, and is gone once there was time to read it', () => {
        const { container } = render(slip({ ...working, phase: 'done', text: 'Echo after the filter.' }));
        expect(screen.getByRole('status').textContent).toBe('Echo after the filter.');
        // Not while the pointer rests on it.
        fireEvent.pointerEnter(container.querySelector('.ask-slip')!);
        act(() => void vi.advanceTimersByTime(20_000));
        expect(useAskStore.getState().asks).toHaveLength(1);
        fireEvent.pointerLeave(container.querySelector('.ask-slip')!);
        act(() => void vi.advanceTimersByTime(20_000));
        expect(useAskStore.getState().asks).toEqual([]);
    });

    it('shows how far Rust is only on the ask that writes a node', () => {
        useRustWait.setState({ fraction: 0.4 });
        const { rerender } = render(slip({ ...working, doing: 'edit' }));
        expect(screen.queryByLabelText('Installing Rust')).toBeNull();
        rerender(slip({ ...working, doing: 'write_node' }));
        expect(screen.getByLabelText('Installing Rust')).toBeTruthy();
    });
});
