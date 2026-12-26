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

it('lets nothing fall into it, and the wheel over a card moves the canvas', () => {
    document.body.innerHTML = '<div class="node-canvas"><div data-canvas-node-root="s"><b></b></div></div>';
    const [canvas, card, value] = ['.node-canvas', '[data-canvas-node-root]', 'b'].map((what) => document.querySelector(what)!);
    const [fell, turned, moved] = [vi.fn(), vi.fn(), vi.fn()];
    card!.addEventListener('drop', fell);
    value!.addEventListener('wheel', turned);
    canvas!.addEventListener('wheel', (event) => moved((event as WheelEvent).deltaY));
    off = shield(() => {});
    const drop = new Event('drop', { bubbles: true, cancelable: true });
    value!.dispatchEvent(drop);
    expect(fell).not.toHaveBeenCalled();
    // The page would open what falls on it otherwise.
    expect(drop.defaultPrevented).toBe(true);
    value!.dispatchEvent(new WheelEvent('wheel', { deltaY: 5, bubbles: true, cancelable: true }));
    expect(turned).not.toHaveBeenCalled();
    expect(moved.mock.calls).toEqual([[5]]);
});
