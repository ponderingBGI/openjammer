import { create } from 'zustand';

/** The card whose name is in the hand (`CardTitle.tsx`). */
export const useNaming = create<{ nodeId: string | null }>(() => ({ nodeId: null }));

/** Put the hand in the name of the card `nodeId`, or take it out. */
export const nameCard = (nodeId: string | null): void => useNaming.setState({ nodeId });
