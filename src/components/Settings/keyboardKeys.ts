/**
 * The computer's keyboard as it is drawn in the settings: its keys, row by
 * row, and what each does while Ctrl, Alt or Shift are held.
 */

import { capOf } from '../../core/keyCaps';
import { keybindingActions, PLAYED, UNBOUND_KEY, type KeybindingAction, type KeyCombo } from '../../store/keybindingsStore';

export type Held = 'ctrl' | 'alt' | 'shift';
export type Layer = Readonly<Record<Held, boolean>>;
export const NONE_HELD: Layer = { ctrl: false, alt: false, shift: false };

export interface DrawnKey {
    /** The physical key (`KeyboardEvent.code`). */
    code: string;
    /** How wide it is, in quarters of a letter key. */
    wide: number;
    /** What a shortcut calls it, where that is not the letter on its cap. */
    key?: string;
    /** What is drawn on it, where that is not the letter on its cap. */
    cap?: string;
    /** It is held with another key. */
    holds?: Held;
}

const letters = (codes: string): DrawnKey[] => codes.split(' ').map((code) => ({ code, wide: 4 }));
const row = (letter: string) => letters([...letter].map((one) => `Key${one}`).join(' '));

/** Sixteen letter keys wide, with the arrows in the corner and Delete, Home and End at the edge. */
export const KEYBOARD: readonly (readonly DrawnKey[])[] = [
    [{ code: 'Escape', wide: 5, key: 'Escape', cap: 'esc' }, ...letters('Digit1 Digit2 Digit3 Digit4 Digit5 Digit6 Digit7 Digit8 Digit9 Digit0'),
        { code: 'Minus', wide: 4, key: '-', cap: '-' }, { code: 'Equal', wide: 4, key: '=', cap: '=' }, { code: 'Backspace', wide: 7, key: 'Backspace', cap: '⌫' }, { code: 'Delete', wide: 4, key: 'Delete', cap: '⌦' }],
    [{ code: 'Tab', wide: 6, key: 'Tab', cap: '⇥' }, ...row('QWERTYUIOP'), ...letters('BracketLeft BracketRight'), { code: 'Backslash', wide: 6, key: '\\', cap: '\\' }, { code: 'Home', wide: 4, key: 'Home', cap: '↖' }],
    [{ code: 'CapsLock', wide: 7, key: 'CapsLock', cap: '' }, ...row('ASDFGHJKL'), ...letters('Semicolon'), { code: 'Quote', wide: 4, key: '\'', cap: '\'' }, { code: 'Enter', wide: 9, key: 'Enter', cap: '⏎' }, { code: 'End', wide: 4, key: 'End', cap: '↘' }],
    [{ code: 'ShiftLeft', wide: 9, holds: 'shift', cap: '⇧' }, ...row('ZXCVBNM'), ...letters('Comma Period Slash'), { code: 'ShiftRight', wide: 7, holds: 'shift', cap: '⇧' }, { code: 'ArrowUp', wide: 4, key: 'ArrowUp', cap: '↑' }, { code: 'F2', wide: 4, key: 'F2', cap: 'F2' }],
    [{ code: 'ControlLeft', wide: 8, holds: 'ctrl', cap: 'ctrl' }, { code: 'AltLeft', wide: 7, holds: 'alt', cap: 'alt' }, { code: 'Space', wide: 25, key: ' ', cap: '' }, { code: 'AltRight', wide: 6, holds: 'alt', cap: 'alt' }, { code: 'ControlRight', wide: 6, holds: 'ctrl', cap: 'ctrl' },
        { code: 'ArrowLeft', wide: 4, key: 'ArrowLeft', cap: '←' }, { code: 'ArrowDown', wide: 4, key: 'ArrowDown', cap: '↓' }, { code: 'ArrowRight', wide: 4, key: 'ArrowRight', cap: '→' }],
];

/** The key a shortcut names, for a key as drawn. */
export const nameOf = (drawn: DrawnKey, caps?: Readonly<Record<string, string>>): string => drawn.key ?? capOf(drawn.code, caps).toLowerCase();

const isHeld = (combo: KeyCombo, held: Held) => (held === 'ctrl' ? Boolean(combo.ctrl || combo.meta) : Boolean(combo[held]));

/** The drawn key that a shortcut is on. `?` is written with Shift, so it is said by what it writes and not by the key under it. */
export const keyOf = (combo: KeyCombo): string => (combo.key === '?' ? '/' : combo.key.toLowerCase());

/** Whether a shortcut is on this key while these are held. */
export function isOn(combo: KeyCombo | undefined, key: string, held: Layer): boolean {
    if (!combo || combo.key === UNBOUND_KEY) return false;
    return keyOf(combo) === key.toLowerCase() && isHeld(combo, 'ctrl') === held.ctrl && isHeld(combo, 'alt') === held.alt && isHeld(combo, 'shift') === held.shift;
}

/** A key that was picked, and what was held with it. */
export interface Picked {
    key: string;
    held: Layer;
}

/** Whether this is the key that was picked, however either is written. */
export const isPicked = (picked: Picked | null, key: string, held: Layer): boolean =>
    picked !== null && picked.key.toLowerCase() === key.toLowerCase() && picked.held.ctrl === held.ctrl && picked.held.alt === held.alt && picked.held.shift === held.shift;

/** The shortcut that this key is with these held, and nothing for one that is no shortcut: Escape always leads out, and what Shift makes of a sign is another one on every keyboard. */
export function comboOn(key: string, held: Layer): KeyCombo | null {
    if (key === 'Escape' || (held.shift && key.length === 1 && key !== ' ' && key.toLowerCase() === key.toUpperCase())) return null;
    return { key, ...(held.ctrl && { ctrl: true }), ...(held.alt && { alt: true }), ...(held.shift && { shift: true }) };
}

/** The key a shortcut is on, and what is held with it; none for one without a key. */
export const pickedOf = (combo: KeyCombo | undefined): Picked | null =>
    combo && combo.key !== UNBOUND_KEY ? { key: keyOf(combo), held: { ctrl: Boolean(combo.ctrl || combo.meta), alt: Boolean(combo.alt), shift: Boolean(combo.shift) } } : null;

/** Where a shortcut is at hand, in the order the places are listed. */
const PLACES = [
    { place: 'global', label: 'Everywhere' },
    { place: 'canvas', label: 'Canvas' },
    { place: 'arrangement', label: 'Timeline' },
    { place: 'pianoroll', label: 'Inside a clip' },
] as const;

const placeOf = (action: KeybindingAction) => (action.scope === 'global' ? 'global' : action.surface ?? 'canvas');

/** These shortcuts under the places they are at hand. */
export const byPlace = <One>(all: readonly One[], actionOf: (one: One) => KeybindingAction | undefined): { label: string; actions: One[] }[] =>
    PLACES.map(({ place, label }) => ({ label, actions: all.filter((one) => { const action = actionOf(one); return action !== undefined && placeOf(action) === place; }) })).filter(({ actions }) => actions.length > 0);

/** Everything a key does while these are held: the same key may do one thing on a card and another in a clip. */
export const actionsOn = (key: string, held: Layer, bindingOf: (id: string) => KeyCombo | undefined): KeybindingAction[] =>
    keybindingActions.filter((action) => action.category !== PLAYED && isOn(bindingOf(action.id), key, held));
