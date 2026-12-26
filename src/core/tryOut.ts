/**
 * An instrument that has just been chosen says how it sounds: one short note,
 * as soon as its recording is there. It is nobody's playing, so the timeline
 * does not keep it (`coreInk.ts`). While the song plays or a key is held, that
 * is what it is heard by.
 */

import { useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { pressKey, releaseKey, useCoreKeys } from './coreKeys';
import { CORE_KIND_KEY } from './nodeKeys';
import type { Choice } from './recorded';
import { triedKey } from './triedKey';
import { onceHere, soundComing, useSoundsComing } from './web/soundsComing';

const LASTS_MS = 420;
const VELOCITY = 0.7;

let trying: string | null = null;
let callOff = () => {};

/** Whether the note this node sounds now is only to hear it. */
export const isTriedOut = (nodeId: string): boolean => trying === nodeId;

/** Let `nodeId` sound as the `choice` it has become. The last one chosen is heard: one still on its way is not. */
export function tryOut(nodeId: string, choice: Choice): void {
    callOff();
    const sound = () => {
        if (useArrangementStore.getState().isPlaying || Object.keys(useCoreKeys.getState().down).length) return;
        const key = triedKey(choice);
        trying = nodeId;
        pressKey(nodeId, key, VELOCITY);
        trying = null;
        const ends = setTimeout(() => callOff(), LASTS_MS);
        callOff = () => {
            clearTimeout(ends);
            releaseKey(nodeId, key);
            callOff = () => {};
        };
    };
    // A SoundFont keeps its kind whatever it plays.
    const kind = String(useGraphStore.getState().nodes.get(nodeId)?.data[CORE_KIND_KEY]);
    if (!soundComing(useSoundsComing.getState(), kind)) return sound();
    callOff = onceHere(kind, sound);
}
