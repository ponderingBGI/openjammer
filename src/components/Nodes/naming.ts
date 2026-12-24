import { create } from 'zustand';

/** The card (`CardTitle.tsx`) or the track (`TrackHeader.tsx`) whose name is in the hand. */
export const useNaming = create<{ nodeId: string | null; trackId: string | null }>(() => ({ nodeId: null, trackId: null }));

/** Put the hand in the name of the card `nodeId`, or take it out. */
export const nameCard = (nodeId: string | null): void => useNaming.setState({ nodeId });
/** The same of the track `trackId`. */
export const nameTrack = (trackId: string | null): void => useNaming.setState({ trackId });
