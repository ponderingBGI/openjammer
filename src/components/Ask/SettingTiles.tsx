/** The settings as tiles: what each is on now, flicked with one press. A level is pulled, and what has many choices shows them. */

import { IconChevronRight, Slider, Spinner } from '@openjammer/oj-ui';
import type { Control } from '../../store/setting';
import type { Fitting } from './commands';
import { flips, valueOf } from './settingWords';

export function SettingTiles({ id, things, chosen, onPoint, onPick }: { id: string; things: readonly Fitting[]; chosen: number; onPoint: (index: number) => void; onPick: (thing: Fitting) => void }) {
    return (
        <ul className="ask-tiles" role="group" aria-label="Settings">
            {things.map((thing, i) => {
                const { setting, title } = thing.action;
                const control = setting?.read();
                if (!setting || !control) return null;
                return (
                    <li
                        key={setting.id}
                        id={`${id}-${i}`}
                        role="option"
                        aria-selected={i === chosen}
                        aria-label={`${title}, ${valueOf(control)}`}
                        data-is={control.is}
                        data-on={control.is === 'switch' ? control.on : undefined}
                        ref={i === chosen ? (tile) => tile?.scrollIntoView?.({ block: 'nearest' }) : undefined}
                        onPointerMove={() => i !== chosen && onPoint(i)}
                        onPointerDown={(event) => { if (!(event.target instanceof HTMLInputElement)) event.preventDefault(); }}
                        onClick={() => onPick(thing)}
                    >
                        <span className="ask-tiles__name">{title}</span>
                        <Now title={title} control={control} />
                    </li>
                );
            })}
        </ul>
    );
}

function Now({ title, control }: { title: string; control: Control }) {
    if (control.is === 'level') {
        return (
            <span className="ask-tiles__now" onClick={(event) => event.stopPropagation()}>
                <Slider aria-label={title} tabIndex={-1} min={control.min} max={control.max} step={control.step} value={control.value} onChange={(value) => void control.put(value)} />
                <output>{valueOf(control)}</output>
            </span>
        );
    }
    return (
        <span className="ask-tiles__now">
            {/* Of two it says both, and which it is. */}
            {control.is === 'choice' && flips(control)
                ? <span className="ask-tiles__value">{control.options.map(({ value, label }) => <span key={value} data-other={value !== control.value || undefined}>{label}</span>)}</span>
                : <span className="ask-tiles__value">{control.is === 'switch' ? (control.on ? 'On' : 'Off') : valueOf(control)}</span>}
            {'busy' in control && control.busy ? <Spinner size={13} />
                : control.is === 'switch' ? <span className={`oj-toggle${control.on ? ' is-checked' : ''}`} aria-hidden="true"><span className="oj-toggle__track"><span className="oj-toggle__knob" /></span></span>
                : !flips(control) && <IconChevronRight size={13} aria-hidden="true" />}
        </span>
    );
}
