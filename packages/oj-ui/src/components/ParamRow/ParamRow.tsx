import { useCallback, useEffect, useRef, type HTMLAttributes, type ReactNode } from 'react';
import { Slider } from '../Slider/Slider';
import { SwingLine, type Swing } from '../Swing/Swing';
import { Hint } from '../Hint/Hint';
import type { HintEntry } from '../Hint/hintStore';
import './ParamRow.css';

export interface ParamRowProps extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange'> {
    label: string;
    value: number;
    valueText: string;
    min: number;
    max: number;
    step?: number;
    readOnly?: boolean;
    driven?: boolean;
    pinned?: boolean;
    onChange?: (value: number) => void;
    onGestureStart?: () => void;
    onGestureEnd?: () => void;
    onLabelClick?: () => void;
    control?: ReactNode;
    /** What the parameter is, shown on hover of its name; without it the name shows its whole self. */
    hint?: HintEntry;
    /** Its socket, before its name (`Jack`). */
    socket?: ReactNode;
    /** Something moves it by itself around `value`: how far is drawn under the slider, and pulled there. */
    swing?: Swing;
}

export function ParamRow({ label, value, valueText, min, max, step, readOnly, driven, pinned, onChange, onGestureStart, onGestureEnd, onLabelClick, control, hint, socket, swing, className, ...rest }: ParamRowProps) {
    const gestureOpenRef = useRef(false);
    const startGesture = useCallback(() => {
        if (gestureOpenRef.current) return;
        gestureOpenRef.current = true;
        onGestureStart?.();
    }, [onGestureStart]);
    const closeGesture = useCallback(() => {
        if (!gestureOpenRef.current) return;
        gestureOpenRef.current = false;
        onGestureEnd?.();
    }, [onGestureEnd]);
    useEffect(() => {
        window.addEventListener('blur', closeGesture);
        return () => {
            window.removeEventListener('blur', closeGesture);
            closeGesture();
        };
    }, [closeGesture]);

    return <div className={['oj-param-row', className].filter(Boolean).join(' ')} {...rest}>
        <div className="oj-param-row__line">
            <span className="oj-param-row__name">{socket}<Hint {...(hint ?? { hint: label })} describe={hint !== undefined}><button type="button" className="oj-param-row__label" aria-pressed={pinned} onClick={onLabelClick}>{label}</button></Hint></span>
            <span className={`oj-param-row__value${driven ? ' is-driven' : ''}`}>{valueText}</span>
        </div>
        {!readOnly && (control ?? <Slider disabled={driven} aria-label={label} aria-valuetext={valueText} min={min} max={max} step={step ?? 1} value={value} onChange={onChange ?? (() => {})} onPointerDown={startGesture} onPointerUp={closeGesture} onPointerCancel={closeGesture} onBlur={closeGesture} onMouseDown={(event) => event.stopPropagation()} />)}
        {!readOnly && !control && swing && <SwingLine swing={swing} label={label} norm={(at) => Math.min(1, Math.max(0, (at - min) / (max - min || 1)))} />}
    </div>;
}
