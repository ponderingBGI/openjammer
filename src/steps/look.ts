/**
 * Looking at another moment of the project: the canvas and the timeline show
 * it at once, at its full size, and nothing else happens. The engine is told
 * nothing, what sounds goes on, and the project is as it was once the hand
 * lets go.
 */

import { create } from 'zustand';
import type { Arrangement } from '../song/types';
import { useGraphStore } from '../store/graphStore';
import type { State } from './state';

export interface Looked {
    /** After which step. */
    at: number;
    state: State;
    song: Arrangement;
}

export const useLook = create<{ looked: Looked | null }>(() => ({ looked: null }));

export const isLooking = (): boolean => useLook.getState().looked !== null;
export const lookAt = (looked: Looked | null): void => {
    if (looked !== useLook.getState().looked) useLook.setState({ looked });
};

type Graph = Pick<ReturnType<typeof useGraphStore.getState>, 'nodes' | 'connections'>;
/** What the canvas would show now, while another moment is drawn on it; null when it shows that. */
const useToday = create<{ graph: Graph | null }>(() => ({ graph: null }));

export const keepToday = (graph: Graph | null): void => useToday.setState({ graph });
/** The canvas as it is today, whatever is looked at: what is played goes by its cables. */
export const graphToday = (): Graph => useToday.getState().graph ?? useGraphStore.getState();
/** Be told when that is another. */
export function followToday(tell: () => void): () => void {
    let was = graphToday();
    const look = () => {
        const is = graphToday();
        if (is.nodes === was.nodes && is.connections === was.connections) return;
        was = is;
        tell();
    };
    const offs = [useGraphStore.subscribe(look), useToday.subscribe(look)];
    return () => offs.forEach((off) => off());
}
