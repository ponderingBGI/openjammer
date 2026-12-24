/** The face of `light.show`: the lamps as they are now, and a button for each look. */

import { Hint } from '@openjammer/oj-ui';
import type { NodeData } from '../../../engine/types';
import { CORE_DRIVEN_KEY } from '../../../core/nodeKeys';
import { HINTS } from '../../../hints';
import { useGraphStore } from '../../../store/graphStore';
import { LampRow } from '../LampRow';
import { atOnce } from '../nodeControls';
import { useSocket } from '../sockets';
import { useDialled } from '../useDialled';
import type { FaceProps } from './index';
import './light.show.css';

/** The looks in the kind's order, and the one a new card has. */
const LOOKS = ['Still', 'Breathe', 'Pulse', 'Swap', 'Chase', 'Wave'];
const FIRST = 1;

export default function LightShow({ node }: FaceProps) {
    const data = node.data as Record<string, unknown>;
    const wired = ((data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>).look;
    const look = useDialled(node.id, 'look', wired, Number(data.look ?? FIRST));
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const socket = useSocket('look');
    const now = Math.round(look.value);
    return <div className="light-show" data-core-live-panel="light.show" onMouseDown={(event) => event.stopPropagation()}>
        <LampRow from={`${node.id}.picture`} label={`${node.id}: ${LOOKS[now] ?? ''}`} />
        <div className="light-show__row">
            {socket}
            <div className="light-show__looks" role="group" aria-label={`${node.id} look`}>
                {LOOKS.map((name, at) => <Hint key={name} {...HINTS.lightLook}><button
                    type="button"
                    aria-label={`${node.id}: ${name}`}
                    aria-pressed={now === at}
                    disabled={look.driven}
                    {...atOnce(() => (look.turn ? look.turn(at) : updateNodeData<NodeData>(node.id, { look: at })))}
                >{name}</button></Hint>)}
            </div>
        </div>
    </div>;
}
