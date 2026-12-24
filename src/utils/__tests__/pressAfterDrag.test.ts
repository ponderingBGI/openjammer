import { afterEach, beforeEach, expect, it } from 'vitest';
import { pressAfterDrag } from '../pressAfterDrag';

let heard: string[];
let row: HTMLElement;
let stop: () => void;
beforeEach(() => {
    heard = [];
    row = document.body.appendChild(document.createElement('div'));
    row.addEventListener('pointerdown', ({ clientX, button, shiftKey, pointerId }) => heard.push(`pointer ${pointerId} at ${clientX} button ${button}${shiftKey ? ' shift' : ''}`));
    row.addEventListener('mousedown', () => heard.push('mouse'));
    stop = pressAfterDrag();
});
afterEach(() => {
    stop();
    row.remove();
});

const pointerDown = () => row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 7, clientX: 1 }));
const mouseDown = () => row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, clientX: 20, shiftKey: true }));
const drag = () => row.dispatchEvent(new Event('dragstart', { bubbles: true }));

it('says the first press after a drag where only the mouse is heard, before the mouse, and once', () => {
    pointerDown();
    mouseDown();
    drag();
    heard = [];
    mouseDown();
    mouseDown();
    expect(heard).toEqual(['pointer 7 at 20 button 0 shift', 'mouse', 'mouse']);
});

it('says it also when a finger touched in between, and not for a second button', () => {
    pointerDown();
    drag();
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerId: 9 }));
    heard = [];
    row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 2, buttons: 3 }));
    mouseDown();
    expect(heard).toEqual(['mouse', 'pointer 7 at 20 button 0 shift', 'mouse']);
});

it('says nothing where the browser does, and nothing without a drag', () => {
    mouseDown();
    pointerDown();
    drag();
    pointerDown();
    mouseDown();
    expect(heard).toEqual(['mouse', 'pointer 7 at 1 button 0', 'pointer 7 at 1 button 0', 'mouse']);
});
