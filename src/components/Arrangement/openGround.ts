/** The ground under the lanes, where the next track is asked for. */

import { openAsk } from '../Ask/openAsk';

/** Ask over this place what is to be played next. */
export const askForLane = ({ clientX, clientY }: { clientX: number; clientY: number }) => openAsk({ over: { x: clientX, y: clientY }, track: true });

/** On the ground below the lanes: neither a lane nor the ruler is under this place. */
function onOpenGround(under: Element | null): boolean {
    return Boolean(under?.closest('.arrangement-timeline-content') && !under.closest('.arrangement-track, .arrangement-ruler-shell, .song-strip'));
}

/** Ask what to play next, where there is no lane under the hand. False where there is one. */
export function askOnOpenGround(at: { clientX: number; clientY: number }): boolean {
    if (!onOpenGround(document.elementFromPoint(at.clientX, at.clientY))) return false;
    askForLane(at);
    return true;
}
