import {
    cloneElement,
    isValidElement,
    useEffect,
    useId,
    useRef,
    type FocusEvent,
    type PointerEvent,
    type ReactElement,
} from 'react';
import './Hint.css';
import { describeHint, enterHint, leaveHint, dismissHint, focusFromKeyboard, trackInputModality, type HintEntry } from './hintStore';

export interface HintProps extends Omit<HintEntry, 'hint'> {
    /**
     * A few words: what this is. Empty or missing means "nothing to say right
     * now", and the control renders as it is (a name that only needs a hint
     * when it is cut short, a reason that only exists while disabled).
     */
    hint: string | null | undefined;
    /**
     * The ONE control the hint belongs to. It keeps its own element, ref and
     * handlers; the hint adds hover and focus listeners and the accessible
     * description.
     */
    children: ReactElement;
    /**
     * Set `false` when the control describes itself (a composite whose
     * focusable part is inside the wrapped element, like `Toggle`).
     */
    describe?: boolean;
}

type Handler<E> = ((event: E) => void) | undefined;

interface ChildProps {
    'aria-label'?: string;
    'aria-describedby'?: string;
    onPointerEnter?: Handler<PointerEvent<HTMLElement>>;
    onPointerLeave?: Handler<PointerEvent<HTMLElement>>;
    onPointerDown?: Handler<PointerEvent<HTMLElement>>;
    onFocus?: Handler<FocusEvent<HTMLElement>>;
    onBlur?: Handler<FocusEvent<HTMLElement>>;
}

/**
 * The one way a control explains itself on hover.
 *
 * Wraps a single control. Resting the pointer on it (or reaching it with the
 * keyboard) shows the short `hint` and its `keys` in a bubble after a short
 * delay; in explain mode the bubble stays away and the app's explain panel
 * shows the fuller `explain` instead. The words are always the control's
 * accessible description, so a screen reader hears them on focus and nothing
 * lives only in a hover. Escape hides the bubble.
 *
 * The bubble itself is drawn by `HintLayer`, mounted once by the app.
 */
export function Hint({ hint, explain, keys, children, describe: describeProp = true }: HintProps) {
    const id = useId();
    const reached = useRef<HTMLElement | null>(null);
    // A control that is taken away under the pointer gets no leave: its words go with it.
    useEffect(() => () => { if (reached.current) leaveHint(reached.current); }, []);
    trackInputModality();
    if (!hint || !isValidElement<ChildProps>(children)) return children;
    const props = children.props;
    const entry: HintEntry = { hint, explain, keys };
    const description = describeHint(entry);
    // A hint that only repeats the control's name adds nothing to hear twice.
    const describe = describeProp && description !== props['aria-label'];

    const control = cloneElement(children, {
        'aria-describedby': describe
            ? [props['aria-describedby'], `${id}-hint`].filter(Boolean).join(' ')
            : props['aria-describedby'],
        onPointerEnter: (event: PointerEvent<HTMLElement>) => {
            props.onPointerEnter?.(event);
            if (event.pointerType === 'touch') return;
            reached.current = event.currentTarget;
            enterHint({ ...entry, element: event.currentTarget, via: 'pointer' });
        },
        onPointerLeave: (event: PointerEvent<HTMLElement>) => {
            props.onPointerLeave?.(event);
            leaveHint(event.currentTarget);
        },
        onPointerDown: (event: PointerEvent<HTMLElement>) => {
            props.onPointerDown?.(event);
            dismissHint();
        },
        onFocus: (event: FocusEvent<HTMLElement>) => {
            props.onFocus?.(event);
            if (!focusFromKeyboard()) return;
            reached.current = event.currentTarget;
            enterHint({ ...entry, element: event.currentTarget, via: 'focus' });
        },
        onBlur: (event: FocusEvent<HTMLElement>) => {
            props.onBlur?.(event);
            leaveHint(event.currentTarget);
        },
    });

    if (!describe) return control;
    return (
        <>
            {control}
            <span id={`${id}-hint`} hidden className="oj-hint-desc">
                {description}
            </span>
        </>
    );
}
