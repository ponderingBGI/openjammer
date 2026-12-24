/**
 * Multiplier Node — multiply a signal by a number, or by a second signal.
 *
 * One job: `out = in × multiplier`. The multiplier is the on-node number
 * (scroll, or click to type) UNLESS a cable sets it, or the kind multiplies a
 * sound by a sound (`audio.multiply`) — then it is shown read-only, so it never
 * reads as a live control that does nothing. The number floors at 0 (×0 mutes; a
 * negative multiplier is meaningless) and has no ceiling.
 *
 * WHY A SCRUBBER AND NOT A KNOB: a knob needs two ends. This value has a floor
 * and no ceiling, so a dial would have to invent a maximum and then lie about
 * the range under the player's hand. Bounded parameters get knobs (see
 * `AutoParamPanel`'s KNOB_LIMIT); unbounded ones get the mono scrubber.
 */

import { useCallback } from 'react';
import type { GraphNode, MultiplierNodeData } from '../../engine/types';
import { useGraphStore } from '../../store/graphStore';
import { useScrollCapture, type ScrollData } from '../../hooks/useScrollCapture';
import { ValueScrubber, Hint } from '@openjammer/oj-ui';
import { drivenFacePaths, faceFieldBound, faceForKind } from '../../core/faces';
import { useGestureBracket } from './nodeControls';
import { PortDial } from './PortDial';
import { useDialled } from './useDialled';
import './MultiplierNode.css';

interface MultiplierNodeProps {
    node: GraphNode;
}

/** Per wheel-tick step; Shift = fine. */
const STEP = 0.1;
const FINE_STEP = 0.01;

export function MultiplierNode({ node }: MultiplierNodeProps) {
    const updateNodeData = useGraphStore((s) => s.updateNodeData);
    const gesture = useGestureBracket();

    const data = node.data as MultiplierNodeData;
    const factor = data.factor ?? 1;

    // A wire into the factor's input drives it.
    const drivenBy = drivenFacePaths(node.data as Record<string, unknown>).get('factor');
    // A sound times a sound (audio.multiply) has no factor input: its b input is the factor.
    const coreKind = (node.data as Record<string, unknown>).coreKind;
    const noFactor = typeof coreKind === 'string' && !faceFieldBound(coreKind, 'factor');
    const port = (typeof coreKind === 'string' && faceForKind(coreKind)?.bind[0]?.port) || 'factor';
    const { value: held, driven: byCable, turn } = useDialled(node.id, port, drivenBy, factor);
    const driven = byCable || noFactor;

    const setFactor = useCallback(
        (v: number) => {
            // Floor at 0 — the engine clamps too, but keep the UI honest.
            const next = Math.max(0, v);
            if (turn) {
                turn(next);
                return;
            }
            gesture.begin();
            updateNodeData<MultiplierNodeData>(node.id, { factor: next });
        },
        [gesture, node.id, turn, updateNodeData],
    );

    /** A wheel sweep is one undo step; it closes once the wheel goes quiet. */
    const handleScroll = useCallback(
        (sd: ScrollData) => {
            const step = sd.shiftKey ? FINE_STEP : STEP;
            const delta = sd.scrollingUp ? step : -step;
            // toFixed(4) kills float drift (0.30000000000000004) from repeated steps.
            setFactor(Number((held + delta).toFixed(4)));
        },
        [held, setFactor],
    );

    const { ref } = useScrollCapture<HTMLDivElement>({
        onScroll: handleScroll,
        enabled: !driven,
    });

    return (
        <div className="multiplier-node">
            <PortDial node={node.id} port={port} from={drivenBy} value={factor}>{(dialled) => <Hint hint={
                    byCable
                        ? 'The cable sets the multiplier'
                        : noFactor
                            ? 'A sound times a sound: b is the multiplier'
                            : 'Scroll or click to set the multiplier'
                }><div
                ref={ref}
                className="multiplier-value"
                onPointerLeave={gesture.end}
            >
                {dialled.socket}
                <ValueScrubber
                    value={dialled.value}
                    display={noFactor ? '× b' : `× ${dialled.value.toFixed(2)}`}
                    editable={!driven}
                    disabled={driven}
                    onCommit={(next) => { setFactor(next); gesture.end(); }}
                />
            </div></Hint>}</PortDial>
        </div>
    );
}
