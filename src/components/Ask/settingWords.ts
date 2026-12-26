import { keyComboToString } from '../../store/keybindingsStore';
import type { Control } from '../../store/setting';

export const percent = (value: number) => `${Math.round(value * 100)}%`;

/** What a choice of two is flipped between; with more, or where they are read first, they are shown. */
export const flips = (control: Control): boolean => control.is === 'choice' && control.options.length === 2 && !control.careful;

/** What it is now, in words. */
export function valueOf(control: Control): string {
    switch (control.is) {
        case 'switch': return control.on ? 'on' : 'off';
        case 'level': return percent(control.value);
        case 'keys': return control.combo ? keyComboToString(control.combo) : 'no key';
        default: return control.says ?? control.options.find(({ value }) => value === control.value)?.label ?? '';
    }
}
