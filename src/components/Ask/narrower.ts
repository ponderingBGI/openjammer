/**
 * The words that make the search smaller. "instruments" shows only those,
 * "instruments brass" and "trumpets" fewer of them, "settings" only what is
 * set. There is no mode: the words in the field are all there is to it, so
 * taking one away shows more again.
 */

import { EFFECTS, INSTRUMENTS, type Family } from '../../core/families';
import { queryActions, type Action, type ActionCtx } from '../../store/commandRegistry';
import { CATEGORIES } from '../../store/setting';

/** Something to look among. */
export interface Scope {
    id: string;
    name: string;
    /** What it is called, its name among them. */
    words: readonly string[];
    parts: readonly Scope[];
    /** The place of what is in it (`Action.place`). */
    place: string;
}

const spelt = (words: string) => words.trim().toLowerCase().replace(/[-\s]+/g, ' ');
const scope = (id: string, name: string, words: readonly string[], parts: readonly Scope[] = [], place = id): Scope => ({ id, name, words: [...new Set([name, ...words].map(spelt))], parts, place });
const within = (where: string, families: readonly Family[]) => families.map(({ id, name, words }) => scope(id, name, words, [], `${where}/${id}`));

/** What the shortcuts are called too. Not "keys": those are a piano's. */
const SHORTCUTS = ['shortcut', 'keyboard shortcuts', 'keyboard shortcut', 'keybindings', 'hotkeys'];

/** All there is, in the order it is offered. */
export const SCOPES: readonly Scope[] = [
    scope('instruments', 'Instruments', ['instrument'], within('instruments', INSTRUMENTS)),
    scope('effects', 'Effects', ['effect', 'fx'], within('effects', EFFECTS)),
    scope('sounds', 'Sounds', ['samples', 'my sounds', 'my samples', 'recordings', 'my recordings']),
    scope('songs', 'Songs', ['projects', 'my songs', 'my projects']),
    scope('settings', 'Settings', ['setting', 'preferences', 'options'], CATEGORIES.map(({ id, name }) => scope(id, name, id === 'keys' ? SHORTCUTS : [], [], `settings/${id}`))),
    scope('actions', 'Actions', ['action', 'commands']),
    scope('io', 'In and out', ['inputs', 'outputs', 'inputs and outputs']),
    scope('notes', 'Notes', ['note tools', 'midi effects']),
    scope('control', 'Control', ['controls', 'modulators']),
    scope('pictures', 'Pictures', ['visuals', 'pictures and light', 'lights']),
];

/** Where an action is looked for. */
export const placeIn = ({ place, setting, kind }: Action): string => place ?? (setting ? `settings/${setting.category}` : kind ? 'tools' : 'actions');

export interface Scoped {
    /** From the largest to the smallest: instruments, brass. */
    path: readonly Scope[];
    /** What is looked for among them. */
    rest: string;
}

/** Take the name of one of them off the beginning of the words, or off their end: "settings volume", "brass instruments". */
function taken(words: string, among: readonly Scope[]): { scope: Scope; rest: string } | undefined {
    let best: { scope: Scope; rest: string; long: number } | undefined;
    for (const one of among) {
        for (const name of one.words) {
            const rest = words === name ? '' : words.startsWith(`${name} `) ? words.slice(name.length + 1) : words.endsWith(` ${name}`) ? words.slice(0, -name.length - 1) : undefined;
            if (rest !== undefined && name.length > (best?.long ?? 0)) best = { scope: one, rest, long: name.length };
        }
    }
    return best;
}

/** What the words make the search smaller to, if they do. */
export function scopeSaid(text: string): Scoped | undefined {
    const words = spelt(text);
    if (!words) return undefined;
    const first = taken(words, SCOPES);
    if (first) {
        const part = first.rest ? taken(first.rest, first.scope.parts) : undefined;
        return { path: part ? [first.scope, part.scope] : [first.scope], rest: part ? part.rest : first.rest };
    }
    // Nothing else is called so: "shortcuts", "undo shortcut".
    const settings = SCOPES.find(({ id }) => id === 'settings')!;
    const keys = taken(words, settings.parts.filter(({ id }) => id === 'keys'));
    if (keys) return { path: [settings, keys.scope], rest: keys.rest };
    // The name of a family is enough where it is all that is said: "brass", "reverbs".
    for (const whole of SCOPES.slice(0, 2)) {
        const part = whole.parts.find((one) => one.words.includes(words));
        if (part) return { path: [whole, part], rest: '' };
    }
    return undefined;
}

/** What the words may be the beginning of: "bra" of brass, "set" of the settings. The largest first. */
export function scopesBegun(text: string): { path: readonly Scope[]; called: string }[] {
    const words = spelt(text);
    if (words.length < 2) return [];
    const begun = (one: Scope, ...path: Scope[]) => one.words.filter((name) => name.startsWith(words)).slice(0, 1).map((called) => ({ path: [...path, one], called }));
    return [...SCOPES.flatMap((one) => begun(one)), ...SCOPES.flatMap((top) => top.parts.flatMap((part) => begun(part, top)))];
}

/** The words that say it: what stands in the field when it is pressed. */
export const wordsFor = (path: readonly Scope[], rest = ''): string => [...path.map(({ name }) => name.toLowerCase()), rest].filter(Boolean).join(' ');

/** All that is in it, those of the shelf first and what is not here yet left out. */
export function actionsIn({ path }: Scoped, ctx: ActionCtx): Action[] {
    const { place } = path.at(-1)!;
    return queryActions(ctx, { surface: 'palette' }).filter((action) => {
        if (action.disabledReason || action.away) return false;
        const at = placeIn(action);
        return at === place || at.startsWith(`${place}/`);
    });
}

/** Where the Tab key goes from here: into the first part, from one to the next, and back out. */
export function nextScope(scoped: Scoped | undefined, by: 1 | -1): string | undefined {
    if (!scoped) return by > 0 ? wordsFor([SCOPES[0]!]) : undefined;
    const [top, part] = scoped.path;
    const at = part ? top!.parts.indexOf(part) : -1;
    if (at + by < -1) return '';
    const next = top!.parts[at + by];
    return next ? wordsFor([top!, next], scoped.rest) : by < 0 || at >= 0 ? wordsFor([top!], scoped.rest) : undefined;
}
