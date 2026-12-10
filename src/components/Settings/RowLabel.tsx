import type { ReactNode } from 'react';
import { Hint, type HintEntry } from '@openjammer/oj-ui';

/**
 * A settings row's label that explains itself on hover and in explain mode
 * instead of under it. The explanation stays in the page for a screen reader,
 * out of sight. A row whose words WARN keeps them visible; it does not use this.
 */
export function RowLabel({ children, words }: { children: ReactNode; words: HintEntry }) {
    return (
        <>
            <Hint {...words} describe={false}>
                <span className="oj-set-row__label is-hinted">{children}</span>
            </Hint>
            {words.explain && <span className="sr-only">{words.explain}</span>}
        </>
    );
}
