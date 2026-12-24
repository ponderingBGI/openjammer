import { useEffect, useLayoutEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Kbd } from '../Kbd/Kbd';
import { dismissHint, useHintState } from './hintStore';
import './Hint.css';

/** Room kept between the bubble and the window's edge, and between it and its control. */
const EDGE = 8;
const GAP = 6;

/**
 * Draws the bubble of whichever `Hint` is showing. Mount it once, at the root.
 *
 * The bubble sits under its control (above it when there is no room below) and
 * never leaves the window. A control among others can send it off to one side
 * with `data-hint-side`. It does not take the pointer, so it never covers
 * what you were reaching for; Escape, a press or a scroll hides it.
 *
 * `keysNow` gives a shortcut as it is pressed at the moment, where that changes.
 */
export function HintLayer({ keysNow = (keys) => keys }: { keysNow?: (keys: string) => string } = {}) {
    const { target, shown, explain } = useHintState();
    const ref = useRef<HTMLDivElement>(null);
    const visible = shown && !explain && target !== null;

    // Measured, then placed, before the browser paints: written to the element, not to state.
    useLayoutEffect(() => {
        const el = ref.current;
        if (!visible || !el || !target) return;
        const anchor = target.element.getBoundingClientRect();
        const bubble = el.getBoundingClientRect();
        const width = window.innerWidth;
        const height = window.innerHeight;
        const side = target.element.dataset.hintSide;
        let left = anchor.left + anchor.width / 2 - bubble.width / 2;
        let top = anchor.bottom + GAP;
        if (side === 'left' || side === 'right') {
            left = side === 'left' ? anchor.left - GAP - bubble.width : anchor.right + GAP;
            top = anchor.top + anchor.height / 2 - bubble.height / 2;
        }
        left = Math.max(EDGE, Math.min(left, width - EDGE - bubble.width));
        if (side === 'top' || top + bubble.height > height - EDGE) top = Math.max(EDGE, anchor.top - GAP - bubble.height);
        el.style.left = `${left}px`;
        el.style.top = `${top}px`;
        el.setAttribute('data-placed', '');
    }, [visible, target]);

    useEffect(() => {
        if (!visible) return;
        const onKey = (event: KeyboardEvent) => {
            if (event.key === 'Escape') dismissHint();
        };
        const onScroll = () => dismissHint();
        document.addEventListener('keydown', onKey, true);
        window.addEventListener('wheel', onScroll, { passive: true, capture: true });
        return () => {
            document.removeEventListener('keydown', onKey, true);
            window.removeEventListener('wheel', onScroll, { capture: true });
        };
    }, [visible]);

    if (!visible || typeof document === 'undefined') return null;
    return createPortal(
        <div
            ref={ref}
            className="oj-hint"
            role="tooltip"
            // The words are the control's accessible description already.
            aria-hidden="true"
        >
            <span className="oj-hint__text">{target.hint}</span>
            {target.keys && <Kbd className="oj-hint__keys">{keysNow(target.keys)}</Kbd>}
        </div>,
        document.body,
    );
}
