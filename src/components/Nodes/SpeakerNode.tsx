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
    Knob,
    Meter,
    NodeFold,
    NodeShell,
    PortRow,
    SegmentedControl,
    type MeterHandle,
} from '@openjammer/oj-ui';
import { useGestureBracket, useNodeRefusal } from './nodeControls';
import { CardTitle } from './CardTitle';
import { MuteButton } from './MuteButton';
import { PortDial } from './PortDial';
import { HeardStrip } from './drawn/HeardStrip';
import { BARS } from './drawn/strip';
import { useSocket } from './sockets';
import { HINTS } from '../../hints';
import { drivenFacePaths } from '../../core/faces';
import { inWebCore } from '../../core/coreSwitch';
import { CoreRoutePicker, CoreRouteAway, CoreRouteDelay } from './CoreSpeakerRoute';
import { splitStoreId } from '../../core/coreGroups';
import { formatDb } from '../../utils/meterScale';
import { writeText } from '../../utils/writeText';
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

    // The engine routes the patch's own speakers: one inside a group plays where the group does.
    const own = splitStoreId(node.id).holder === null;
    const routable = !inWebCore() && own;

    // The meter AND the dB readout, from the engine's per-node level for this
    // SpeakerOut (VIS-1), on the app's ONE shared frame. No React state: one
    // custom-property write and one text node per frame, and the text only when
    // the number actually changed.
    useEffect(() => {
        let lastText = '';
        return registerTimelineLevelWriter((levels) => {
            const raw = isMuted ? 0 : (levels.get(node.id) ?? 0);
            meterRef.current?.setSignal(meterScale(raw));
            const text = formatDb(raw);
            if (text !== lastText && readoutRef.current) {
                lastText = text;
                writeText(readoutRef.current, text);
            }
        });
    }, [node.id, isMuted]);

    // Mute is one reversible step (REV-1); the face table carries it to the engine (`core/faces.ts`).
    const handleMute = useCallback((next: boolean) => {
        beginGesture();
        updateNodeData<SpeakerNodeData>(node.id, { isMuted: next });
        endGesture();
    }, [beginGesture, endGesture, node.id, updateNodeData]);
    const driven = drivenFacePaths(node.data as Record<string, unknown>);

    // LEVEL: the whole sweep is one Ctrl+Z step. The bracket opens on the first
    // value change (pointer, wheel or Arrow key alike) and closes on commit.
    const level = useGestureBracket();
    const handleLevelChange = useCallback((next: number) => {
        level.begin();
        updateNodeData<SpeakerNodeData>(node.id, { volume: Math.max(0, Math.min(1, next)) });
    }, [level, node.id, updateNodeData]);

    const keepSocket = useSocket('keep');
    const wired = data.coreDriven as Record<string, string> | undefined;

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
                <PortDial node={node.id} port="volume" from={driven.get('volume')} value={volume}>{(dialled, turn) => <Knob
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
                <MuteButton node={node.id} what="speaker" muted={isMuted} from={driven.get('isMuted')} onMute={handleMute} />
                <div className="speaker-readout">
                    <Meter
                        ref={meterRef}
                        bars={9}
                        height={44}
                        barWidth={5}
                        label="Speaker output level"
                    />
                    <NodeFold><span ref={readoutRef} className="oj-node__readout speaker-db">
                        -&#8734; dB
                    </span></NodeFold>
                </div>
            </div>

            {/* What is in a group is heard, and kept, where the group is. */}
            {own && <div className="speaker-heard" onMouseDown={(e) => e.stopPropagation()}>{keepSocket}<HeardStrip node={node.id} /></div>}
            {own && (wired?.keep ?? wired?.bars) && <NodeFold><PortDial node={node.id} port="bars" from={driven.get('bars')} value={data.bars ?? 4}>{({ value, driven: fed, socket }) => <div className="speaker-heard" onMouseDown={(e) => e.stopPropagation()}>
                {socket}
                <SegmentedControl
                    aria-label="What a press keeps"
                    value={String(Math.round(value))}
                    disabled={fed}
                    onChange={(bars) => updateNodeData<SpeakerNodeData>(node.id, { bars: Number(bars) })}
                    options={[{ value: '0', label: 'Phrase', hint: HINTS.keepPhrase }, ...BARS.map((bars) => ({ value: String(bars), label: String(bars), hint: { hint: bars === 1 ? 'The last bar' : `The last ${bars} bars` } }))]}
                />
            </div>}</PortDial></NodeFold>}

            {routable && <CoreRouteAway node={node.id} />}
            {/* The engine in a page plays where the browser plays: there is no output to choose. */}
            {routable && <NodeFold><div className="speaker-route">
                <div className="speaker-route__row"><CoreRoutePicker node={node.id} /></div>
                <CoreRouteDelay node={node.id} />
            </div></NodeFold>}
        </NodeShell>
    );
});
