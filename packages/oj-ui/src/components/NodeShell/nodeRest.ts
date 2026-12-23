import { createContext, useContext } from 'react';

/**
 * A card at rest shows what it is for: its name, its face, and one socket for
 * each place a cable goes. Opened, it shows everything it has. The canvas says
 * which it is and which sockets wait; a card nobody says anything about is open.
 */
export interface NodeRest {
    open: boolean;
    /** Whether this socket waits until the card is opened. */
    tucked?: (portId: string) => boolean;
    /** The socket where the cable of several wires that this one is part of goes into the card. */
    goesIn?: (portId: string) => string | undefined;
}

export const NodeRestContext = createContext<NodeRest>({ open: true });

export const useNodeRest = (): NodeRest => useContext(NodeRestContext);
