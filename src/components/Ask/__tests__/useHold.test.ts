/** A tap opens, a hold does more, and letting go of either key ends it. */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HELD_AFTER_MS, useHold } from '../useHold';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const up = (code: string, key: string) => act(() => void window.dispatchEvent(new KeyboardEvent('keyup', { code, key })));
const wait = () => act(() => void vi.advanceTimersByTime(HELD_AFTER_MS));

describe('a held key', () => {
    it('is not held when it was a tap', () => {
        const { result } = renderHook(() => useHold());
        act(() => result.current.press('KeyK'));
        up('KeyK', 'k');
        wait();
        expect(result.current.held).toBe(false);
    });

    it.each([['the key', 'KeyK', 'k'], ['Command, which hides the key coming up on a Mac', 'MetaLeft', 'Meta']])('is held until %s comes up', (_, code, key) => {
        const { result } = renderHook(() => useHold());
        act(() => result.current.press('KeyK'));
        wait();
        expect(result.current.held).toBe(true);
        // A note on the computer's keyboard that ends meanwhile is another key.
        up('KeyA', 'a');
        expect(result.current.held).toBe(true);
        up(code, key);
        expect(result.current.held).toBe(false);
    });
});
