/** A part of the line of a dial: taken with a stretch of time, and put in the place of another. */

import { evaluateAutomation } from './automation';
import type { AutomationLane, AutomationPoint } from './types';
import type { Verb } from './verbs';

const valueOf = (lane: AutomationLane) => (tick: number) => evaluateAutomation(lane.points, tick, lane.interp)!;

/** The line from `from` to `to`, by its points: with one at either end, so it goes the same way wherever it is put. */
export function partOfLine(lane: AutomationLane, from: number, to: number): AutomationPoint[] {
    if (!lane.points.length) return [];
    const value = valueOf(lane);
    const within = lane.points.filter(({ tick }) => tick >= from && tick < to);
    const start = within[0]?.tick === from ? [] : [{ tick: from, value: value(from) }];
    const end = lane.interp !== 'Linear' || to - 1 <= (within.at(-1)?.tick ?? from) ? [] : [{ tick: to - 1, value: value(to - 1) }];
    return [...start, ...within, ...end];
}

/** Put `part` in the place of the line from `from` to `to`, or nothing: then it goes straight across. Before and behind it goes as it did. */
export function replaceInLine(lane: AutomationLane, from: number, to: number, part: readonly AutomationPoint[] = []): Verb[] {
    const laneId = lane.id;
    const within = lane.points.filter(({ tick }) => tick >= from && tick < to);
    if (!laneId || (!part.length && !within.length)) return [];
    const put = (point: AutomationPoint): Verb => ({ kind: 'setAutomationPoint', laneId, point });
    const verbs: Verb[] = within.map(({ tick }) => ({ kind: 'removeAutomationPoint', laneId, tick }));
    if (lane.points.length) {
        const value = valueOf(lane);
        const has = (tick: number) => lane.points.some((point) => point.tick === tick);
        const slopes = lane.interp === 'Linear';
        if (slopes && !part.length) verbs.push(put({ tick: from, value: value(from) }));
        if (slopes && part.length && from > 0 && !has(from - 1) && part[0]!.value !== value(from - 1)) verbs.push(put({ tick: from - 1, value: value(from - 1) }));
        const left = part.at(-1)?.value ?? (slopes ? undefined : lane.points.filter(({ tick }) => tick < from).at(-1)?.value);
        if (!has(to) && left !== value(to)) verbs.push(put({ tick: to, value: value(to) }));
    }
    return [...verbs, ...part.map(put)];
}
