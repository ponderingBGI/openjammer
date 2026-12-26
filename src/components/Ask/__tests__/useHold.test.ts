/** A tap opens, and a hold does something else. */

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HELD_AFTER_MS, useHold } from '../useHold';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const up = (code: string, key: string) => window.dispatchEvent(new KeyboardEvent('keyup', { code, key }));
const wait = () => act(() => void vi.advanceTimersByTime(HELD_AFTER_MS));
function pressed() {
    const held = vi.fn();
    const { result } = renderHook(() => useHold());
    result.current('KeyK', held);
    return held;
}

describe('a held key', () => {
    it.each([['the key', 'KeyK', 'k'], ['Command, which hides the key coming up on a Mac', 'MetaLeft', 'Meta']])('is not held when %s came up before', (_, code, key) => {
        const held = pressed();
        up(code, key);
        wait();
        expect(held).not.toHaveBeenCalled();
    });

    it('is held once, whatever else comes up meanwhile', () => {
        const held = pressed();
        // A note on the computer's keyboard that ends is another key.
        up('KeyA', 'a');
        wait();
        wait();
        expect(held).toHaveBeenCalledOnce();
    });

    it('is a tap where the page stood still and hears late that the key came up', () => {
        const held = pressed();
        // The timer and the key that came up both wait until the page moves again.
        vi.setSystemTime(Date.now() + 900);
        const clock = vi.spyOn(performance, 'now').mockReturnValue(performance.now() + 900);
        wait();
        up('KeyK', 'k');
        clock.mockRestore();
        wait();
        expect(held).not.toHaveBeenCalled();
    });
});
