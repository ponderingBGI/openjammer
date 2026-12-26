/**
 * The pads of a controller play the drums while its keys play the instrument
 * in hand. A `midi.in` gives what comes on the drum channel on `pads` as long
 * as a cable is there, else with the keys: so the cable is all there is to it.
 */

import { faceFor, heldButton, heldDial, useDevices } from '../midi/deviceStore';
import { readDoes } from '../midi/does';
import { readMap } from '../midi/controls';
import { DRUM_CHANNEL, hasDrumPads, isDrums, readSource, type Control } from '../midi/devices';
import { graphToday } from '../steps/look';
import { useGraphStore } from '../store/graphStore';
import { throughTrack } from './backstage';
import type { CoreSession } from './CoreSession';
import { isOnOff } from './flips';
import { PADS } from './kindPorts';
import { PLAYED_BY_HAND } from './liveFaces';
import { CORE_KIND_KEY } from './nodeKeys';
import { only } from './passes';
import type { CoreModel } from './projection';
import { parseConst } from './protocol';

const padsFree = (model: Pick<CoreModel, 'patch'>, id: string) => ![...model.patch.wires.values()].includes(`${id}.${PADS}`);

/** The controls of the device a `midi.in` names, as far as they are known. */
function controlsAt(model: Pick<CoreModel, 'patch'>, id: string): readonly Control[] {
    const node = model.patch.nodes.get(id);
    const written = node?.kind === 'midi.in' && node.sets.get('name');
    const name = written ? parseConst(written) : undefined;
    return (name?.type === 'text' && faceFor(useDevices.getState(), name.value)?.controls) || [];
}

/** Whether `id` is a controller with drum pads, as far as it is known, and they have no drums of their own. */
export const freePads = (model: Pick<CoreModel, 'patch'>, id: string): boolean => padsFree(model, id) && hasDrumPads(controlsAt(model, id));

/** Whether `id` is electronic drums that play drums. */
export const hearsDrums = (model: Pick<CoreModel, 'patch'>, id: string): boolean => !padsFree(model, id) && isDrums(controlsAt(model, id));

/** The one controller whose pads have no drums yet. */
export const controllerWithPads = (model: Pick<CoreModel, 'patch'>): string | undefined => only([...model.patch.nodes.keys()].filter((id) => freePads(model, id)));

/** Whether the pad that sends `key` on the controller `id` is wired to something of its own, such as the button that records, or presses one on the screen (`midi/does.ts`): then it plays no note. */
export function padHasJob({ nodes, connections }: Pick<ReturnType<typeof useGraphStore.getState>, 'nodes' | 'connections'>, id: string, key: number, channel: number): boolean {
    const { map = '', does = '' } = (nodes.get(id)?.data ?? {}) as { map?: string; does?: string };
    const taken = new Set([...connections.values()].flatMap((wire) => (wire.sourceNodeId === id ? [wire.sourcePortId] : [])));
    // A key wired to a dial still plays; one that presses a button does not.
    const jobs = channel === DRUM_CHANNEL ? [...readMap(map)].flatMap(([output, { source }]) => (taken.has(output) ? [source] : [])) : [];
    return [...jobs, ...readDoes(does).values()].some((source) => {
        const pad = readSource(source);
        return pad?.what === 'note' && (!pad.channel || pad.channel === channel) && [pad.number, pad.or].includes(key);
    });
}

/** Whether a pad that is hit now is being put on what the pointer holds, a button or a switch: that is no playing. */
export function padIsJoining(session: Pick<CoreSession, 'kinds'>): boolean {
    const dial = heldDial();
    const kind = dial && session.kinds.get(String(graphToday().nodes.get(dial.node)?.data[CORE_KIND_KEY]));
    const input = kind?.in.find(({ name }) => name === dial?.port);
    return heldButton() !== null || (input !== undefined && isOnOff(input));
}

/** The cable from the pads of `id` to the one drum kit nothing plays. */
export function padLines(model: Pick<CoreModel, 'patch'>, id: string): string[] {
    if (!padsFree(model, id)) return [];
    const { nodes, wires } = model.patch;
    const into = only([...nodes].filter(([, { kind }]) => PLAYED_BY_HAND.has(kind)).map(([kit]) => throughTrack(model.patch, `${kit}.notes`)).filter((to) => !wires.has(to)));
    return into ? [`wire ${id}.${PADS} -> ${into}`] : [];
}
