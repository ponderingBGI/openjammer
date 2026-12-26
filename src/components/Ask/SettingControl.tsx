/**
 * The control of a setting in its row of the search window: a switch, a level,
 * its keys, or what it is on now. The row is the option that is chosen by the
 * arrows, so nothing in it takes the focus from what is typed.
 */

import { IconChevronRight, Kbd, Slider, Spinner } from '@openjammer/oj-ui';
import { keyComboToString } from '../../store/keybindingsStore';
import type { Control, Option } from '../../store/setting';
import { flips, percent, valueOf } from './settingWords';

interface SettingControlProps {
    title: string;
    control: Control;
    /** Its new keys are waited for. */
    asking: boolean;
    /** The one Enter puts it to, where the words name one. */
    meant?: Option;
}

export function SettingControl({ title, control, asking, meant }: SettingControlProps) {
    if (control.is === 'switch') {
        return (
            <span className={`oj-toggle${control.on ? ' is-checked' : ''}${control.busy ? ' is-disabled' : ''}`} aria-hidden="true">
                <span className="oj-toggle__track"><span className="oj-toggle__knob" /></span>
            </span>
        );
    }
    if (control.is === 'level') {
        return (
            // A press on it is a turn of it, and not a press on its row.
            <span className="ask-setting__level" onClick={(event) => event.stopPropagation()}>
                <Slider aria-label={title} tabIndex={-1} min={control.min} max={control.max} step={control.step} value={control.value} onChange={control.put} />
                <output>{percent(control.value)}</output>
            </span>
        );
    }
    if (control.is === 'keys') return asking ? <small className="ask-setting__asking">Press the new keys</small> : control.combo ? <Kbd>{keyComboToString(control.combo)}</Kbd> : <small>No key</small>;
    if (meant && !control.busy) {
        return (
            <span className="ask-setting__value">
                <small>{valueOf(control)}</small>
                <IconChevronRight size={13} aria-hidden="true" />
                <span>{meant.label}</span>
            </span>
        );
    }
    return (
        <span className="ask-setting__value">
            <small>{valueOf(control)}</small>
            {control.busy ? <Spinner size={13} /> : !flips(control) && <IconChevronRight size={13} aria-hidden="true" />}
        </span>
    );
}
