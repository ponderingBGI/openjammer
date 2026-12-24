/**
 * The place under the last lane. It is bare until a hand comes there; then the
 * next lane shows, with a plus at its front. Pressed, the shelf opens over it:
 * what is taken from it is on the canvas and has this lane, since a track is
 * what something plays. A double click or the right button anywhere below does
 * the same.
 */

import { Hint, IconPlus } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { LANE_HEIGHT } from '../../store/trackLaneViewStore';
import { askForLane } from './openGround';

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
