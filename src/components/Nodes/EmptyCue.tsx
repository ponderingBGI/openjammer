import { useRef, type ReactNode } from 'react';
import { Hint, type HintEntry } from '@openjammer/oj-ui';
import { useFocusWithinHint } from '../../hooks/useFocusWithinHint';
import './EmptyCue.css';

const parentOf = (cue: HTMLElement) => cue.parentElement;
const nowhere = () => null;

/**
 * What an empty card says: a glyph and two words, with the sentence one hover
 * away (and in the page for a screen reader). Faults and confirmations are
 * not empty states and never use this: they stay said in full.
 *
 * `withControl` is for a cue that sits beside the control it is about (a deck's
 * song that is not here): keyboard focus on that control says the sentence,
 * as hovering the cue does.
 */
export function EmptyCue({ glyph, children, words, className, withControl = false }: { glyph: ReactNode; children: ReactNode; words: HintEntry; className?: string; withControl?: boolean }) {
    const ref = useRef<HTMLParagraphElement>(null);
    useFocusWithinHint(ref, words, withControl ? parentOf : nowhere);
    return (
        <Hint {...words} describe={false}>
            <p ref={ref} className={['oj-empty-cue', className].filter(Boolean).join(' ')}>
                <span className="oj-empty-cue__glyph" aria-hidden="true">{glyph}</span>
                {children}
                {words.explain && <span className="sr-only">{` ${words.explain}`}</span>}
            </p>
        </Hint>
    );
}
