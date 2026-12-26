/**
 * A setting as the search window shows it: found by its name and changed right
 * in its row. The panel of the settings changes the same things by the same
 * functions (`components/Settings/settings.ts`).
 */

import type { KeyCombo } from './keybindingsStore';

export interface Option {
    value: string;
    label: string;
    /** Other words that mean it: "light mode". */
    aka?: readonly string[];
}

/** What a setting is right now, and how it is changed. `from`: where the hand is, for what spreads from there. */
export type Control =
    | { is: 'switch'; on: boolean; busy?: boolean; turn: (on: boolean, from?: Element) => void }
    | { is: 'choice'; value: string; /** Said in place of the value's own label. */ says?: string; options: readonly Option[]; busy?: boolean; /** Never flipped between two: they are read first. */ careful?: boolean; pick: (value: string, from?: Element) => void }
    | { is: 'level'; value: number; min: number; max: number; step: number; put: (value: number) => void }
    | { is: 'keys'; combo?: KeyCombo; put: (combo: KeyCombo) => void };

export interface Setting {
    id: string;
    title: string;
    /** Null while there is nothing to set: no sound card, no program of theirs. */
    read: () => Control | null;
    /** Look again at what can be chosen, as its row is first seen. */
    freshen?: () => void;
}
