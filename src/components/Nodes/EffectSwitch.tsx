/**
 * An effect taken out of the sound and put back in, by a button on its card, a
 * key (`0`), or whatever a dial can be given: a pad, a line in the song. The
 * engine does it without a click, and what still rings in it rings out.
 */

import { IconButton, IconPower } from '@openjammer/oj-ui';
import type { GraphNode } from '../../engine/types';
import { CORE_DRIVEN_KEY } from '../../core/nodeKeys';
import { SWITCH } from '../../core/passes';
import { HINTS } from '../../hints';
import { clipsThrough } from '../../song/through';
import { useArrangementStore } from '../../store/arrangementStore';
import { isOn, switchEffects } from './switchEffects';
import { nodeName } from '../../engine/registry';
import { PortDial } from './PortDial';
import './EffectSwitch.css';

export function EffectSwitch({ node }: { node: GraphNode }) {
    const from = ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] as Record<string, string> | undefined)?.[SWITCH];
    const onClips = useArrangementStore((state) => clipsThrough(state.arrangement, node.id).length > 0);
    return <PortDial node={node.id} port={SWITCH} from={from} value={isOn(node) ? 1 : 0}>{({ value, driven, socket }, turn) => {
        const on = value >= 0.5;
        return <>{socket}<IconButton
            className="effect-switch"
            variant="node"
            label={`${nodeName(node)} on`}
            hint={onClips && !on ? HINTS.effectOnClips : HINTS.effectSwitch}
            // Off, but for the clips that go through it.
            aria-pressed={on || (onClips && 'mixed')}
            disabled={driven}
            onMouseDown={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onClick={() => (turn ? turn(on ? 0 : 1) : switchEffects([node.id]))}
            icon={<IconPower size={14} />}
        /></>;
    }}</PortDial>;
}
