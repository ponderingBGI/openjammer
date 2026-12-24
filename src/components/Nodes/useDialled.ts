import { heldBy, turnedBy } from '../../core/coreDevices';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useCoreValue } from '../../core/useCoreValue';
import { swayOf } from '../../core/nodeKeys';
import { turnInSong } from '../../song/turns';
import { useGraphStore } from '../../store/graphStore';
import { useSongValue } from './useSongValue';

/** What an input holds now. */
export interface Held {
    value: number;
    /** A cable turns it, not a hand. */
    driven: boolean;
}

/**
 * What an input holds now and who turns it: `from` is the output wired to it,
 * `value` what it holds of its own. `turn` turns what drives it, where that can be
 * turned: the control of a device, or the song (`song/turns.ts`). Where both do, the
 * song has it but while a hand is on the control. One that a fader between two moods
 * holds is the hand's as if nothing were wired: setting it sets the fader's end. So is
 * one that something moves around where it is (`ctl.sway`): `value` is where that is.
 */
export function useDialled(node: string, port: string | undefined, from: string | undefined, value: number): Held & { turn: ((value: number) => void) | null } {
    const binding = useCoreRuntime((state) => state.binding);
    const by = binding && from ? turnedBy(binding, node, from) : null;
    const held = binding && from ? heldBy(binding, node, from) : null;
    const swayed = useGraphStore((state) => Boolean(port && from && swayOf(state.nodes.get(node)?.data, port)));
    const given = Number(useCoreValue(swayed ? null : by?.from ?? held ?? from ?? null) ?? NaN);
    const ref = port && (!from || by || swayed) ? `${node}.${port}` : null;
    const sung = useSongValue(ref);
    if (ref && sung !== undefined) return { value: sung, driven: false, turn: by?.turn ?? ((next) => void turnInSong(ref, next)) };
    return { value: Number.isFinite(given) ? given : value, driven: Boolean(from) && !by && !held && !swayed, turn: by?.turn ?? null };
}
