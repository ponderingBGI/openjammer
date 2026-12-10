import type { ReactNode } from 'react';
import { Hint, type HintEntry } from '@openjammer/oj-ui';
import './EmptyCue.css';

/**
 * What an empty card says: a glyph and two words, with the sentence one hover
 * away (and in the page for a screen reader). Faults and confirmations are
 * not empty states and never use this: they stay said in full.
 */
export function EmptyCue({ glyph, children, words, className }: { glyph: string; children: ReactNode; words: HintEntry; className?: string }) {
    return (
        <Hint {...words} describe={false}>
            <p className={['oj-empty-cue', className].filter(Boolean).join(' ')}>
                <span className="oj-empty-cue__glyph" aria-hidden="true">{glyph}</span>
                {children}
                {words.explain && <span className="sr-only">{` ${words.explain}`}</span>}
            </p>
        </Hint>
    );
}
