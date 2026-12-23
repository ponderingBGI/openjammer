/** What slides by itself waits for a press to end. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { feelPresses, whenLetGo } from '../pressed';

const nextFrame = () => new Promise<void>((resolve) => { requestAnimationFrame(() => resolve()); });
let off = () => {};
beforeEach(() => { off = feelPresses(); });
afterEach(() => off());

describe('while a button is down', () => {
    it('nothing slides, and it does once after the click', async () => {
        const slide = vi.fn();
        whenLetGo(slide);
        expect(slide).toHaveBeenCalledTimes(1);

        window.dispatchEvent(new Event('pointerdown'));
        whenLetGo(slide);
        whenLetGo(slide);
        expect(slide).toHaveBeenCalledTimes(1);
        window.dispatchEvent(new Event('pointerup'));
        // The click comes now.
        expect(slide).toHaveBeenCalledTimes(1);
        await nextFrame();
        expect(slide).toHaveBeenCalledTimes(2);
    });

    it('what the click made needless is called off', async () => {
        const slide = vi.fn();
        window.dispatchEvent(new Event('pointerdown'));
        const callOff = whenLetGo(slide);
        window.dispatchEvent(new Event('pointerup'));
        callOff();
        await nextFrame();
        expect(slide).not.toHaveBeenCalled();
    });

    it('a window that is left counts as let go', async () => {
        const slide = vi.fn();
        window.dispatchEvent(new Event('pointerdown'));
        whenLetGo(slide);
        window.dispatchEvent(new Event('blur'));
        await nextFrame();
        expect(slide).toHaveBeenCalledTimes(1);
    });
});
