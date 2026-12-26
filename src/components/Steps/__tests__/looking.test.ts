/** While an earlier moment is looked at, no hand turns what is not today's. */

import { afterEach, expect, it, vi } from 'vitest';
import { shield } from '../looking';

let off = () => {};
afterEach(() => { off(); document.body.innerHTML = ''; });

const press = (at: Element, key: string) => at.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

it('lets go of a dial that was held, and lets none be held', () => {
    document.body.innerHTML = '<div class="node-canvas"><div tabindex="0" role="slider"></div><input></div><section class="oj-steps"><button></button></section>';
    const [dial, field, step] = ['[role]', 'input', 'button'].map((what) => document.querySelector<HTMLElement>(what)!);
    dial!.focus();
    off = shield(() => {});
    expect(document.activeElement).toBe(document.body);
    for (const one of [dial, field]) {
        one!.focus();
        expect(document.activeElement).toBe(document.body);
    }
    step!.focus();
    expect(document.activeElement).toBe(step!);
    off();
    dial!.focus();
    expect(document.activeElement).toBe(dial!);
});

it('goes by the arrows on the line of steps, and nowhere else', () => {
    document.body.innerHTML = '<section class="oj-steps"><button></button></section>';
    const heard = vi.fn((event: Event) => (event as KeyboardEvent).key);
    document.body.addEventListener('keydown', heard);
    off = shield(() => {});
    for (const key of ['ArrowLeft', 'ArrowUp', 'Delete']) press(document.body, key);
    expect(heard).not.toHaveBeenCalled();
    for (const key of ['ArrowLeft', 'ArrowUp', 'Delete']) press(document.querySelector('button')!, key);
    press(document.body, 'Escape');
    expect(heard.mock.results.map(({ value }) => value)).toEqual(['ArrowLeft', 'ArrowUp', 'Escape']);
    document.body.removeEventListener('keydown', heard);
});
