import type { ReactNode } from 'react';

/** The part of a card that shows only once the card is opened. It unfolds in place. */
export function NodeFold({ children }: { children: ReactNode }) {
    return (
        <div className="oj-node__fold">
            <div className="oj-node__folded">{children}</div>
        </div>
    );
}
