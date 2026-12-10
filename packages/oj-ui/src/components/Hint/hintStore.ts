/**
 * The one hover-explanation state the whole app shares.
 *
 * A `Hint` reports the control under the pointer (or under keyboard focus)
 * here; the `HintLayer` reads it to draw the short bubble, and the app's
 * explain panel reads it to show the fuller words in one fixed place. Explain
 * mode decides which of the two speaks, so nothing ever says the same thing
 * twice on screen.
 *
 * Module state with `useSyncExternalStore`, not a context: a hint has to work
 * in any subtree (a portal, a popover, a node card) without a provider above
 * it, and the oj-ui package takes no store library.
 */

import { useSyncExternalStore } from 'react';

/** What a control says about itself. `hint` is a few words; `explain` at most two short sentences. */
export interface HintEntry {
    /** A few words: what this is. Shown on hover or focus after a short delay. */
    hint: string;
    /** The fuller words, shown in explain mode. At most two short sentences. */
    explain?: string;
    /** The shortcut, as written on the key ("Ctrl+Z"). */
    keys?: string;
}

/** The words a screen reader hears after the control's name. */
export function describeHint({ hint, explain, keys }: HintEntry): string {
    return [explain ?? hint, keys].filter(Boolean).join(' ');
}

export interface HintTarget extends HintEntry {
    /** The element the hint belongs to; the bubble is placed against it. */
    element: HTMLElement;
    /** How it was reached. Focus shows the bubble at once; hover waits. */
    via: 'pointer' | 'focus';
}

interface HintState {
    /** Explain mode: the fuller words go to the explain panel; the bubble stays away. */
    explain: boolean;
    /** The control under the pointer or focus, whether or not its bubble shows yet. */
    target: HintTarget | null;
    /** The bubble is up. */
    shown: boolean;
}

/** How long a pointer rests before the bubble shows. */
export const HINT_DELAY_MS = 500;
/** Once one bubble has shown, the next within this window shows at once, as on macOS. */
const WARM_MS = 400;

/*
 * How the person last reached for the app. Focus that follows a press is not
 * keyboard focus and shows no bubble; focus that follows a key does. Tracked
 * here rather than read from `:focus-visible`, which engines decide differently.
 */
let lastInput: 'keyboard' | 'pointer' = 'keyboard';
let tracking = false;

/** Start listening for how focus is reached. Idempotent; called by every `Hint`. */
export function trackInputModality(): void {
    if (tracking || typeof document === 'undefined') return;
    tracking = true;
    document.addEventListener('keydown', () => (lastInput = 'keyboard'), true);
    document.addEventListener('pointerdown', () => (lastInput = 'pointer'), true);
}

/** Whether focus right now came from the keyboard (or from code after a key). */
export function focusFromKeyboard(): boolean {
    return lastInput === 'keyboard';
}

let state: HintState = { explain: false, target: null, shown: false };
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setTimeout> | null = null;
let lastHiddenAt = -Infinity;

function set(next: Partial<HintState>): void {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
}

function clearTimer(): void {
    if (timer !== null) clearTimeout(timer);
    timer = null;
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
}

const getState = () => state;

/** The shared hint state, for the bubble and the explain panel. */
export function useHintState(): HintState {
    return useSyncExternalStore(subscribe, getState, getState);
}

/** Read the state outside React (tests, event handlers). */
export function getHintState(): HintState {
    return state;
}

/** Turn explain mode on or off. While it is on, bubbles do not show. */
export function setExplainMode(on: boolean): void {
    if (on === state.explain) return;
    clearTimer();
    set({ explain: on, shown: false });
}

/** A control was reached: remember it, and show its bubble after the delay (at once for focus). */
export function enterHint(target: HintTarget): void {
    clearTimer();
    const warm = performance.now() - lastHiddenAt < WARM_MS;
    if (state.explain) {
        set({ target, shown: false });
        return;
    }
    if (target.via === 'focus' || warm || state.shown) {
        set({ target, shown: true });
        return;
    }
    set({ target, shown: false });
    timer = setTimeout(() => {
        timer = null;
        if (state.target?.element === target.element && !state.explain) set({ shown: true });
    }, HINT_DELAY_MS);
}

/** The pointer or focus left a control. */
export function leaveHint(element: HTMLElement): void {
    if (state.target?.element !== element) return;
    clearTimer();
    if (state.shown) lastHiddenAt = performance.now();
    set({ target: null, shown: false });
}

/** Escape, a press, or a scroll: hide the bubble, but keep the target for the explain panel. */
export function dismissHint(): void {
    clearTimer();
    if (!state.shown) return;
    lastHiddenAt = -Infinity;
    set({ shown: false });
}

/** Back to the start. For tests. */
export function resetHints(): void {
    clearTimer();
    lastInput = 'keyboard';
    lastHiddenAt = -Infinity;
    state = { explain: false, target: null, shown: false };
    for (const listener of listeners) listener();
}
