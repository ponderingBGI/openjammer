/** The synthesizers and drum machines a `midi.out` can play: the outputs of this computer, by the names of their ports. */

import { useMemo } from 'react';
import { deviceOf, keptName } from '../midi/devices';
import { useDevices } from '../midi/deviceStore';
import { machineName, useCoreClock, type Machine } from './coreClock';

/** The kind that plays them. */
export const MACHINE = 'midi.out';

/** The ports that play: on the desktop the engine names them, in a page the browser does. Those that lead to nothing are left out. */
const playable = (machines: readonly Machine[], outputs: readonly string[]) =>
    [...machines.flatMap(({ port, follows }) => (follows === 'no' ? [] : [port])), ...outputs].filter((port) => machineName({ port, leads: 'no', follows: 'off', waits: false }) !== null);

/** Every machine that is plugged in. */
export function usePlayable(): readonly string[] {
    const machines = useCoreClock((state) => state.machines);
    const outputs = useDevices((state) => state.outputs);
    return useMemo(() => playable(machines, outputs), [machines, outputs]);
}

/** The one a new node plays: the only one there is, beside the controllers that are played here. */
export function machineMeant(): string | undefined {
    const { library, outputs } = useDevices.getState();
    const [one, ...more] = playable(useCoreClock.getState().machines, outputs).filter((port) => !deviceOf(library, port));
    return one !== undefined && !more.length ? keptName(one) : undefined;
}
