/** The page is not changed on the way into the next song's picture, and that way is not waited for without end. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadNextPage, nextPageAfter } from '../nextPage';

const asked = () => sessionStorage.getItem('openjammer.next-page');

beforeEach(() => {
    vi.useFakeTimers();
    sessionStorage.clear();
});
afterEach(() => { vi.useRealTimers(); });

it('comes at once, or as the way is over', async () => {
    loadNextPage();
    expect(asked()).toBe('1');
    sessionStorage.clear();
    let over = () => {};
    nextPageAfter(new Promise((done) => { over = done; }));
    loadNextPage();
    await vi.advanceTimersByTimeAsync(300);
    expect(asked()).toBeNull();
    over();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked()).toBe('1');
});

it('comes also when the way does not end', async () => {
    nextPageAfter(new Promise(() => {}));
    loadNextPage();
    await vi.advanceTimersByTimeAsync(1000);
    expect(asked()).toBe('1');
});
