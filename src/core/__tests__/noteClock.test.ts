/** What was played evenly stays even, also where the page reads it late. */

import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CoreSession } from '../CoreSession';
import { noteClock } from '../noteClock';

let now = 0;
const pass = async (ms: number) => { now += ms; await vi.advanceTimersByTimeAsync(ms); };
const heard = (ms: number) => ['on', '60', '0.8', `heard=${Math.round(ms * 48)}`];

/** An engine whose frames began 5 s before this page, which answers after 2 ms. */
function engine() {
    const said = new Map<string, (word?: string) => void>();
    return {
        said,
        at: (page: number) => page + 5000,
        session: {
            status: 'live',
            time: async () => { const at = now + 5000; now += 2; return { heard: Math.round(at * 48), done: 0, rate: 48_000 }; },
            on: (event: string, hear: (word?: string) => void) => { said.set(event, hear); return () => said.delete(event); },
        } as unknown as CoreSession,
    };
}

beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    now = 10_000;
    vi.spyOn(performance, 'now').mockImplementation(() => now);
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it('says when each was played, however late it is read', async () => {
    const { session, at } = engine();
    const clock = noteClock(session);
    await pass(3000);
    const began = now;
    const played = [0, 90, 7, 45, 3, 120].map((late, i) => {
        now = began + i * 250 + late;
        return clock.at(heard(at(began + i * 250)));
    });
    played.forEach((ms, i) => expect(Math.abs(ms - (began + i * 250))).toBeLessThan(4));
    clock.stop();
});

it('takes what says no time as played when it is read', async () => {
    const { session } = engine();
    const clock = noteClock(session);
    await pass(3000);
    expect(clock.at(['on', '60', '0.8'])).toBe(now);
    clock.stop();
});

it('finds itself again where the engine counts from elsewhere', async () => {
    const { session, at, said } = engine();
    const clock = noteClock(session);
    await pass(3000);
    // It began again: its frames are few.
    expect(clock.at(heard(10))).toBe(now);
    said.get('audioChanged')!();
    await pass(3000);
    expect(Math.abs(clock.at(heard(at(now - 80))) - (now - 80))).toBeLessThan(4);
    clock.stop();
});
