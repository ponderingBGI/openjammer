/** The synthesizers and drum machines a `midi.out` can play: the outputs of this computer, by the names of their ports. */

import { useMemo } from 'react';
import { deviceOf, keptName } from '../midi/devices';
import { useDevices } from '../midi/deviceStore';
import { machineName, useCoreClock, type Machine } from './coreClock';

/** The kind that plays them. */
export const MACHINE = 'midi.out';

const playable = (machines: readonly Machine[]) => machines.filter((machine) => machine.follows !== 'no' && machineName({ ...machine, leads: 'no', follows: 'off' }) !== null).map(({ port }) => port);

/** Every machine that is plugged in. */
export function usePlayable(): readonly string[] {
    const machines = useCoreClock((state) => state.machines);
    return useMemo(() => playable(machines), [machines]);
}

/** The one a new node plays: the only one there is, beside the controllers that are played here. */
export function machineMeant(): string | undefined {
    const { library } = useDevices.getState();
    const [one, ...more] = playable(useCoreClock.getState().machines).filter((port) => !deviceOf(library, port));
    return one !== undefined && !more.length ? keptName(one) : undefined;
}
