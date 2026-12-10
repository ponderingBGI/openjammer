import { useRef, type ReactNode } from 'react';
import { Hint, type HintEntry } from '@openjammer/oj-ui';
import { useFocusWithinHint } from '../../hooks/useFocusWithinHint';

/**
 * A settings row's label that explains itself on hover and in explain mode
 * instead of under it. Keyboard focus on the row's control says the same
 * words, so the label needs no tab stop of its own. The explanation stays in
 * the page for a screen reader, out of sight, and is read once. A row whose
 * words WARN keeps them visible; it does not use this.
 */
export function RowLabel({ children, words }: { children: ReactNode; words: HintEntry }) {
    const ref = useRef<HTMLSpanElement>(null);
    useFocusWithinHint(ref, words);
    return (
        <>
            <Hint {...words} describe={false}>
                <span ref={ref} className="oj-set-row__label is-hinted">{children}</span>
            </Hint>
            {words.explain && <span className="sr-only">{words.explain}</span>}
        </>
    );
}
