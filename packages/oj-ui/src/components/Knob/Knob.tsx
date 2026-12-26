import {
    useCallback,
    useEffect,
    useRef,
    useState,
    type CSSProperties,
    type HTMLAttributes,
    type KeyboardEvent,
    type PointerEvent as ReactPointerEvent,
    type ReactNode,
} from 'react';
import { clamp01, knobNorm, knobRotation, knobValue } from './knobMath';
import './Knob.css';
import { Hint } from '../Hint/Hint';
import { SwingArc, type Swing } from '../Swing/Swing';

export interface KnobProps
    extends Omit<HTMLAttributes<HTMLDivElement>, 'onChange' | 'defaultValue'> {
    /** Current value in its own units. Controlled — the knob holds no value. */
    value: number;
    /** Lower bound. */
    min: number;
    /** Upper bound. */
    max: number;
    /**
     * Logarithmic mapping — the right default for frequencies. Requires a
     * strictly positive `min`/`max`; a non-positive bound falls back to linear
     * rather than producing NaN under a performer's hand.
     */
    log?: boolean;
    /** Uppercase micro-label under the dial (mono). Also the accessible name. */
    label: string;
    /** Formats the value for the readout under the label. Mono-Means-Exact. */
    format?: (v: number) => string;
    /** Live, per-frame while dragging — feeds the optimistic graph edit. */
    onChange: (v: number) => void;
    /** Fired once when the gesture ends — the undo boundary. */
    onCommit?: (v: number) => void;
    /** Vertical px for the full range. Default 150 (matches the prototype). */
    dragRange?: number;
    /** Dial diameter in px. Default 52. */
    size?: number;
    /**
     * Keyboard/wheel increment in value units. Defaults to 1% of the range —
     * and, when `log` is set, to 1% of the *normalised* range, so a log knob
     * steps evenly across its whole sweep instead of crawling at the bottom.
     */
    step?: number;
    /** Double-click target. Omit it and double-click does nothing. */
    defaultValue?: number;
    disabled?: boolean;
    /**
     * A cable turns it: it moves with what the cable brings and no hand can.
     * Pulled at, it gives a little and springs back.
     */
    driven?: boolean;
    /** Optional imperative live value stream for driven dials, updating the DOM without React renders. */
    live?: (hear: (value: number) => void) => () => void;
    /** Its socket, in the gap under the dial where the tick never goes (`Jack`). */
    socket?: ReactNode;
    /** Something moves it by itself around `value`: how far is drawn around the dial, and pulled there. */
    swing?: Swing;
}

/** Normalised increment used when no explicit `step` is given. */
const DEFAULT_STEP_NORM = 0.01;
/** Wheel notches and key repeats share one undo boundary after input settles. */
const QUIET_COMMIT_MS = 180;
/** How far a dial gives that a cable holds, however hard it is pulled. */
const GIVE_PX = 5;

/**
 * A rotary control — the thing that makes a node read as an instrument.
 *
 * Physics: vertical pointer drag, `dragRange` px (150 by default) for the full
 * sweep, `Shift` for a tenth of that. The dial resists — it never jumps to the
 * pointer, it moves *with* it, so the value under your finger is the value you
 * left there. `onChange` fires per move (drive the optimistic edit with it),
 * `onCommit` fires exactly once when the gesture ends (that is the undo
 * boundary). Double-click returns to `defaultValue`.
 *
 * A11y: a real `role="slider"` with `aria-valuenow/min/max/valuetext`, in the
 * tab order, driven by Arrow (+/-1 step), PageUp/PageDown (+/-10) and Home/End
 * — the prototype had none of that. A focused knob also takes the wheel.
 * Keyboard and wheel changes stream immediately, then coalesce into one commit
 * after 180ms without input (or sooner on blur, pointer-down, or unmount).
 *
 * The tick is a *value*, not an animation: it never transitions, in any motion
 * preference. Only the hover ring moves, on `--motion-fast`.
 */
export function Knob({
    value,
    min,
    max,
    log = false,
    label,
    format,
    onChange,
    onCommit,
    dragRange = 150,
    size = 52,
    step,
    defaultValue,
    disabled = false,
    driven = false,
    live,
    socket,
    swing,
    className,
    style,
    ...rest
}: KnobProps) {
    const dialRef = useRef<HTMLDivElement>(null);
    const valueElRef = useRef<HTMLSpanElement>(null);
    const liveValRef = useRef(value);
    const showTextRef = useRef(false);
    const [dragging, setDragging] = useState(false);
    /** A hand is not on it, or not the one that turns it. */
    const held = disabled || driven;

    /** Live gesture state — refs, so a move never re-renders on its own account. */
    const gesture = useRef({ lastY: 0, norm: 0, value, pointerId: -1, open: false });
    /** Where a dial that a cable holds was taken. */
    const pulledFrom = useRef<number | null>(null);
    /** Latest props the window handlers need without re-subscribing every frame. */
    const latest = useRef({ min, max, log, dragRange, onChange, onCommit, format });
    const quietCommitTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
    const quietCommitValue = useRef<number | null>(null);
    /* Refreshed after every render, never during one: the window handlers read
       it, and they can only fire once the render has committed. */
    useEffect(() => {
        latest.current = { min, max, log, dragRange, onChange, onCommit, format };
    });

    const rotation = knobRotation(value, min, max, log);
    const display = format ? format(value) : String(value);

    // Imperative updates for cable-driven dials: write rotation and aria-valuenow
    // directly to the DOM without React renders, and only mutate the hidden
    // caption text when hovered or focused.
    useEffect(() => {
        if (!live) return;
        let lastRot = '';
        let lastNow = '';
        let lastText = '';
        const applyText = (v: number) => {
            const el = dialRef.current;
            const fmt = latest.current.format;
            const text = fmt ? fmt(v) : String(v);
            if (text !== lastText) {
                lastText = text;
                if (valueElRef.current) valueElRef.current.textContent = text;
                el?.setAttribute('aria-valuetext', text);
            }
        };
        const apply = (v: number) => {
            if (!Number.isFinite(v)) return;
            liveValRef.current = v;
            const el = dialRef.current;
            if (!el) return;
            const { min: lo, max: hi, log: isLog } = latest.current;
            const deg = Math.round(knobRotation(v, lo, hi, isLog) * 2) / 2;
            const rotStr = `${deg}deg`;
            if (rotStr !== lastRot) {
                lastRot = rotStr;
                el.style.setProperty('--oj-knob-rot', rotStr);
            }
            const nowStr = String(v);
            if (nowStr !== lastNow) {
                lastNow = nowStr;
                el.setAttribute('aria-valuenow', nowStr);
            }
            if (showTextRef.current) applyText(v);
        };
        return live(apply);
    }, [live]);

    const syncLiveCaption = () => {
        if (!live) return;
        const v = liveValRef.current;
        const text = latest.current.format ? latest.current.format(v) : String(v);
        if (valueElRef.current && valueElRef.current.textContent !== text) valueElRef.current.textContent = text;
        if (dialRef.current && dialRef.current.getAttribute('aria-valuetext') !== text) dialRef.current.setAttribute('aria-valuetext', text);
    };

    const emit = useCallback((next: number) => {
        gesture.current.value = next;
        latest.current.onChange(next);
    }, []);

    const flushQuietCommit = useCallback(() => {
        if (quietCommitTimer.current != null) {
            clearTimeout(quietCommitTimer.current);
            quietCommitTimer.current = null;
        }
        const pending = quietCommitValue.current;
        quietCommitValue.current = null;
        if (pending != null) latest.current.onCommit?.(pending);
    }, []);

    const scheduleQuietCommit = useCallback(
        (next: number) => {
            if (quietCommitTimer.current != null) clearTimeout(quietCommitTimer.current);
            quietCommitValue.current = next;
            quietCommitTimer.current = setTimeout(flushQuietCommit, QUIET_COMMIT_MS);
        },
        [flushQuietCommit],
    );

    /** Close an open gesture exactly once, committing the value it ended on. */
    const endGesture = useCallback(() => {
        if (!gesture.current.open) return;
        gesture.current.open = false;
        setDragging(false);
        latest.current.onCommit?.(gesture.current.value);
    }, []);

    useEffect(() => {
        if (!dragging) return;

        const onMove = (event: PointerEvent) => {
            if (event.pointerId !== gesture.current.pointerId) return;
            const { lastY } = gesture.current;
            const { dragRange: range, min: lo, max: hi, log: isLog } = latest.current;
            const fine = event.shiftKey ? 0.1 : 1;
            gesture.current.lastY = event.clientY;
            gesture.current.norm = clamp01(
                gesture.current.norm + ((lastY - event.clientY) / range) * fine,
            );
            emit(knobValue(gesture.current.norm, lo, hi, isLog));
        };
        const onUp = (event: PointerEvent) => {
            if (event.pointerId !== gesture.current.pointerId) return;
            endGesture();
        };

        window.addEventListener('pointermove', onMove);
        window.addEventListener('pointerup', onUp);
        window.addEventListener('pointercancel', onUp);
        const onWindowBlur = () => {
            endGesture();
            flushQuietCommit();
        };
        window.addEventListener('blur', onWindowBlur);
        return () => {
            window.removeEventListener('pointermove', onMove);
            window.removeEventListener('pointerup', onUp);
            window.removeEventListener('pointercancel', onUp);
            window.removeEventListener('blur', onWindowBlur);
        };
    }, [dragging, emit, endGesture, flushQuietCommit]);

    /* Unmount closes either kind of open gesture without losing its last value. */
    useEffect(
        () => () => {
            endGesture();
            flushQuietCommit();
        },
        [endGesture, flushQuietCommit],
    );

    /* Wheel, attached natively so it can be non-passive: only a FOCUSED knob
       takes the wheel, so scrolling a panel full of knobs still scrolls. */
    useEffect(() => {
        const el = dialRef.current;
        if (!el || held) return;
        const onWheel = (event: WheelEvent) => {
            if (document.activeElement !== el) return;
            event.preventDefault();
            // Nor the canvas's: the dial would slide away from under the pointer.
            event.stopPropagation();
            const { min: lo, max: hi, log: isLog } = latest.current;
            const dir = event.deltaY > 0 ? -1 : 1;
            const current = gesture.current.value;
            const next =
                step != null
                    ? current + dir * step
                    : knobValue(
                          knobNorm(current, lo, hi, isLog) + dir * DEFAULT_STEP_NORM,
                          lo,
                          hi,
                          isLog,
                      );
            const clamped = Math.min(hi, Math.max(lo, next));
            if (clamped === current) return;
            emit(clamped);
            scheduleQuietCommit(clamped);
        };
        el.addEventListener('wheel', onWheel, { passive: false });
        return () => el.removeEventListener('wheel', onWheel);
    }, [held, emit, scheduleQuietCommit, step]);

    /* Keep the gesture's idea of the value in step with the controlled prop —
       the wheel and the keys go on from it. Never touched during render. While
       notches or presses are still coming in the prop may lag behind them, and
       going back to it would lose some. */
    useEffect(() => {
        if (!gesture.current.open && quietCommitValue.current === null) gesture.current.value = value;
    });

    const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (disabled || event.button !== 0) return;
        flushQuietCommit();
        event.preventDefault();
        event.stopPropagation();
        dialRef.current?.focus();
        try {
            dialRef.current?.setPointerCapture(event.pointerId);
        } catch {
            /* Capture is an optimisation; the window listeners are the contract. */
        }
        if (driven) {
            pulledFrom.current = event.clientY;
            return;
        }
        gesture.current = {
            lastY: event.clientY,
            norm: knobNorm(value, min, max, log),
            value,
            pointerId: event.pointerId,
            open: true,
        };
        setDragging(true);
    };

    const pull = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (pulledFrom.current === null) return;
        const by = event.clientY - pulledFrom.current;
        event.currentTarget.style.translate = `0 ${GIVE_PX * Math.tanh(by / 40)}px`;
    };
    const letGo = (event: ReactPointerEvent<HTMLDivElement>) => {
        pulledFrom.current = null;
        event.currentTarget.style.translate = '';
    };

    const nudge = (steps: number) => {
        const current = gesture.current.value;
        const currentNorm = knobNorm(current, min, max, log);
        const next =
            step != null
                ? current + steps * step
                : knobValue(currentNorm + steps * DEFAULT_STEP_NORM, min, max, log);
        const clamped = Math.min(max, Math.max(min, next));
        if (clamped === current) return;
        emit(clamped);
        scheduleQuietCommit(clamped);
    };

    const jumpTo = (target: number, quiet: boolean) => {
        if (target === gesture.current.value) return;
        emit(target);
        if (quiet) scheduleQuietCommit(target);
        else {
            flushQuietCommit();
            latest.current.onCommit?.(target);
        }
    };

    const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
        if (held) return;
        switch (event.key) {
            case 'ArrowUp':
            case 'ArrowRight':
                nudge(1);
                break;
            case 'ArrowDown':
            case 'ArrowLeft':
                nudge(-1);
                break;
            case 'PageUp':
                nudge(10);
                break;
            case 'PageDown':
                nudge(-10);
                break;
            case 'Home':
                jumpTo(min, true);
                break;
            case 'End':
                jumpTo(max, true);
                break;
            default:
                return;
        }
        event.preventDefault();
    };

    const handleDoubleClick = () => {
        if (held || defaultValue == null) return;
        jumpTo(defaultValue, false);
    };

    const classes = ['oj-knob-wrap', disabled && 'is-disabled', driven && 'is-driven', className]
        .filter(Boolean)
        .join(' ');

    /*
     * HA-19 — the dial says what it can do.
     *
     * This file had ZERO occurrences of `title`, so the four things a Knob knows
     * how to do — a fine drag, a reset, a wheel, the arrows — were discoverable
     * only by trying them or by reading this source. It is the app's primary
     * continuous control; the one line costs nothing and removes the whole
     * "is this thing draggable?" pause.
     *
     * `rest.title` wins, because a consumer that names the parameter
     * ("Knob 3 (CC74) -> cutoff", as the MiniLab panel does) is saying something
     * this cannot: the mapping. It goes on the WRAP, so the label and the value
     * readout carry it too — those are the parts of a knob a pointer rests on.
     */
    // "Shift for a fine DRAG", not "Shift for fine": Shift is a drag modifier
    // only — it does nothing to the wheel or the arrows. PageUp/PageDown (±10)
    // and Home/End (min/max) are real and deliberately left to the help panel;
    // naming six gestures in a tooltip is a paragraph, not an affordance.
    const gestureHint = driven ? undefined : defaultValue == null
        ? 'Drag, or the wheel or arrows once focused. Shift for a fine drag.'
        : 'Drag, or the wheel or arrows once focused. Shift for a fine drag; double-click to reset.';
    const { title: named, ...wrapRest } = rest;

    return (
        // The slider inside carries the name; the bubble names what it maps to
        // and the explain panel says how it moves.
        <Hint hint={named ?? (typeof label === 'string' ? label : 'Knob')} explain={gestureHint} describe={false}>
        <div
            className={classes}
            style={{ ...style, '--oj-knob-size': `${size}px` } as CSSProperties}
            onPointerEnter={live ? () => { showTextRef.current = true; syncLiveCaption(); } : undefined}
            onPointerLeave={live ? () => { showTextRef.current = false; } : undefined}
            {...wrapRest}
        >
            {swing && <SwingArc swing={swing} disabled={disabled} label={label} norm={(at) => knobNorm(at, min, max, log)} size={size} dragRange={dragRange} />}
            <div
                ref={dialRef}
                className={dragging ? 'oj-knob is-dragging' : 'oj-knob'}
                style={{ '--oj-knob-rot': `${rotation}deg` } as CSSProperties}
                role="slider"
                tabIndex={disabled ? -1 : 0}
                aria-label={label}
                aria-valuenow={value}
                aria-valuemin={min}
                aria-valuemax={max}
                aria-valuetext={display}
                aria-orientation="vertical"
                aria-disabled={disabled || undefined}
                aria-readonly={driven || undefined}
                onPointerDown={handlePointerDown}
                {...(driven ? { onPointerMove: pull, onPointerUp: letGo, onPointerCancel: letGo } : {})}
                onKeyDown={handleKeyDown}
                onFocus={live ? () => { showTextRef.current = true; syncLiveCaption(); } : undefined}
                onBlur={() => {
                    if (live) showTextRef.current = false;
                    flushQuietCommit();
                }}
                onDoubleClick={handleDoubleClick}
            />
            {socket}
            {/* One line under the dial: its name, and its value while a hand is on it. */}
            <span className="oj-knob__caption">
                <span className="oj-knob__label">{label}</span>
                <span ref={valueElRef} className="oj-knob__value">{display}</span>
            </span>
        </div>
        </Hint>
    );
}
