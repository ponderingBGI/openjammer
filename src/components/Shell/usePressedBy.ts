import { useMemo } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { pressedBy, useDevices } from '../../midi/deviceStore';
import { useGraphStore } from '../../store/graphStore';

/** The pads that press the buttons on the screen, by the word for each: a button names its own beside its key. */
export function usePressedBy(): Record<string, string> {
    const devices = useDevices();
    const cards = useGraphStore(useShallow((state) => [...state.nodes.values()].flatMap(({ data }) => ('does' in data ? [data as { name?: unknown; does?: unknown }] : []))));
    return useMemo(() => pressedBy(devices, cards), [devices, cards]);
}
