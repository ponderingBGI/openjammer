/**
 * A setting, said once (`components/Settings/settings.ts`): what it is called,
 * where it belongs, what it is now and how it is changed. The settings, the
 * search, the command line and an assistant all go by that, so a new one is
 * everywhere as soon as it is written there.
 */

import type { KeyCombo } from './keybindingsStore';

export interface Option {
    value: string;
    label: string;
    /** Other words that mean it: "light mode". */
    aka?: readonly string[];
    /** A card that answers fast: said beside its name. */
    fast?: boolean;
}

/** What came of a change: why it was not taken, or nothing. */
export type Taken = void | Promise<string | void>;

/** What a setting is right now, and how it is changed. `from`: where the hand is, for what spreads from there. */
export type Control =
    | { is: 'switch'; on: boolean; busy?: boolean; turn: (on: boolean, from?: Element) => Taken }
    | { is: 'choice'; value: string; /** Said in place of the value's own label. */ says?: string; options: readonly Option[]; busy?: boolean; /** Never flipped between two: they are read first. */ careful?: boolean; pick: (value: string, from?: Element) => Taken }
    | { is: 'level'; value: number; min: number; max: number; step: number; put: (value: number) => Taken }
    | { is: 'keys'; combo?: KeyCombo; put: (combo: KeyCombo) => void };

/** Where it is looked for, in this order, and the words that lead there. */
export const CATEGORIES = [
    { id: 'sound', name: 'Sound', about: 'Output, input, volume', words: ['audio settings', 'sound card', 'audio device', 'output device', 'input device', 'audio interface', 'buffer size', 'latency'] },
    { id: 'playing', name: 'Playing', about: 'Timing, tempo, touch', words: ['timing', 'touch', 'recording settings'] },
    { id: 'assistant', name: 'Assistant', about: 'Who it is, how far it reaches', words: ['ai settings', 'agent settings'] },
    { id: 'keys', name: 'Shortcuts', about: 'The keys of the computer', words: ['keyboard shortcuts', 'keybindings', 'hotkeys', 'remap', 'change shortcut'] },
    { id: 'look', name: 'Look', about: 'Light or dark', words: ['appearance', 'colours', 'colors'] },
    { id: 'app', name: 'App', about: 'Updates, version, help', words: ['updates', 'check for updates', 'new version', 'version', 'about', 'rust', 'compiler', 'licence', 'license', 'source code', 'releases'] },
] as const;
export type Category = (typeof CATEGORIES)[number]['id'];

export interface Setting {
    id: string;
    title: string;
    category: Category;
    /** What it does, in a sentence, for whoever reads it. */
    about: string;
    /**
     * What an assistant and the command line may not put it to, and why: what
     * is the person's own to decide. Left out, they change it as the person does.
     */
    yours?: { why: string; /** What they may put it to all the same. */ but?: string };
    /** Null while there is nothing to set: no sound card, no program of theirs. */
    read: () => Control | null;
    /** Look again at what can be chosen, as its row is first seen. */
    freshen?: () => void;
}
