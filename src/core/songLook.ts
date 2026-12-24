/**
 * A look at a song that no project keeps, for the shelf: the page's engine
 * says what it finds in it, as it does for a player's (`web/webWaves.ts`).
 * None where the engine is not in the page.
 */

import type { FoundSong } from './coreSongs';

type Look = (bytes: Uint8Array) => Promise<FoundSong | null>;

let look: Look | null = null;
export const setSongLook = (by: Look | null): void => { look = by; };
export const songLook = (): Look | null => look;
