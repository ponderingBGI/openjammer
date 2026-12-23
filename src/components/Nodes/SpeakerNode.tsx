/**
 * Speaker Node — the canvas's master output, and the New DNA's signature
 * faceplate (the handoff's "Output" card): a LEVEL knob, a big live meter, and
 * one exact dB readout. Everything else on the card is a fact about the route.
 *
 * Two rules this file exists to keep:
 *
 *  1. The meter AND the readout never pass through React. Both ride the app's
 *     one shared animation frame and write a custom property / a text node
 *     directly (UI-023). A meter that re-rendered a node 60 times a second
 *     would put the whole tree on the audio-visual hot path for a pixel height.
 *  2. The engine plays, so the route is the engine's: the node plays on the main
 *     output or on one of its own (`CoreSpeakerRoute.tsx`). A page's engine has
 *     neither.
 */

import { useEffect, useRef, useCallback, memo } from 'react';
import type { GraphNode, SpeakerNodeData } from '../../engine/types';
import { useGraphStore } from '../../store/graphStore';
import { useIsAgentPending } from '../../store/askStore';
import { registerTimelineLevelWriter } from '../Arrangement/timelineSignalLevels';
// The meter's dB scale lives ONCE, next to the master meter that defines it.
import { meterScale } from '../../utils/meterScale';
import {
    IconButton,
    IconMute,
    IconSpeaker,
    Knob,
    Meter,
    NodeFold,
    NodeShell,
    PortRow,
    type MeterHandle,
} from '@openjammer/oj-ui';
import { useGestureBracket, useNodeRefusal } from './nodeControls';
import { CardTitle } from './CardTitle';
import { PortDial } from './PortDial';
import { drivenFacePaths } from '../../core/faces';
import { inWebCore } from '../../core/coreSwitch';
import { CoreRoutePicker, CoreRouteAway, CoreRouteDelay } from './CoreSpeakerRoute';
import { splitStoreId } from '../../core/coreGroups';
import { formatDb } from '../../utils/meterScale';
import './SpeakerNode.css';

interface SpeakerNodeProps {
    node: GraphNode;
    handlePortMouseDown?: (portId: string, e: React.MouseEvent) => void;
    handlePortMouseUp?: (portId: string, e: React.MouseEvent) => void;
    handlePortMouseEnter?: (portId: string) => void;
    handlePortMouseLeave?: () => void;
    hasConnection?: (portId: string) => boolean;
    handleHeaderMouseDown?: (e: React.MouseEvent) => void;
    handleNodeMouseEnter?: () => void;
    handleNodeMouseLeave?: () => void;
    isSelected?: boolean;
    isDragging?: boolean;
    isHoveredWithConnections?: boolean;
    style?: React.CSSProperties;
}

export const SpeakerNode = memo(function SpeakerNode({
    node,
    handlePortMouseDown,
    handlePortMouseUp,
    handlePortMouseEnter,
    handlePortMouseLeave,
    hasConnection,
    handleHeaderMouseDown,
    handleNodeMouseEnter,
    handleNodeMouseLeave,
    isSelected,
    isDragging,
    isHoveredWithConnections,
    style,
}: SpeakerNodeProps) {
    const data = node.data as SpeakerNodeData;
    const isAgentPending = useIsAgentPending(node.id);
    const isRefusing = useNodeRefusal(node.id);
    const updateNodeData = useGraphStore((s) => s.updateNodeData);
    const beginGesture = useGraphStore((s) => s.beginGesture);
    const endGesture = useGraphStore((s) => s.endGesture);

    const isMuted = data.isMuted ?? false;
    const volume = data.volume ?? 1;

    const meterRef = useRef<MeterHandle>(null);
    const readoutRef = useRef<HTMLSpanElement>(null);
    const mutedRef = useRef(isMuted);
    // The frame writer reads this; keeping it in sync in an effect (not during
    // render) is what lets the meter stay outside React entirely.
    useEffect(() => { mutedRef.current = isMuted; }, [isMuted]);

    // The engine routes the patch's own speakers: one inside a group plays where the group does.
    const routable = !inWebCore() && splitStoreId(node.id).holder === null;

    // The meter AND the dB readout, from the engine's per-node level for this
    // SpeakerOut (VIS-1), on the app's ONE shared frame. No React state: one
    // custom-property write and one text node per frame, and the text only when
    // the number actually changed.
    useEffect(() => {
        let lastText = '';
        return registerTimelineLevelWriter((levels) => {
            const raw = mutedRef.current ? 0 : (levels.get(node.id) ?? 0);
            meterRef.current?.setSignal(meterScale(raw));
            const text = formatDb(raw);
            if (text !== lastText && readoutRef.current) {
                lastText = text;
                readoutRef.current.textContent = text;
            }
        });
    }, [node.id]);

    // Mute is one reversible step (REV-1); the face table carries it to the engine (`core/faces.ts`).
    const handleMuteToggle = useCallback(() => {
        beginGesture();
        updateNodeData<SpeakerNodeData>(node.id, { isMuted: !isMuted });
        endGesture();
    }, [beginGesture, endGesture, isMuted, node.id, updateNodeData]);

    // LEVEL: the whole sweep is one Ctrl+Z step. The bracket opens on the first
    // value change (pointer, wheel or Arrow key alike) and closes on commit.
    const level = useGestureBracket();
    const handleLevelChange = useCallback((next: number) => {
        level.begin();
        updateNodeData<SpeakerNodeData>(node.id, { volume: Math.max(0, Math.min(1, next)) });
    }, [level, node.id, updateNodeData]);

    const inputPort = node.ports.find((p) => p.direction === 'input' && p.type === 'audio');

    return (
        <NodeShell
            className={`schematic-node speaker-node${isRefusing ? ' deletion-attempted' : ''}${isHoveredWithConnections ? ' hover-connecting' : ''}`}
            style={style}
            title={<CardTitle nodeId={node.id} name={(node.named && node.name) || 'Speaker'} />}
            selected={!!isSelected}
            dragging={!!isDragging}
            agentPending={isAgentPending}
            headerProps={{ onMouseDown: handleHeaderMouseDown }}
            onMouseEnter={handleNodeMouseEnter}
            onMouseLeave={handleNodeMouseLeave}
            inputs={inputPort ? (
                <PortRow
                    side="input"
                    kind="audio"
                    label={inputPort.name}
                    connected={!!hasConnection?.(inputPort.id)}
                    data-node-id={node.id}
                    data-port-id={inputPort.id}
                    data-port-type={inputPort.type}
                    onMouseDown={(e: React.MouseEvent) => { e.stopPropagation(); handlePortMouseDown?.(inputPort.id, e); }}
                    onMouseUp={(e: React.MouseEvent) => { e.stopPropagation(); handlePortMouseUp?.(inputPort.id, e); }}
                    onMouseEnter={() => handlePortMouseEnter?.(inputPort.id)}
                    onMouseLeave={handlePortMouseLeave}
                />
            ) : undefined}
        >
            {/* The instrument half of the card: one dial, one meter, one number. */}
            <div className="speaker-stage" onMouseDown={(e) => e.stopPropagation()}>
                <PortDial node={node.id} port="volume" from={drivenFacePaths(node.data as Record<string, unknown>).get('volume')} value={volume}>{(dialled, turn) => <Knob
                    {...dialled}
                    label="LEVEL"
                    min={0}
                    max={1}
                    defaultValue={1}
                    disabled={isMuted}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={turn ?? handleLevelChange}
                    onCommit={level.end}
                />}</PortDial>
                <div className="speaker-readout">
                    <Meter
                        ref={meterRef}
                        bars={9}
                        height={44}
                        barWidth={5}
                        label="Speaker output level"
                    />
                    {/* Silent on purpose is the one thing the meter cannot say. */}
                    {isMuted && <IconMute size={18} className="speaker-muted" aria-hidden="true" />}
                    <NodeFold><span ref={readoutRef} className="oj-node__readout speaker-db">
                        -&#8734; dB
                    </span></NodeFold>
                </div>
            </div>

            {routable && <CoreRouteAway node={node.id} />}
            {/* The route, and what it costs. Facts, not controls — the quiet voice. */}
            <NodeFold><div className="speaker-route">
                <div className="speaker-route__row">
                    {/* The engine in a page plays where the browser plays: there is no output to choose. */}
                    {routable && <CoreRoutePicker node={node.id} />}
                    <IconButton
                        className="speaker-mute"
                        variant="node"
                        label={isMuted ? 'Unmute speaker' : 'Mute speaker'}
                        aria-pressed={isMuted}
                        onClick={handleMuteToggle}
                        icon={isMuted ? <IconMute size={18} /> : <IconSpeaker size={18} />}
                    />
                </div>
                {routable && <CoreRouteDelay node={node.id} />}
            </div></NodeFold>
        </NodeShell>
    );
});
