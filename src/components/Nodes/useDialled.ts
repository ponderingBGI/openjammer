import { heldBy, turnedBy } from '../../core/coreDevices';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useSeenValue } from '../../core/useCoreValue';
import { isMoving, swayOf } from '../../core/nodeKeys';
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
 * What an input holds now and who turns it: `wired` is the output wired to it,
 * `value` what it holds of its own. `turn` turns what drives it, where that can be
 * turned: the control of a device, or the song (`song/turns.ts`). Where both do, the
 * song has it but while a hand is on the control. One that a fader between two moods
 * holds is the hand's as if nothing were wired: setting it sets the fader's end. So is
 * one that something moves around where it is (`ctl.sway`) and no cable turns: `value` is
 * where that is, without the movement.
 */
export function useDialled(node: string, port: string | undefined, wired: string | undefined, value: number, shut = false): Held & { turn: ((value: number) => void) | null } {
    const moving = useGraphStore((state) => Boolean(port && isMoving(swayOf(state.nodes.get(node)?.data, port), wired)));
    const from = moving ? undefined : wired;
    const binding = useCoreRuntime((state) => state.binding);
    const by = binding && from ? turnedBy(binding, node, from) : null;
    const held = binding && from ? heldBy(binding, node, from) : null;
    const given = Number(useSeenValue(by?.from ?? held ?? from ?? null, shut) ?? NaN);
    const ref = !shut && port && (!from || by) ? `${node}.${port}` : null;
    const sung = useSongValue(ref);
    if (ref && sung !== undefined) return { value: sung, driven: false, turn: by?.turn ?? ((next) => void turnInSong(ref, next)) };
    return { value: Number.isFinite(given) ? given : value, driven: Boolean(from) && !by && !held, turn: by?.turn ?? null };
}
