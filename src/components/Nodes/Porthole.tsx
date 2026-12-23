/** The window on a group's card: its inside, small, and the way in. */

import { useMemo } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { useGraphStore } from '../../store/graphStore';
import { miniature, WINDOW } from '../Canvas/miniature';

interface PortholeProps {
    nodeId: string;
    name: string;
    onEnter: (event: React.MouseEvent) => void;
}

export function Porthole({ nodeId, name, onEnter }: PortholeProps) {
    const nodes = useGraphStore((s) => s.nodes);
    const connections = useGraphStore((s) => s.connections);
    const inside = useMemo(() => {
        const store = useGraphStore.getState();
        return miniature(store.getNodesAtLevel(nodeId), store.getConnectionsAtLevel(nodeId));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- the store is read by its own level queries; the maps say when
    }, [nodeId, nodes, connections]);

    return (
        <Hint {...HINTS.goInside}>
            <button
                type="button"
                className="porthole"
                aria-label={`Go inside ${name}`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={onEnter}
            >
                <svg className="porthole__inside" width={WINDOW.width} height={WINDOW.height} viewBox={`0 0 ${WINDOW.width} ${WINDOW.height}`} aria-hidden="true" focusable="false">
                    {inside?.cables.map((cable) => (
                        <path key={cable.id} className={`porthole__cable${cable.audio ? ' is-audio' : ''}`} d={cable.path} />
                    ))}
                    {inside?.cards.map((card) => (
                        <rect key={card.id} className="porthole__card" x={card.x} y={card.y} width={card.width} height={card.height} rx={Math.min(3, card.height / 4)} />
                    ))}
                </svg>
            </button>
        </Hint>
    );
}
