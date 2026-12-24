/**
 * What a key does, off the key: it goes along with the hand that took it, and
 * flies to the key it is on from then on. Two that swap their keys pass each
 * other, and all of them fly home when they are reset.
 */

import { prefersReducedMotion } from '../../motion/spring';
import { bindingIn, keybindingActions, type KeyCombo } from '../../store/keybindingsStore';
import { keyOf } from './keyboardKeys';

const FLIGHT_MS = 520;
const EASE = 'cubic-bezier(0.25, 0.9, 0.3, 1)';

interface Point { x: number; y: number }

/** Over the hand, so that the key under it is seen. */
const over = ({ x, y }: Point) => `calc(${x}px - 50%) calc(${y}px - 100% - 14px)`;
const on = ({ x, y }: Point) => `calc(${x}px - 50%) calc(${y}px - 50%)`;
const keyIn = (air: HTMLElement, key: string) => [...(air.parentElement?.querySelectorAll<HTMLElement>('[data-key]') ?? [])].find((one) => one.dataset.key!.toLowerCase() === key.toLowerCase());

/** The middle of a key, as the air over the keyboard has it. */
export function overKey(air: HTMLElement, key: string): Point | null {
    const cap = keyIn(air, key)?.getBoundingClientRect();
    const all = air.getBoundingClientRect();
    return cap ? { x: cap.x + cap.width / 2 - all.x, y: cap.y + cap.height / 2 - all.y } : null;
}

/** Takes these words into the air. */
export function takeOff(air: HTMLElement, words: string, from: Point): HTMLElement {
    const flying = document.createElement('span');
    flying.className = 'keyboard-picture__flying';
    flying.textContent = words;
    air.append(flying);
    carry(flying, from);
    return flying;
}

export function carry(flying: HTMLElement, to: Point): void {
    flying.style.translate = over(to);
}

/** Flies on from where it is, and into the key, which gives under it. */
export function land(air: HTMLElement, flying: HTMLElement, from: Point, key: string): void {
    const to = overKey(air, key);
    if (!to || prefersReducedMotion() || !flying.animate) {
        flying.remove();
        return;
    }
    void flying.animate([
        { translate: over(from), scale: 1, opacity: 1 },
        { translate: over(to), scale: 1, opacity: 1, offset: 0.7 },
        { translate: on(to), scale: 0.2, opacity: 0 },
    ], { duration: FLIGHT_MS, easing: EASE }).finished.finally(() => flying.remove());
    keyIn(air, key)?.animate([{ translate: '0 0' }, { translate: '0 3px' }, { translate: '0 0' }], { duration: 200, delay: FLIGHT_MS * 0.6, easing: 'ease-out' });
}

/** Whatever has other keys now flies there from those it had. What a hand let go is on its way already. */
export function flyOver(air: HTMLElement, before: Readonly<Record<string, KeyCombo>>, now: Readonly<Record<string, KeyCombo>>, letGo: string | null): void {
    if (prefersReducedMotion()) return;
    const ways = new Set(letGo === null ? [] : [letGo]);
    for (const { id, label } of keybindingActions) {
        if (before[id] === now[id]) continue;
        const [had, has] = [bindingIn(before, id), bindingIn(now, id)];
        if (!had || !has) continue;
        const [from, to] = [keyOf(had), keyOf(has)];
        const start = from === to || ways.has(way(from, to)) ? null : overKey(air, from);
        if (!start) continue;
        ways.add(way(from, to));
        land(air, takeOff(air, label, start), start, to);
    }
}

export const way = (from: string, to: string): string => `${from.toLowerCase()} ${to.toLowerCase()}`;
