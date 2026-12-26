import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { saying } from '../loudness';

beforeEach(() => vi.useFakeTimers({ toFake: ['performance'] }));
afterEach(() => vi.useRealTimers());

const tone = (seconds: number, level: number) => new Float32Array(seconds * 1000).fill(level);

it('is as loud as what is heard now, not as what came last', () => {
    const voice = saying();
    voice.add(tone(1, 0.2), 1000);
    voice.add(tone(1, 0), 1000);
    vi.advanceTimersByTime(500);
    expect(voice.level()).toBeGreaterThan(0.5);
    expect(voice.heard()).toBe(true);
    vi.advanceTimersByTime(700);
    expect(voice.level()).toBe(0);
    expect(voice.heard()).toBe(false);
    // The room goes on with it for a moment.
    expect(voice.heard(400)).toBe(true);
    vi.advanceTimersByTime(400);
    expect(voice.heard(400)).toBe(false);
});

it('is silent once it is hushed', () => {
    const voice = saying();
    voice.add(tone(5, 0.2), 1000);
    voice.hush();
    expect([voice.level(), voice.heard(400)]).toEqual([0, false]);
});
