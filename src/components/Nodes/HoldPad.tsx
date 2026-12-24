/**
 * A large button that does something for as long as it is held down, by a
 * pointer, by Space or Enter, or by the pad that was put on it: it is the
 * input `held` of its card. What it does is drawn on it.
 *
 * Holding it is playing, not editing: it is no step of Ctrl+Z, and let go the
 * card holds what it held before, so nothing stands in the way of one.
 */

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { GraphNode } from '../../engine/types';
import { useCoreRuntime } from '../../core/coreRuntime';
import { CORE_DRIVEN_KEY } from '../../core/nodeKeys';
import { splitStoreId } from '../../core/coreGroups';
import { useSocket } from './sockets';
import { TakesPad } from './TakesPad';
import { useDialled } from './useDialled';
import './HoldPad.css';

const HELD = 'held';

export function HoldPad({ node, name, picture }: { node: GraphNode; name: string; picture: string }) {
    const from = (node.data[CORE_DRIVEN_KEY] as Record<string, string> | undefined)?.[HELD];
    const { value, driven, turn } = useDialled(node.id, HELD, from, Number(node.data[HELD] ?? 0));
    const socket = useSocket(HELD);
    const [down, setDown] = useState(false);
    const put = (on: boolean) => {
        setDown(on);
        if (turn) {
            turn(Number(on));
            return;
        }
        const { local, holder } = splitStoreId(node.id);
        const line = on ? `set ${local}.${HELD} 1` : `unset ${local}.${HELD}`;
        void useCoreRuntime.getState().binding?.applyEdit(({ patch }) => (patch.nodes.has(local) ? [line] : null), name, { record: false, aside: true, holder });
    };
    const latest = useRef(put);
    useEffect(() => { latest.current = put; });
    const mine = useRef(false);
    const hold = (on: boolean) => {
        if (mine.current === on || (on && driven)) return;
        mine.current = on;
        latest.current(on);
    };
    // Nothing stays held when the hand cannot let go any more.
    useEffect(() => {
        const letGo = () => {
            if (!mine.current) return;
            mine.current = false;
            latest.current(false);
        };
        window.addEventListener('blur', letGo);
        return () => {
            window.removeEventListener('blur', letGo);
            letGo();
        };
    }, []);
    const key = (on: boolean) => (event: KeyboardEvent) => {
        if (event.key !== ' ' && event.key !== 'Enter') return;
        event.preventDefault();
        event.stopPropagation();
        hold(on);
    };
    return <div className="hold-pad__row">{socket}<TakesPad node={node.id} port={HELD}>
        <button
            type="button"
            className="hold-pad"
            aria-label={`${node.id}: ${name}`}
            aria-pressed={down || value > 0}
            onMouseDown={(event) => event.stopPropagation()}
            onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
                if (event.button !== 0) return;
                event.currentTarget.setPointerCapture(event.pointerId);
                hold(true);
            }}
            onPointerUp={() => hold(false)}
            onLostPointerCapture={(event) => {
                hold(false);
                // The keys stay with the music.
                event.currentTarget.blur();
            }}
            onKeyDown={key(true)}
            onKeyUp={key(false)}
            onBlur={() => hold(false)}
        >
            <svg viewBox="0 0 220 60" aria-hidden="true" focusable="false"><path d={picture} /></svg>
        </button>
    </TakesPad></div>;
}
