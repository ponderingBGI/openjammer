import { createContext, useContext } from 'react';

/**
 * A card at rest shows what it is for: its name, its face, and one socket for
 * each place a cable goes. Opened, it shows everything it has. The canvas says
 * which it is and which sockets wait; a card nobody says anything about is open.
 */
export interface NodeRest {
    open: boolean;
    /** It was gone into: it spreads out sideways. */
    room?: boolean;
    /** Whether this socket waits until the card is opened. */
    tucked?: (portId: string) => boolean;
    /** The socket where the cable of several wires that this one is part of goes into the card. */
    goesIn?: (portId: string) => string | undefined;
    /** Whether a socket that waits comes out now, for the cable held over the card. */
    offered?: (portId: string) => boolean;
    /** Whether the cable in the hand would go in here if it were let go now. */
    aimed?: (portId: string) => boolean;
}

export const NodeRestContext = createContext<NodeRest>({ open: true });

export const useNodeRest = (): NodeRest => useContext(NodeRestContext);

/** Whether keyboard focus inside a card holds its folds open. */
export const NodeKeyedContext = createContext(false);

/** Whether the enclosing NodeFold is closed (invisible on a resting card). */
export const NodeFoldContext = createContext(false);

/** True when inside a closed NodeFold so live subscriptions can rest until opened. */
export const useFoldShut = (): boolean => useContext(NodeFoldContext);
