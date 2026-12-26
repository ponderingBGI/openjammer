import { useContext, useRef, type ReactNode } from 'react';
import { NodeFoldContext, NodeKeyedContext, useNodeRest } from './nodeRest';
import { useTells } from './useTells';

/**
 * The part of a card that shows only once the card is opened. It unfolds in
 * place. `shown` keeps it unfolded on a resting card, while what is in it is in use.
 */
export function NodeFold({ children, shown = false }: { children: ReactNode; shown?: boolean }) {
    const fold = useRef<HTMLDivElement>(null);
    const { open } = useNodeRest();
    const keyed = useContext(NodeKeyedContext);
    const parentShut = useContext(NodeFoldContext);
    const shut = parentShut || (!shown && !open && !keyed);
    useTells(fold, '.oj-node__content', 'data-folds');
    return (
        <div ref={fold} className={`oj-node__fold${shown ? ' is-shown' : ''}`}>
            <div className="oj-node__folded">
                <NodeFoldContext value={shut}>{children}</NodeFoldContext>
            </div>
        </div>
    );
}
