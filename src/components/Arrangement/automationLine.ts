/** The line of automation below a track: how tall it is, and where on it a place of its dial (0 to 1) lies. */

import { goesInSteps, outputStageRefs, placeOnDial, type AddressableParam } from '../../song/automation';
import type { ArrangementTrack, AutomationPoint } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';

export const AUTOMATION_LANE_HEIGHT = 96;
const EDGE = 10;
const HEIGHT = AUTOMATION_LANE_HEIGHT - 2 * EDGE;

export const yOnLine = (place: number) => EDGE + (1 - place) * HEIGHT;
export const placeAtY = (y: number) => Math.max(0, Math.min(1, 1 - (y - EDGE) / HEIGHT));

/** Less than this of the paper's height off, a line is where it should be. */
const NEAR = 0.005;

/**
 * Where a dial that glides from `a` to `b` is on the way. The song goes evenly by
 * the value; a dial turned by its ratios (a frequency) is then not on a straight
 * line, and is drawn where it is heard.
 */
export function glide(param: AddressableParam, a: AutomationPoint, b: AutomationPoint, deep = 0): AutomationPoint[] {
    const middle = { tick: (a.tick + b.tick) / 2, value: (a.value + b.value) / 2 };
    const straight = (placeOnDial(param, a.value) + placeOnDial(param, b.value)) / 2;
    if (deep > 7 || Math.abs(placeOnDial(param, middle.value) - straight) < NEAR) return [b];
    return [...glide(param, a, middle, deep + 1), ...glide(param, middle, b, deep + 1)];
}

/** Show the line of a dial below its track: the one it has, or a new one with nothing on it. */
export function showLine(track: ArrangementTrack, param: AddressableParam | undefined): void {
    const trackId = track.id ?? track.ref;
    const { ref, id } = param ?? { ref: outputStageRefs(track).gain, id: 0 };
    const store = useArrangementStore.getState();
    const lanes = track.automation ?? [];
    let laneId = lanes.find((lane) => lane.ref === ref && lane.param === id)?.id;
    if (!laneId) {
        laneId = store.mintId('lane');
        store.apply({ kind: 'addAutomationLane', trackId, index: lanes.length, lane: { id: laneId, ref, param: id, points: [], ...(param && goesInSteps(param) ? {} : { interp: 'Linear' as const }) } });
    }
    useTrackLaneViewStore.getState().showAutomationLane(trackId, laneId);
}
