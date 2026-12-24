/** The delay of the page's sound (`webDelay.ts`): asked again while it runs, and never of a Firefox that freezes on it. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { soundDelay, watchDelay } from '../webDelay';

const CHROME = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36';
const firefox = (version: number) => `Mozilla/5.0 (X11; Linux x86_64; rv:${version}.0) Gecko/20100101 Firefox/${version}.0`;

/** A page's sound whose delay changes, and that counts how often it is asked for the part that can freeze. */
function sound(outputLatency = 0) {
    const context = { state: 'running' as AudioContextState, baseLatency: 0.01, output: outputLatency, asked: 0, get outputLatency() { this.asked++; return this.output; } };
    return context;
}

describe('soundDelay', () => {
    it('is what the browser makes ahead and what its output takes', () => {
        expect(soundDelay(sound(0.032), CHROME)).toBeCloseTo(42);
        expect(soundDelay(sound(0.032), firefox(164))).toBeCloseTo(42);
    });

    it('never asks a Firefox before 164, and takes a guess instead', () => {
        const context = sound(0.032);
        expect(soundDelay(context, firefox(163))).toBeCloseTo(50);
        expect(context.asked).toBe(0);
    });
});

describe('watchDelay', () => {
    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    function watched(context: ReturnType<typeof sound>, userAgent: string) {
        let told = soundDelay(context, userAgent);
        const changed = vi.fn(() => { told = soundDelay(context, userAgent); });
        return { changed, stop: watchDelay(context, () => told, changed, userAgent) };
    }

    it('passes on a delay the browser only knows once the sound runs, once', () => {
        const context = sound(0);
        const { changed } = watched(context, CHROME);
        context.output = 0.032;
        vi.advanceTimersByTime(5000);
        expect(changed).toHaveBeenCalledTimes(1);
    });

    it('leaves out a change nobody can see, a sound that is held, and all after the end', () => {
        const context = sound(0.03);
        const { changed, stop } = watched(context, CHROME);
        context.output = 0.032;
        vi.advanceTimersByTime(3000);
        context.output = 0.2;
        context.state = 'suspended';
        vi.advanceTimersByTime(3000);
        stop();
        context.state = 'running';
        vi.advanceTimersByTime(3000);
        expect(changed).not.toHaveBeenCalled();
    });

    it('never asks a Firefox before 164', () => {
        const context = sound(0);
        watched(context, firefox(163));
        vi.advanceTimersByTime(5000);
        expect(context.asked).toBe(0);
    });
});
