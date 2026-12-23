/** The letters on the drawn keys are the ones on the person's own keyboard. */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { labelForKey } from '../coreKeys';
import { capOf, learnCap, readCaps, useKeyCaps } from '../keyCaps';

const press = (code: string, key: string, held: Partial<KeyboardEvent> = {}) => learnCap({ code, key, shiftKey: false, altKey: false, ctrlKey: false, metaKey: false, ...held });

beforeEach(() => {
    useKeyCaps.setState({ caps: {} });
    vi.unstubAllGlobals();
});

describe('the caps of the keys', () => {
    it('are a US keyboard until something says otherwise', () => {
        expect([capOf('KeyZ'), capOf('Digit2'), capOf('Comma')]).toEqual(['Z', '2', ',']);
    });

    it('are the whole layout where the browser tells it', async () => {
        vi.stubGlobal('navigator', { keyboard: { getLayoutMap: async () => new Map([['KeyZ', 'y'], ['KeyY', 'z'], ['KeyA', 'a'], ['Semicolon', 'ö'], ['Slash', '-'], ['Digit2', '2'], ['BracketLeft', 'ü']]) } });
        await readCaps();
        expect(['KeyZ', 'KeyY', 'KeyA', 'Semicolon', 'Slash', 'BracketLeft'].map((code) => capOf(code))).toEqual(['Y', 'Z', 'A', 'Ö', '-', 'Ü']);
        // C3 is under the key that says Y there.
        expect(labelForKey(48, 0)).toBe('Y');
    });

    it('are learnt from the keys elsewhere, and two that changed places are learnt from one', () => {
        press('KeyZ', 'y');
        expect([capOf('KeyZ'), capOf('KeyY')]).toEqual(['Y', 'Z']);
        press('KeyQ', 'a');
        press('KeyW', 'z');
        expect([capOf('KeyQ'), capOf('KeyA'), capOf('KeyW')]).toEqual(['A', 'Q', 'Z']);
    });

    it('are not what a shifted, dead or digit key writes', () => {
        press('Comma', ';', { shiftKey: true });
        press('BracketLeft', 'Dead');
        press('Digit2', 'é');
        press('KeyA', 'å', { altKey: true });
        expect(useKeyCaps.getState().caps).toEqual({});
    });

    it('stay a US keyboard when the browser refuses to tell', async () => {
        vi.stubGlobal('navigator', { keyboard: { getLayoutMap: async () => { throw new Error('no'); } } });
        await readCaps();
        expect(capOf('KeyZ')).toBe('Z');
    });
});
