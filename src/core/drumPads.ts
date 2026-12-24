/**
 * The pads of a controller play the drums while its keys play the instrument
 * in hand. A `midi.in` gives what comes on the drum channel on `pads` as long
 * as a cable is there, else with the keys: so the cable is all there is to it.
 */

import { faceFor, useDevices } from '../midi/deviceStore';
import { readMap } from '../midi/controls';
import { DRUM_CHANNEL, hasDrumPads, readSource } from '../midi/devices';
import type { useGraphStore } from '../store/graphStore';
import { throughTrack } from './backstage';
import { PLAYED_BY_HAND } from './liveFaces';
import { only } from './passes';
import type { CoreModel } from './projection';
import { parseConst } from './protocol';

export const PADS = 'pads';

const padsFree = (model: Pick<CoreModel, 'patch'>, id: string) => ![...model.patch.wires.values()].includes(`${id}.${PADS}`);

/** Whether `id` is a controller with drum pads, as far as it is known, and they have no drums of their own. */
export function freePads(model: Pick<CoreModel, 'patch'>, id: string): boolean {
    const node = model.patch.nodes.get(id);
    const written = node?.kind === 'midi.in' && node.sets.get('name');
    const name = written ? parseConst(written) : undefined;
    return name?.type === 'text' && padsFree(model, id) && hasDrumPads(faceFor(useDevices.getState(), name.value)?.controls ?? []);
}

/** The one controller whose pads have no drums yet. */
export const controllerWithPads = (model: Pick<CoreModel, 'patch'>): string | undefined => only([...model.patch.nodes.keys()].filter((id) => freePads(model, id)));

/** Whether the drum pad that sends `key` on the controller `id` is wired to something of its own, such as the button that records: then it plays no note. */
export function padHasJob({ nodes, connections }: Pick<ReturnType<typeof useGraphStore.getState>, 'nodes' | 'connections'>, id: string, key: number): boolean {
    const map = (nodes.get(id)?.data as Record<string, unknown> | undefined)?.map;
    if (typeof map !== 'string') return false;
    const taken = new Set([...connections.values()].flatMap((wire) => (wire.sourceNodeId === id ? [wire.sourcePortId] : [])));
    return [...readMap(map)].some(([output, { source }]) => {
        const pad = taken.has(output) ? readSource(source) : null;
        return pad?.what === 'note' && (!pad.channel || pad.channel === DRUM_CHANNEL) && [pad.number, pad.or].includes(key);
    });
}

/** The cable from the pads of `id` to the one drum kit nothing plays. */
export function padLines(model: Pick<CoreModel, 'patch'>, id: string): string[] {
    if (!padsFree(model, id)) return [];
    const { nodes, wires } = model.patch;
    const into = only([...nodes].filter(([, { kind }]) => PLAYED_BY_HAND.has(kind)).map(([kit]) => throughTrack(model.patch, `${kit}.notes`)).filter((to) => !wires.has(to)));
    return into ? [`wire ${id}.${PADS} -> ${into}`] : [];
}
