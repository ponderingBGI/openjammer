/**
 * `settings`: every setting of the app for an assistant and the command line,
 * out of the one place they are said (`components/Settings/settings.ts`).
 * What is the person's own to decide is opened for them instead.
 */

import { allSettings, showSetting } from '../../components/Settings/settings';
import { valueOf } from '../../components/Ask/settingWords';
import { useCoreLive } from '../../core/coreLiveStore';
import { keyComboToString, type KeyCombo } from '../../store/keybindingsStore';
import { CATEGORIES, type Control, type Setting, type Taken } from '../../store/setting';
import type { Found } from './runTool';

const no = (why: string): Found => ({ ok: false, summary: `settings: ${why}` });
const spelt = (words: string) => words.trim().toLowerCase().replace(/[-_\s]+/g, ' ');

/** What it can be put to, in words. */
function choicesOf(control: Control): string {
    switch (control.is) {
        case 'switch': return 'on, off';
        case 'level': return `${control.min} to ${control.max}`;
        case 'keys': return 'keys, like Ctrl+Shift+P';
        default: return control.options.map(({ value, label }) => (spelt(value) === spelt(label) ? value : `${value} (${label})`)).join(', ');
    }
}

const nowOf = (control: Control): string => (control.is === 'level' ? String(control.value) : control.is === 'choice' ? control.value : valueOf(control));

function lineOf({ id, about, yours, ...setting }: Setting): string {
    const control = setting.read();
    if (!control) return `${id}: nothing to set now. ${about}`;
    return `${id} = ${nowOf(control)}   (${choicesOf(control)}) ${about}${yours ? ` Theirs to change${yours.but ? `, but for ${yours.but}` : ''}: ${yours.why}.` : ''}`;
}

/** What is no setting and is asked for with them. */
function asides(): string {
    const { audio } = useCoreLive.getState();
    return audio ? `The latency is ${audio.latencyMs} ms. It is no setting: it is the shortest the card holds, found by itself.` : 'The engine plays on no sound card.';
}

/** All of them, or those of a category; the shortcuts only where they are asked for, since there are many. */
function list(category?: string): string {
    const parts = CATEGORIES.filter(({ id }) => (category ? id === category : id !== 'keys'));
    const lines = parts.flatMap(({ id, name }) => {
        const those = allSettings().filter((setting) => setting.category === id);
        return those.length ? [`# ${name}`, ...those.map(lineOf)] : [];
    });
    return [...lines, ...(category ? [] : [asides(), 'The shortcuts are in `settings keys`.'])].join('\n');
}

const MODIFIERS: Readonly<Record<string, keyof Omit<KeyCombo, 'key'>>> = { ctrl: 'ctrl', control: 'ctrl', cmd: 'meta', meta: 'meta', super: 'meta', shift: 'shift', alt: 'alt', option: 'alt' };
const NAMED: Readonly<Record<string, string>> = { space: ' ', del: 'Delete', delete: 'Delete', esc: 'Escape', escape: 'Escape', enter: 'Enter', tab: 'Tab', backspace: 'Backspace', left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', plus: '+' };

function comboOf(said: string): KeyCombo | null {
    const words = said.split('+').map((word) => word.trim()).filter(Boolean);
    const key = words.pop();
    if (!key || words.some((word) => !MODIFIERS[word.toLowerCase()]) || MODIFIERS[key.toLowerCase()]) return null;
    return { key: NAMED[key.toLowerCase()] ?? (key.length === 1 ? key.toLowerCase() : key), ...Object.fromEntries(words.map((word) => [MODIFIERS[word.toLowerCase()]!, true])) };
}

/** How it is put to what is said, and what that is called; or why it is not. */
function wayTo(control: Control, said: string): { value: string; go: () => Taken } | string {
    const word = spelt(said);
    switch (control.is) {
        case 'switch': {
            const on = ['on', 'true', '1', 'yes'].includes(word);
            if (!on && !['off', 'false', '0', 'no'].includes(word)) return `it is on or off, not ${said}`;
            return { value: on ? 'on' : 'off', go: () => control.turn(on) };
        }
        case 'level': {
            const value = word.endsWith('%') ? Number(word.slice(0, -1)) / 100 : Number(word);
            if (!word || !(value >= control.min && value <= control.max)) return `it is ${control.min} to ${control.max}, not ${said}`;
            return { value: String(value), go: () => control.put(value) };
        }
        case 'keys': {
            const combo = comboOf(said);
            return combo ? { value: keyComboToString(combo), go: () => control.put(combo) } : `${said} are no keys: say them like Ctrl+Shift+P`;
        }
        default: {
            const named = (fits: (name: string) => boolean) => control.options.filter(({ value, label, aka = [] }) => [value, label, ...aka].some((name) => fits(spelt(name))));
            const whole = named((name) => name === word);
            const found = whole.length ? whole : named((name) => word !== '' && name.includes(word));
            const [option] = found;
            if (!option || found.length > 1) return `${found.length ? `${said} could be ${found.map(({ value }) => value).join(' or ')}` : `there is no ${said}`}. It can be: ${choicesOf(control)}`;
            return { value: option.value, go: () => (option.value === control.value ? undefined : control.pick(option.value)) };
        }
    }
}

/** Look at a setting, or at all of them; with `to`, change one. */
export async function runSettings({ name, to }: { name?: unknown; to?: unknown }): Promise<Found> {
    const said = typeof name === 'string' ? spelt(name) : '';
    const setting = said ? allSettings().find(({ id, title }) => spelt(id) === said || spelt(title) === said) : undefined;
    if (to === undefined || to === '') {
        const some = setting ? [setting] : allSettings().filter(({ category }) => !said || spelt(category) === said);
        some.filter(({ category }) => category !== 'keys').forEach((one) => one.freshen?.());
        // What is looked for anew, like the outputs, is there a moment later.
        if (some.some(({ freshen }) => freshen)) await new Promise((resolve) => setTimeout(resolve, 250));
        if (setting) return { ok: true, summary: lineOf(setting) };
        if (!said) return { ok: true, summary: list() };
        const category = CATEGORIES.find(({ id, name: called }) => id === said || spelt(called) === said);
        return category ? { ok: true, summary: list(category.id) } : no(`there is no ${String(name)}. Without a name it lists them all.`);
    }
    if (!setting) return no(`there is no ${String(name ?? '')}. Without a name it lists them all.`);
    const control = setting.read();
    if (!control) return no(`${setting.id} cannot be set now. ${setting.about}`);
    const way = wayTo(control, String(to));
    if (typeof way === 'string') return no(`${setting.id}: ${way}.`);
    if (setting.yours && setting.yours.but !== way.value) {
        showSetting(setting);
        return no(`${setting.id} was not changed: ${setting.yours.why}. It is open in front of them now, so tell them what to put it to.`);
    }
    const why = await way.go();
    if (why) return no(`${setting.id} was not changed: ${why}`);
    // Not an edit of the patch: Ctrl+Z does not take it back, so the answer says so.
    return { ok: true, summary: `${setting.id} is ${way.value} now (it was ${nowOf(control)}). This is not in the undo history: to take it back, put it to that.` };
}
