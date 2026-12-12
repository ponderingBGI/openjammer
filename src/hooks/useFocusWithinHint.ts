import { useEffect, type RefObject } from 'react';
import { enterHint, focusFromKeyboard, leaveHint, trackInputModality, type HintEntry } from '@openjammer/oj-ui';

/**
 * Says a label's hint when keyboard focus lands anywhere in its area: a
 * settings row's control, the button beside an empty card's cue.
 *
 * A label is not a tab stop, so its own `Hint` never hears focus. This puts
 * the same words on the focused control instead (the bubble sits under it,
 * and explain mode shows them), without making the label focusable. It adds
 * no ARIA: the words are in the page for a screen reader already, so they
 * are not read twice. A control with a hint of its own still wins, because
 * its hint is entered after this one.
 *
 * @param ref - the label; its area is found from it.
 * @param words - what to say; nothing is said without a hint.
 * @param area - the element whose focus counts, from the label (default: its row).
 */
export function useFocusWithinHint(
    ref: RefObject<HTMLElement | null>,
    words: HintEntry | null | undefined,
    area: (label: HTMLElement) => HTMLElement | null = (label) => label.closest<HTMLElement>('.oj-set-row'),
): void {
    const hint = words?.hint;
    const explain = words?.explain;
    const keys = words?.keys;
    useEffect(() => {
        const label = ref.current;
        const region = label ? area(label) : null;
        if (!region || !hint) return undefined;
        trackInputModality();
        const onIn = (event: FocusEvent) => {
            const control = event.target;
            if (!(control instanceof HTMLElement) || !focusFromKeyboard()) return;
            enterHint({ hint, explain, keys, element: control, via: 'focus' });
        };
        const onOut = (event: FocusEvent) => {
            if (event.target instanceof HTMLElement) leaveHint(event.target);
        };
        region.addEventListener('focusin', onIn);
        region.addEventListener('focusout', onOut);
        return () => {
            region.removeEventListener('focusin', onIn);
            region.removeEventListener('focusout', onOut);
        };
        // `area` is a lookup, not state: the label's place decides it.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [ref, hint, explain, keys]);
}
