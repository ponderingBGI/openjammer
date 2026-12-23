/** Which end of which fader (`ctl.morph`) listens to the dials being turned: one at a time, and none after a reload. */

import { create } from 'zustand';
import type { Listening } from './morph';

/** `node` is the fader's store id. */
export const useListening = create<{ listening: Listening | null }>(() => ({ listening: null }));

export const listenWith = (listening: Listening | null): void => useListening.setState({ listening });
