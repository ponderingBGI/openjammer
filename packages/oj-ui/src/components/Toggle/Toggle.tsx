import { useId, type ReactNode } from 'react';
import { Hint } from '../Hint/Hint';
import { describeHint, type HintEntry } from '../Hint/hintStore';
import './Toggle.css';

export interface ToggleProps {
    /** On/off state. Controlled — the parent owns the value. */
    checked: boolean;
    /** Fires with the next value when the player flips the switch. */
    onChange: (checked: boolean) => void;
    /** The switch label. */
    label: ReactNode;
    /** Optional muted line under the label explaining what the switch does. */
    description?: ReactNode;
    /** Greys out and blocks interaction. */
    disabled?: boolean;
    /** A cable turns it: it shows what the cable brings and no hand can flip it. */
    driven?: boolean;
    /** Associates the visually-hidden checkbox (and lets a sibling label point at it). */
    id?: string;
    /** What it says on hover and focus, through the one hint system; also the switch's accessible description. */
    hint?: string | HintEntry;
}

/**
 * A labeled on/off switch. A real (visually-hidden) checkbox drives the pill
 * track and knob, so it stays keyboard- and screen-reader-native; the focus
 * ring lands on the track. Checked is the accent fill and the knob springs
 * across on the one spring curve — nothing reflows on hover or press.
 * Theme-agnostic: styled only via semantic tokens.
 */
export function Toggle({ checked, onChange, label, description, disabled = false, driven = false, id, hint }: ToggleProps) {
    const descId = useId();
    const entry: HintEntry | undefined = typeof hint === 'string' ? { hint } : hint;
    const classes = ['oj-toggle', checked && 'is-checked', disabled && 'is-disabled', driven && 'is-driven']
        .filter(Boolean)
        .join(' ');

    const toggle = (
        <label className={classes}>
            <input
                type="checkbox"
                className="oj-toggle__input"
                id={id}
                checked={checked}
                disabled={disabled}
                aria-readonly={driven || undefined}
                aria-describedby={entry ? descId : undefined}
                onChange={(e) => { if (!driven) onChange(e.target.checked); }}
            />
            <span className="oj-toggle__track" aria-hidden="true">
                <span className="oj-toggle__knob" />
            </span>
            <span className="oj-toggle__text">
                <span className="oj-toggle__label">{label}</span>
                {description != null && <span className="oj-toggle__desc">{description}</span>}
            </span>
            {entry && (
                <span id={descId} hidden className="oj-hint-desc">
                    {describeHint(entry)}
                </span>
            )}
        </label>
    );
    return entry ? (
        <Hint {...entry} describe={false}>
            {toggle}
        </Hint>
    ) : (
        toggle
    );
}
