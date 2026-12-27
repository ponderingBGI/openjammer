/**
 * One setting in the settings: its name, what it does, and its control, made
 * from what is said of it in `settings.ts`. Nothing about a single setting is
 * written here, so a new one stands here by itself.
 */

import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { DeviceSelect, Kbd, SegmentedControl, Slider, Toggle } from '@openjammer/oj-ui';
import { keyComboToString } from '../../store/keybindingsStore';
import type { Control, Setting } from '../../store/setting';
import { percent } from '../Ask/settingWords';

/** As many as stand beside one another in the width there is. */
const BESIDE = 24;

export function SettingRow({ setting, landed = false }: { setting: Setting; landed?: boolean }) {
    const row = useRef<HTMLDivElement>(null);
    const { title, about } = setting;
    useEffect(() => { if (landed) row.current?.scrollIntoView?.({ block: 'center' }); }, [landed]);
    const control = setting.read();
    if (!control) return null;
    if (control.is === 'switch') {
        return (
            <div ref={row} className="oj-set-row oj-set-one is-switch" data-setting={setting.id} data-landed={landed || undefined}>
                <Toggle checked={control.on} disabled={control.busy} onChange={(on) => void control.turn(on)} label={title} description={about} />
            </div>
        );
    }
    const wide = control.is === 'choice' && !together(control);
    return (
        <div ref={row} className={`oj-set-row oj-set-one${wide ? ' is-wide' : ''}`} data-setting={setting.id} data-landed={landed || undefined}>
            <div className="oj-set-row__text">
                <span className="oj-set-row__label">{title}</span>
                {control.is !== 'keys' && <span className="oj-set-row__desc">{about}</span>}
            </div>
            <div className="oj-set-row__control"><Turned title={title} control={control} /></div>
        </div>
    );
}

const together = ({ options, careful }: Extract<Control, { is: 'choice' }>) => options.length <= 4 && options.reduce((sum, { label }) => sum + label.length, 0) <= BESIDE && !(careful && options.length < 2);

function Turned({ title, control }: { title: string; control: Exclude<Control, { is: 'switch' }> }) {
    const [open, setOpen] = useState(false);
    if (control.is === 'level') {
        return (
            <span className="oj-set-level">
                <Slider aria-label={title} min={control.min} max={control.max} step={control.step} value={control.value} onChange={(value) => void control.put(value)} />
                <output className="oj-set-value">{percent(control.value)}</output>
            </span>
        );
    }
    if (control.is === 'keys') return <Keys title={title} control={control} />;
    if (together(control)) {
        return <SegmentedControl aria-label={title} value={control.value} disabled={control.busy} options={control.options.map(({ value, label }) => ({ value, label }))} onChange={(value) => void control.pick(value)} />;
    }
    return (
        <DeviceSelect
            className="oj-set-choice"
            ariaLabel={title}
            items={control.options.map(({ value, label, fast }) => ({ id: value, label, lowLatency: fast }))}
            value={control.value}
            open={open}
            disabled={control.busy}
            onToggle={() => setOpen(!open)}
            onSelect={(value) => { setOpen(false); if (value !== control.value) void control.pick(value); }}
        />
    );
}

function Keys({ title, control }: { title: string; control: Extract<Control, { is: 'keys' }> }) {
    const [asking, setAsking] = useState(false);
    const taken = (event: KeyboardEvent) => {
        if (!asking) return;
        event.preventDefault();
        event.stopPropagation();
        if (['Control', 'Shift', 'Alt', 'Meta'].includes(event.key)) return;
        setAsking(false);
        if (event.key === 'Escape') return;
        void control.put({ key: event.key, ...(event.ctrlKey && { ctrl: true }), ...(event.metaKey && { meta: true }), ...(event.shiftKey && { shift: true }), ...(event.altKey && { alt: true }) });
    };
    return (
        <button type="button" className="oj-set-keys" aria-label={`${title}: ${control.combo ? keyComboToString(control.combo) : 'no key'}. Press to change`} onClick={() => setAsking(true)} onKeyDown={taken} onBlur={() => setAsking(false)}>
            {asking ? <small>Press the new keys</small> : control.combo ? <Kbd>{keyComboToString(control.combo)}</Kbd> : <small>No key</small>}
        </button>
    );
}
