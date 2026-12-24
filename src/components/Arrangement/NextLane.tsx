/**
 * The place under the last lane. It is bare until a hand comes there; then the
 * next lane shows, with a plus at its front. Pressed, the shelf opens over it:
 * what is taken from it is on the canvas and has this lane, since a track is
 * what something plays. A double click or the right button anywhere below does
 * the same.
 */

import { Hint, IconPlus } from '@openjammer/oj-ui';
import { LANE_HEIGHT } from '../../store/trackLaneViewStore';
import { HINTS } from '../../hints';
import { openAsk } from '../Ask/openAsk';

/** Ask over this place what is to be played next. */
const askForLane = ({ clientX, clientY }: { clientX: number; clientY: number }) => openAsk({ over: { x: clientX, y: clientY }, track: true });

/** On the ground below the lanes: neither a lane nor the ruler is under this place. */
export function onOpenGround(under: Element | null): boolean {
    return Boolean(under?.closest('.arrangement-timeline-content') && !under.closest('.arrangement-track, .arrangement-ruler-shell, .song-strip'));
}

/** Ask what to play next, where there is no lane under the hand. False where there is one. */
export function askOnOpenGround(at: { clientX: number; clientY: number }): boolean {
    if (!onOpenGround(document.elementFromPoint(at.clientX, at.clientY))) return false;
    askForLane(at);
    return true;
}

export function NextLane({ top }: { top: number }) {
    return (
        <div className="arrangement-next-lane" style={{ top, height: LANE_HEIGHT }}>
            <Hint {...HINTS.arrangementNextLane}>
                <button type="button" className="arrangement-next-lane__add" aria-label="Add a track" onClick={(event) => {
                    const { left, top: y, height } = event.currentTarget.getBoundingClientRect();
                    askForLane(event.detail ? event : { clientX: left, clientY: y + height / 2 });
                }}><IconPlus size={18} /></button>
            </Hint>
        </div>
    );
}
