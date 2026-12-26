/**
 * Looking at another moment of the project: the canvas and the timeline show
 * it at once, at its full size, and nothing else happens. The engine is told
 * nothing, what sounds goes on, and the project is as it was once the hand
 * lets go. A leaf, so that the canvas and the timeline have it at once.
 */

import { create } from 'zustand';
import type { Arrangement } from '../song/types';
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
