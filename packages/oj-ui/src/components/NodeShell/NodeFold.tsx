import type { ReactNode } from 'react';

/**
 * The part of a card that shows only once the card is opened. It unfolds in
 * place. `shown` keeps it unfolded on a resting card, while what is in it is in use.
 */
export function NodeFold({ children, shown = false }: { children: ReactNode; shown?: boolean }) {
    return (
        <div className={`oj-node__fold${shown ? ' is-shown' : ''}`}>
            <div className="oj-node__folded">{children}</div>
        </div>
    );
}
