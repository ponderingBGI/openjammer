/**
 * Node Wrapper - Handles node positioning, selection, and dragging
 */

import { useCallback, useRef, useState, useMemo, useEffect, memo, type ReactNode } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { HINTS } from '../../hints';
import type { GraphNode, Position } from '../../engine/types';
import { useGraphStore } from '../../store/graphStore';
import { useCanvasStore } from '../../store/canvasStore';
import { makeRoomFor, stepBack } from '../Canvas/cardRoom';
import { goInside } from '../Canvas/goInside';
import { isFar } from '../Canvas/farness';
import { flyTo } from '../Canvas/showWhole';
import { asideOf } from '../Canvas/stepAside';
import { useIsAgentPending } from '../../store/askStore';
import { beginConnectionFrom, completeConnectionAt } from './connectionVerbs';
import { dialUnder, faceParamsOf, fitting, landings } from './landing';
import { useNodeRefusal } from './nodeControls';
import { useBundleDrag } from '../Canvas/bundleDrag';
import { useUIFeedbackStore } from '../../store/uiFeedbackStore';
import { announce } from '../../a11y/announce';
// The schematic faceplate stylesheets, in ONE explicit order.
//
// Each family file is also imported by its own component (so a node styles
// itself in isolation — Ladle, unit tests, future extraction); the bundler
// emits one copy either way. But *order* decides who wins between two
// same-specificity rules, and leaving it to the order in which node components
// happen to be imported below would mean a harmless reorder of that list
// silently restyles the canvas. So the cascade is pinned here instead, above
// every component import, in the exact order these blocks had inside the former
// single SchematicNodes.css. `SchematicBase.css` is first because every family
// may override its single-class rules.
import './SchematicBase.css';
import './SpeakerNode.css';
import './PortPanelNode.css';
import './ContainerNode.css';
import './MathNode.css';
import './SamplerNode.css';
import { MultiplierNode } from './MultiplierNode';
import { SpeakerNode } from './SpeakerNode';
import { OutputPanelNode } from './OutputPanelNode';
import { InputPanelNode } from './InputPanelNode';
import { ContainerNode } from './ContainerNode';
import { MathNode } from './MathNode';
import { releaseChromeFocus } from '../Shell/chromeFocus';
import { CardTitle } from './CardTitle';
import { EffectSwitch } from './EffectSwitch';
import { useCardLane } from '../Arrangement/cardLanes';
import { AutoParamPanel } from '../params/AutoParamPanel';
import { manifestFor, manifestForDynamic } from '../../engine/manifest';
import { resolveNodeDefinition } from '../../engine/registry';
import { getDynamicPlugin } from '../../engine/dynamicRegistry';
import { Jack, NodeFrame, NodeShell, PortRow, Hint, StatusPill, NodeRestContext } from '@openjammer/oj-ui';
import { CORE_DRIVEN_KEY, CORE_KIND_KEY, CORE_PLUGIN_PREFIX, corePortName } from '../../core/nodeKeys';
import { isAsideOutput, outputShownAtRest } from '../../core/shownOutputs';
import { isMappedOutput, outputsOf } from '../../midi/controls';
import { useFace } from '../../midi/deviceStore';
import { portWords, refWords } from '../../core/portWords';
import { panelShows } from '../../core/liveFaces';
import { restSockets, sidePort } from '../../core/restSockets';
import { useCoreRuntime } from '../../core/coreRuntime';
import { isSource } from '../../core/passes';
import { coreParts } from '../../core/coreParts';
import { useCoreWritten } from '../../core/coreWritten';
import { inputShown } from '../../core/shownInputs';
import { isMorphPlace, MORPH_KIND, placeOfCable } from '../../core/morph';
import { SocketContext } from './sockets';
import { generatorOf, JOB_OUTPUTS } from '../../core/corePictures';

/** The host kind that reads a photo kept beside the patch (`core/pictureRefs.ts`): its card is the picture alone. */
const PHOTO_KIND = 'picture.file';
/** Live video: their picture is their card, with the output sockets on its edge. */
const VIDEO_KINDS: ReadonlySet<string> = new Set(['video.in', 'video.out']);
const TRACK_KIND = 'timeline.track';
import { faceInputs, groupDials } from '../../core/faceInputs';
import { useCoreLive } from '../../core/coreLiveStore';
import { NOTE_OUTPUTS } from '../../core/keysModes';
import { usePlayedForNobody } from '../../core/useHeldKeys';
import { focusEditor, isPluginParam, PLUGIN_OWN, toggleEditor, useCorePlugins } from '../../core/corePlugins';

interface NodeWrapperProps {
    node: GraphNode;
}

// Schematic nodes render their own container - no wrapper needed
const SCHEMATIC_TYPES = [
    'speaker',
    'output-panel',
    'input-panel',
    'container',
    'add',
    'subtract',
];

/** A card that draws no input itself. */
const NONE: ReadonlySet<string> = new Set();

/** The ends of a group, seen from inside: their sockets are all they are. */
const ALWAYS_OPEN: ReadonlySet<string> = new Set(['input-panel', 'output-panel']);

export const NodeWrapper = memo(function NodeWrapper({ node }: NodeWrapperProps) {
    const [isDragging, setIsDragging] = useState(false);
    const dragStart = useRef<Position>({ x: 0, y: 0 });
    const nodeStarts = useRef<Map<string, Position>>(new Map());

    // Store cleanup function for drag handlers to prevent memory leaks on unmount
    const dragCleanupRef = useRef<(() => void) | null>(null);

    // Cleanup drag handlers on unmount
    useEffect(() => {
        return () => {
            if (dragCleanupRef.current) {
                dragCleanupRef.current();
                dragCleanupRef.current = null;
            }
        };
    }, []);

    // What a card reads of the canvas is only what is its own: a zoom, or a cable plugged in elsewhere, must not draw every card again.
    const isSelected = useGraphStore((s) => s.selectedNodeIds.has(node.id));
    // A written node's source, shown in place of its face (`CoreWritten.tsx`).
    const sourceOpen = useCoreWritten((state) => state.source === node.id);
    const selectNode = useGraphStore((s) => s.selectNode);
    const moveNodes = useGraphStore((s) => s.moveNodes);
    const beginGesture = useGraphStore((s) => s.beginGesture);
    const endGesture = useGraphStore((s) => s.endGesture);
    const connections = useGraphStore(useShallow((s) => s.getConnectionsForNode(node.id)));

    const isConnecting = useCanvasStore((s) => s.isConnecting);
    const connectingFrom = useCanvasStore((s) => s.connectingFrom);
    // Where on this card the pointer is while it is over it: a socket, or the card ('').
    const over = useCanvasStore((s) => (s.hoverTarget?.nodeId === node.id ? s.hoverTarget.portId ?? '' : null));
    const isRefusing = useNodeRefusal(node.id);
    const setHoverTarget = useCanvasStore((s) => s.setHoverTarget);
    const setCanvasDragging = useCanvasStore((s) => s.setDragging);

    const openedByHand = useCanvasStore((s) => s.openNodeId === node.id);
    const isRoom = useCanvasStore((s) => s.roomNodeId === node.id);
    // Letting go of a card closes it, and the canvas slides along either way.
    useEffect(() => {
        if (openedByHand && !isSelected) useCanvasStore.getState().setOpenNode(null);
    }, [openedByHand, isSelected]);
    // Highlighted while the AI agent's live run has just added this node.
    const isAgentPending = useIsAgentPending(node.id);
    const lane = useCardLane(node.id);
    // On the core (`?core=1`) a node is a kind: its live outputs show under the face.
    const coreBinding = useCoreRuntime((s) => s.binding);
    const coreKindId = (node.data as Record<string, unknown>)[CORE_KIND_KEY];
    const coreKind = typeof coreKindId === 'string' ? coreBinding?.session.kinds.get(coreKindId) : undefined;
    // Another instrument on the card is another size.
    useEffect(() => {
        if (!openedByHand) return;
        makeRoomFor(node.id);
        return () => makeRoomFor(null);
    }, [openedByHand, isRoom, coreKindId, node.id]);
    const isSchematic = SCHEMATIC_TYPES.includes(node.type);
    // A hosted plugin on the core: how its host runs, as the engine last said.
    const hosted = coreKind?.plugin;
    const corePlugin = useCoreLive((s) => (hosted ? s.plugins[node.id] : undefined));
    // What is on a plugin's face changes with these (`faceParamsOf`).
    useCorePlugins((s) => (hosted ? s.pinned[node.id] : undefined));
    useCorePlugins((s) => (hosted ? s.dropped[node.id] : undefined));
    // The device a `midi.in` hears: its card is named after it and draws its controls.
    const heardName = coreKindId === 'midi.in' ? (node.data as { name?: unknown }).name : undefined;
    const device = useFace(typeof heardName === 'string' ? heardName : '');
    const deviceName = device?.name;
    const drawnOutputs = useMemo(() => new Set(device ? outputsOf(device.controls, new Map()).flat() : []), [device]);
    // Inputs a kind shows only while they are of use (a looper's mute of a layer it has), or wired where its card sets them.
    const inputOfUse = useCallback((input: string) => inputShown(coreKind?.id, input, coreKind), [coreKind]);

    // The cable in the hand: which sockets here could take it, and the ones it goes into if it is let go now.
    const fit = useMemo(() => (isConnecting && connectingFrom ? fitting(node) : null), [isConnecting, connectingFrom, node]);
    const bundleAims = useBundleDrag((s) => (s.over?.node === node.id ? s.over.sockets : undefined));
    const aims = isConnecting && over !== null ? landings(node, over || undefined).flatMap(({ to }) => to ?? []) : bundleAims ?? [];
    const aimedAt = aims.join(' ');
    // A cable that has a choice of dials opens the card it is held over. One of sound or notes is shown its socket.
    const isOpen = (openedByHand && isSelected) || (over !== null && Boolean(fit?.opens)) || ALWAYS_OPEN.has(node.type);

    const handleNodeMouseEnter = useCallback(() => {
        if (isConnecting) setHoverTarget(node.id);
    }, [isConnecting, setHoverTarget, node.id]);

    const handleNodeMouseLeave = useCallback(() => {
        if (isConnecting) setHoverTarget(null);
    }, [isConnecting, setHoverTarget]);

    // Precompute connected ports Set for O(1) lookup instead of O(n) per port check
    const connectedPorts = useMemo(() => {
        const set = new Set<string>();
        connections.forEach(conn => {
            if (conn.sourceNodeId === node.id) set.add(conn.sourcePortId);
            if (conn.targetNodeId === node.id) set.add(conn.targetPortId);
        });
        return set;
    }, [connections, node.id]);

    // Check if a port has connections - O(1) lookup
    const hasConnection = useCallback((portId: string) => {
        return connectedPorts.has(portId);
    }, [connectedPorts]);

    /** A keyboard is played and no cable takes it anywhere: its socket shows why nothing is heard. */
    const forNobody = usePlayedForNobody(node.id, (coreKindId === 'midi.in' || coreKindId === 'keys.in') && !NOTE_OUTPUTS.some(hasConnection));

    // At rest a card shows one socket for each place a cable goes; a cable of several wires ends in one of them.
    const { tucked, goesIn } = useMemo(() => {
        const ends = { in: new Map<string, Set<string>>(), out: new Map<string, Set<string>>() };
        const note = (side: 'in' | 'out', port: string, other: string) => ends[side].set(port, (ends[side].get(port) ?? new Set()).add(other));
        connections.forEach((conn) => {
            if (conn.sourceNodeId === node.id) note('out', conn.sourcePortId, placeOfCable(coreKind?.id, conn.sourcePortId, conn.targetNodeId));
            if (conn.targetNodeId === node.id) note('in', conn.targetPortId, conn.sourceNodeId);
        });
        const [ins, outs] = (['in', 'out'] as const).map((side) => {
            const kindPorts = new Map(coreKind?.[side].map((port) => [port.name, port]));
            const ports = node.ports.filter((port) => port.direction === (side === 'in' ? 'input' : 'output'));
            return restSockets(side, ports.map(({ id }) => sidePort(id, kindPorts.get(corePortName(id)), side === 'out' && isAsideOutput(coreKind, corePortName(id)))), ends[side]);
        }) as [ReturnType<typeof restSockets>, ReturnType<typeof restSockets>];
        return {
            tucked: (portId: string) => !ins.shown.has(portId) && !outs.shown.has(portId),
            goesIn: (portId: string) => ins.goesIn.get(portId) ?? outs.goesIn.get(portId),
        };
    }, [connections, coreKind, node.id, node.ports]);
    const rest = useMemo(() => {
        const aimed = new Set(aimedAt ? aimedAt.split(' ') : []);
        // Under a cable the sockets that speak what it carries come out too, each where it stays.
        const offered = over !== null ? fit?.well : undefined;
        return { open: isOpen, room: isRoom, tucked, goesIn, aimed: (id: string) => aimed.has(id), offered: (id: string) => aimed.has(id) || Boolean(offered?.has(id)) };
    }, [isOpen, isRoom, tucked, goesIn, aimedAt, over, fit]);

    // A press that did not move the card opens it, and closes it again. What is on the card keeps its own press.
    const moved = useRef(false);
    const handleCardClick = useCallback((e: React.MouseEvent) => {
        e.stopPropagation();
        // A button pressed with the mouse gives the keys back: Record, then Space, plays the song.
        // One of a row to choose from keeps them: the arrows go on from it.
        const pressed = document.activeElement;
        if (pressed instanceof HTMLButtonElement && !pressed.hasAttribute('role')) releaseChromeFocus(e);
        if (moved.current || e.shiftKey) return;
        if ((e.target as Element).closest('button, input, select, textarea, a, label, [role="slider"], [role="button"], [data-port-id], [contenteditable]')) return;
        if (!useGraphStore.getState().selectedNodeIds.has(node.id)) selectNode(node.id);
        const canvas = useCanvasStore.getState();
        // From far away nothing on it could be read: first you go there.
        if (isFar(canvas.zoom)) return flyTo(node.id);
        const inside = canvas.roomNodeId === node.id;
        // Twice goes inside, and out again; in there one press beside a dial closes nothing. Twice on its name renames it.
        const twice = e.detail === 2 && !(e.target as Element).closest('.name-field');
        if (inside) return twice ? void stepBack() : undefined;
        // The second press takes back what the first one did.
        canvas.setOpenNode(canvas.openNodeId === node.id ? null : node.id);
        if (twice && !hosted) goInside(node);
    }, [node, hosted, selectNode]);

    // Handle node header drag
    const handleHeaderMouseDown = useCallback((e: React.MouseEvent) => {
        if (e.button !== 0) return;
        e.stopPropagation();
        moved.current = false;

        if (e.shiftKey) {
            selectNode(node.id, true);
            return;
        }
        const graph = useGraphStore.getState();
        if (!graph.selectedNodeIds.has(node.id)) selectNode(node.id);
        dragStart.current = { x: e.clientX, y: e.clientY };
        const dragIds = graph.selectedNodeIds.has(node.id)
            ? graph.selectedNodeIds
            : new Set([node.id]);
        nodeStarts.current = new Map(
            Array.from(dragIds).flatMap((id) => {
                const selectedNode = graph.nodes.get(id);
                return selectedNode ? [[id, { ...selectedNode.position }] as const] : [];
            }),
        );
        const { zoom } = useCanvasStore.getState();
        let gestureStarted = false;

        const handleMouseMove = (e: MouseEvent) => {
            const screenDx = e.clientX - dragStart.current.x;
            const screenDy = e.clientY - dragStart.current.y;
            if (!gestureStarted && Math.hypot(screenDx, screenDy) < 4) return;
            if (!gestureStarted) {
                gestureStarted = true;
                moved.current = true;
                // One that has stepped aside is taken from where it is seen.
                for (const [id, start] of nodeStarts.current) {
                    const by = asideOf(id);
                    nodeStarts.current.set(id, { x: start.x + by.x, y: start.y + by.y });
                }
                setIsDragging(true);
                setCanvasDragging(true);
                beginGesture();
            }
            const positions = new Map<string, Position>();
            for (const [id, start] of nodeStarts.current) {
                positions.set(id, {
                    x: start.x + screenDx / zoom,
                    y: start.y + screenDy / zoom,
                });
            }
            moveNodes(positions);
        };

        const cleanup = () => {
            setIsDragging(false);
            setCanvasDragging(false);
            window.removeEventListener('mousemove', handleMouseMove);
            window.removeEventListener('mouseup', handleMouseUp);
            dragCleanupRef.current = null;
            window.removeEventListener('blur', cleanup);
            if (gestureStarted) endGesture();
        };

        const handleMouseUp = () => {
            if (!gestureStarted && useGraphStore.getState().selectedNodeIds.size > 1) {
                selectNode(node.id);
            }
            cleanup();
        };

        // Store cleanup function so it can be called on unmount
        dragCleanupRef.current = cleanup;

        window.addEventListener('mousemove', handleMouseMove);
        window.addEventListener('mouseup', handleMouseUp);
        window.addEventListener('blur', cleanup);
    }, [beginGesture, endGesture, moveNodes, node.id, selectNode, setCanvasDragging]);
    /** Seen from far away, all of a card is its handle. */
    const handleCardMouseDown = useCallback((e: React.MouseEvent) => {
        if (isFar(useCanvasStore.getState().zoom)) handleHeaderMouseDown(e);
    }, [handleHeaderMouseDown]);

    /*
     * The port handlers are now two lines of EVENT PLUMBING over the shared
     * connection verbs (`./connectionVerbs`). The bodies moved out because the
     * keyboard route needed them and the only way to reach a closure is to
     * impersonate a mouse — which is what U8 shipped and what the gate review
     * correctly asked to be replaced by the verb itself.
     *
     * POINTER-AGNOSTIC (UI-017): a panel port activated with Enter/Space hands us
     * a KeyboardEvent cast to this signature, which carries no `button`. The old
     * `e.button !== 0` guard rejected exactly that, so every advertised keyboard
     * port activation in the app silently did nothing. Guard against a
     * non-primary MOUSE button, not against the absence of one.
     */
    const handlePortMouseDown = useCallback((portId: string, e: React.MouseEvent) => {
        if (e.button != null && e.button !== 0) return;
        e.stopPropagation();
        beginConnectionFrom(node, portId);
    }, [node]);

    // Handle port mouse up - complete the connection through the shared verb.
    // The pointer route announces the outcome for the same reason the keyboard
    // one does: a drop that silently does nothing is indistinguishable from a
    // broken mouse (HA-07), and a cable that MOVES without a word breaks the
    // model the cables teach (UX-INV Q5's other half).
    const land = useCallback((portId: string | undefined, e: React.MouseEvent) => {
        if (!useCanvasStore.getState().isConnecting) return;
        const result = completeConnectionAt(node, portId);
        if (result.ok) {
            // On a socket the release is the socket's alone. A cable armed there by a click stays in the hand.
            if (portId) e.stopPropagation();
            announce(result.announcement ?? '');
            return;
        }
        // The canvas hears the release next, and lets the cable spring back.
        announce(result.reason);
        const from = useCanvasStore.getState().connectingFrom;
        if (!from?.every((end) => end.nodeId === node.id)) useUIFeedbackStore.getState().flashNode(node.id, 'cable');
    }, [node]);
    const handlePortMouseUp = land;
    const handleCardMouseUp = useCallback((e: React.MouseEvent) => {
        // A socket answered for itself.
        const on = e.target as Element;
        if (!on.closest('[data-port-id]')) land(useCanvasStore.getState().isConnecting ? dialUnder(node, on) : undefined, e);
    }, [land, node]);

    // Handle port hover for connection targeting and 'A' key selection
    const handlePortMouseEnter = useCallback((portId: string) => {
        const port = node.ports.find(p => p.id === portId);
        if (port) {
            // Always set hover target with port type info (for 'A' key detection)
            setHoverTarget(node.id, portId, port.type, port.direction);
        }
    }, [node.id, node.ports, setHoverTarget]);

    const handlePortMouseLeave = useCallback(() => {
        // Off the socket, a cable is still over the card.
        setHoverTarget(isConnecting ? node.id : null);
    }, [isConnecting, node.id, setHoverTarget]);

    // Common props for schematic nodes - memoized to prevent unnecessary re-renders
    const schematicProps = useMemo(() => ({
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
        isHoveredWithConnections: aimedAt !== '',
        style: {
            left: node.position.x,
            top: node.position.y
        }
    }), [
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
        aimedAt,
    ]);

    /** What makes a socket the canvas's: what it carries, whether a cable is in it, and the gestures. */
    const socketProps = useCallback((port: GraphNode['ports'][number], side: 'input' | 'output') => {
        // A port of no known type renders violet; audio is teal, everything else grey.
        const portKind = port.type === 'audio' ? 'audio' : port.type === 'universal' ? 'universal' : 'control';
        /*
         * An input that FOLLOWS another node's output with no wire (a core
         * metronome's click, a looper's beat, both from the patch's transport)
         * is carrying something, so its socket reads as live, and says from
         * where on hover. No cable is drawn: there is none, and a drawn one
         * would offer to be cut. A wire of the player's own still lands here
         * and wins, and then it is an ordinary connected port.
         */
        const follows = side === 'input' && !hasConnection(port.id) ? port.follows : undefined;
        const followsText = follows
            ? `${port.name} follows ${refWords(follows)} with no wire. Drag a cable here to drive it from somewhere else.`
            : undefined;
        return {
            kind: portKind,
            ...(followsText ? { title: followsText, 'aria-label': followsText, 'data-port-follows': follows } : {}),
            connected: hasConnection(port.id) || Boolean(follows),
            'data-node-id': node.id,
            'data-port-id': port.id,
            'data-port-type': port.type,
            'data-port-unheard': (forNobody && port.id === 'notes') || undefined,
            onMouseDown: (e: React.MouseEvent) => handlePortMouseDown(port.id, e),
            onMouseUp: (e: React.MouseEvent) => handlePortMouseUp(port.id, e),
            onMouseEnter: () => handlePortMouseEnter(port.id),
            onMouseLeave: handlePortMouseLeave,
        } as const;
    }, [hasConnection, node.id, forNobody, handlePortMouseDown, handlePortMouseUp, handlePortMouseEnter, handlePortMouseLeave]);

    // A written node shows its source in place of its face (E; Q leaves).
    const sourceShown = sourceOpen && coreKind?.written === true;
    // A plugin's sockets are those of the parameters on its face, and its sound
    // and notes; the plumbing (`state`, `ramp`, `more`) only once it is wired.
    const faceParams = faceParamsOf(node, coreKind);
    const faceParamsKey = faceParams ? [...faceParams].join(',') : '';
    const groupFace = useMemo(
        () => (node.type === 'container' && coreKind && coreBinding ? groupDials(coreKind, coreBinding.session, ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>) : null),
        [node, coreKind, coreBinding],
    );
    // What the face draws a control for has its socket there, not in the list above it.
    const drawn = useMemo(
        () => (coreKind && !sourceShown && !generatorOf(coreKind) && coreKind.id !== PHOTO_KIND ? groupFace ?? faceInputs(coreKind, faceParams) : NONE),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- faceParams is another set each time; faceParamsKey says what is in it
        [coreKind, sourceShown, groupFace, faceParamsKey],
    );
    /** The socket of an input its control draws beside itself (`sockets.ts`). */
    const socketAt = useCallback((portId: string): ReactNode => {
        const port = drawn.has(portId) && node.ports.find((one) => one.direction === 'input' && one.id === portId);
        return port ? <Jack {...socketProps(port, 'input')} name={port.name} /> : null;
    }, [drawn, node.ports, socketProps]);

    // What the parts of a card are given stays the same thing while it says the same: choosing a card draws its frame, not what is on it.
    const coreOutputs = useMemo(
        () => (coreKind ? coreKind.out.filter((port) => !isMappedOutput(coreKind.id, port.name) && !panelShows(coreKind.id, port.name)) : []),
        [coreKind],
    );
    const dynamicPlugin = node.pluginId?.startsWith(CORE_PLUGIN_PREFIX) ? getDynamicPlugin(node.pluginId) : undefined;
    const dynamicManifest = useMemo(
        () => (dynamicPlugin && node.pluginId ? manifestForDynamic(node.pluginId, dynamicPlugin) : undefined),
        [dynamicPlugin, node.pluginId],
    );
    /** What makes a Picture card's reference slot the socket of its input: a wire lands on it (`CorePictureRefs.tsx`). */
    const slotSocket = useCallback((portId: string) => {
        const port = node.ports.find((p) => p.id === portId);
        return {
            'data-node-id': node.id,
            'data-port-id': portId,
            'data-port-type': port?.type,
            'data-port-connected': hasConnection(portId) || undefined,
            'data-port-aimed': rest.aimed(portId) || undefined,
            onMouseUp: (e: React.MouseEvent) => handlePortMouseUp(portId, e),
            onMouseEnter: () => handlePortMouseEnter(portId),
            onMouseLeave: handlePortMouseLeave,
        };
    }, [node.id, node.ports, hasConnection, rest, handlePortMouseUp, handlePortMouseEnter, handlePortMouseLeave]);
    /** What makes a control of a device the socket of its output: its cable starts there (`DeviceFace.tsx`). */
    const controlSocket = useCallback((portId: string) => ({
        ...slotSocket(portId),
        'data-port-connected': hasConnection(portId) || undefined,
        onMouseDown: (e: React.MouseEvent) => handlePortMouseDown(portId, e),
    }), [slotSocket, hasConnection, handlePortMouseDown]);

    // For schematic nodes, render the component directly without wrapper
    if (isSchematic) {
        const nodeRoot = (child: ReactNode) => (
            <NodeRestContext value={rest}><SocketContext value={socketAt}>
                <div data-canvas-node-root={node.id} style={{ display: 'contents' }} onMouseDown={handleCardMouseDown} onClick={handleCardClick} onMouseUp={handleCardMouseUp}>{child}</div>
            </SocketContext></NodeRestContext>
        );
        switch (node.type) {
            case 'speaker':
                return nodeRoot(<SpeakerNode {...schematicProps} />);
            case 'output-panel':
                return nodeRoot(<OutputPanelNode {...schematicProps} />);
            case 'input-panel':
                return nodeRoot(<InputPanelNode {...schematicProps} />);
            case 'container':
                return nodeRoot(<ContainerNode {...schematicProps} dials={groupFace ?? NONE} />);
            case 'add':
            case 'subtract':
                return nodeRoot(<MathNode {...schematicProps} />);
        }
    }

    // Standard nodes with wrapper
    const onFace = (portId: string) => {
        // A wired input always shows, and so does one that takes the cable in the hand, so it can be wired before it is of use.
        if (hasConnection(portId) || rest.aimed(portId)) return true;
        if (isMorphPlace(coreKind?.id, portId)) return false;
        if (!fit?.all.has(portId) && !inputOfUse(portId)) return false;
        if (!faceParams || !coreKind) return true;
        const port = coreKind.in.find((p) => p.name === portId);
        if (!port) return true;
        if (PLUGIN_OWN.has(port.name)) return false;
        return !isPluginParam(coreKind, port) || faceParams.has(port.name);
    };
    // A Picture card draws its picture's sockets (the picture, `said`) on the picture's own row, not above it,
    // and its references' sockets as its slots, above the words. A Photo's sockets sit on its frame's edge too.
    const onCoreCard = coreKind && node.pluginId?.startsWith(CORE_PLUGIN_PREFIX) && getDynamicPlugin(node.pluginId) && coreParts();
    const pictureGenerator = onCoreCard ? generatorOf(coreKind) : null;
    const photo = onCoreCard && coreKind.id === PHOTO_KIND;
    const video = onCoreCard && VIDEO_KINDS.has(coreKind.id);
    // A track of sound: the timeline keeps its time, so its card has no clock to wire.
    const soundTrack = onCoreCard && coreKind.id === TRACK_KIND && !node.ports.some((port) => port.id === 'clock');
    const isSlot = (portId: string) => pictureGenerator !== null && pictureGenerator.images.some((port) => port.name === portId);
    // The words' socket sits at the field's left edge: the field says the input, wired or typed, once.
    const onField = (portId: string) => pictureGenerator !== null && (portId === pictureGenerator.prompt?.name || pictureGenerator.files.some((port) => port.name === portId));
    const inputPorts = node.ports.filter(p => p.direction === 'input' && !drawn.has(p.id) && onFace(p.id) && !isSlot(p.id) && !onField(p.id));
    // Notes are what an instrument is wired by first.
    const takesNotes = (id: string) => coreKind?.in.find((port) => port.name === id)?.type === 'note';
    inputPorts.sort((a, b) => Number(takesNotes(b.id)) - Number(takesNotes(a.id)));
    const onPictureRow = (portId: string) => (pictureGenerator !== null && [pictureGenerator.made.name, pictureGenerator.said?.name].includes(corePortName(portId))) || Boolean(photo) || Boolean(video) || (Boolean(soundTrack) && portId === 'audio');
    // What a device's own controls send starts at the control, on its drawing (`DeviceFace.tsx`).
    const onDevice = (portId: string) => isMappedOutput(coreKind?.id, portId) || (drawnOutputs.has(portId) && coreKind?.id === 'midi.in');
    // A fader between two moods has one free output to start from, not sixteen.
    const freeOutput = coreKind?.id === MORPH_KIND ? node.ports.find((port) => isMorphPlace(MORPH_KIND, port.id) && port.direction === 'output' && !hasConnection(port.id))?.id : undefined;
    const startsHere = (portId: string) => (isMorphPlace(coreKind?.id, portId) ? (portId === freeOutput && (isOpen || fit?.all.has(portId))) || rest.aimed(portId) : fit?.all.has(portId));
    // One that shows only once wired (a `keys.in`'s rows) shows too while a cable that could start there is in the hand.
    const outputOnFace = (portId: string) => startsHere(portId) || hasConnection(portId) || outputShownAtRest(coreKind?.id, corePortName(portId), coreKind?.clock === 'job');
    const outputPorts = node.ports.filter(p => p.direction === 'output' && !onPictureRow(p.id) && !onDevice(p.id) && outputOnFace(p.id));
    // An output of such a fader is called what the dial it turns is, once each has a socket of its own.
    const turnedBy = coreKind?.id === MORPH_KIND ? new Map([...connections.values()].flatMap((conn) => (conn.sourceNodeId === node.id ? [[conn.sourcePortId, portWords(conn.targetPortId)] as const] : []))) : undefined;
    const outputSocket = (port: GraphNode['ports'][number]) => renderPort({ ...port, name: turnedBy ? ((isOpen || turnedBy.size === 1) && turnedBy.get(port.id)) || 'Dials' : port.name }, 'output');
    // The outputs the old app bundled (a keyboard's rows), picked up as one from a handle under the sockets.
    const cableParts = coreKind ? coreParts()?.cables : undefined;
    const bundled = cableParts && coreKind ? cableParts.bundleOutputs(coreKind) : [];
    const bundleHandle = cableParts && bundled.length > 1
        ? <cableParts.BundleHandle key=":bundle" nodeId={node.id} outputs={bundled} kind={cableParts.bundleColour(coreKind, bundled)} />
        : null;

    // M5: resolve the DISPLAY definition — prefers the OPEN dynamic plugin (set via
    // node.pluginId) so an AI-authored node shows its own name; falls back to the
    // closed `type` for ordinary built-ins. Title-cased type is the last resort.
    const displayDefinition = resolveNodeDefinition(node);
    const headerTitle = <CardTitle nodeId={node.id} name={
        (!node.named && deviceName) ||
        (node.name ??
        (node.pluginId !== undefined
            ? displayDefinition.name
            : node.type.charAt(0).toUpperCase() + node.type.slice(1)))
    } />;

    // Invariant #4a: a non-modal "(missing plugin)" badge when this node degraded
    // to a passthrough stub — a hosted plugin missing/incompatible on load, or one
    // that faulted at runtime. Engine-derived (`node.data.pluginLoadError`, off the
    // undo history); clears automatically when the plugin resolves again. Renders
    // for ANY node type via the shared NodeShell header (a held note beats a glitch:
    // the project stays open and the player sees what's missing).
    // A plugin held back in Safe Mode is silent or passes its sound like a
    // stopped one, but it has not failed: its face says why, so the header
    // gets no "missing or crashed" badge.
    const coreHeld = corePlugin?.state === 'held';
    const coreStopped = corePlugin?.state === 'stopped' || corePlugin?.state === 'missing' || coreHeld;
    const pluginDegraded = (node.data as { pluginLoadError?: boolean }).pluginLoadError === true || (coreStopped && !coreHeld);
    const degradedWhy = hosted && corePlugin
        ? corePlugin.state === 'missing'
            ? `${hosted.name} is not on this computer: the node keeps its values and ${hosted.instrument ? 'is silent' : 'lets its sound through'}.`
            : `${hosted.name} stopped${corePlugin.said ? ` (${corePlugin.said})` : ''}: ${hosted.instrument ? 'it is silent' : 'its sound passes through'}. Restart it from the node or the Bench.`
        : 'This plugin is missing or crashed — audio is passing through. It will reconnect when the plugin returns (rescan your plugins).';
    // The state is a word in a tinted pill, never a round mark: the title
    // gives way (ellipsis) before the pill does.
    const degradedWord = corePlugin?.state === 'missing' ? 'Missing' : corePlugin?.state === 'stopped' ? 'Stopped' : 'Error';
    const headerTitleNode: ReactNode = pluginDegraded ? (
        <span className="node-plugin-degraded-title">
            <span className="node-plugin-degraded-title__text">{headerTitle}</span>
            <StatusPill
                status="warn"
                className="node-plugin-error-pill"
                title={degradedWhy}
                aria-label="Plugin missing or crashed"
            >
                {degradedWord}
            </StatusPill>
        </span>
    ) : (
        headerTitle
    );

    const coreForHeader = coreKind && !pictureGenerator ? coreParts() : null;
    const downstreamMake = coreForHeader ? <coreForHeader.CoreMakeDownstream nodeId={node.id} /> : null;
    // A written node's one pill (Allow, Doesn't build), or Stopped on any node the engine stopped: in the header,
    // where a node's one action goes, so the card keeps its height.
    const nodePill = coreForHeader && coreKind ? <coreForHeader.CoreNodePill nodeId={node.id} kind={coreKind} /> : null;
    const renderNodeContent = () => {
        // The core's parts come with its lazy chunk (`core/coreMode.ts`), loaded before a kind can resolve.
        const core = coreKind ? coreParts() : null;
        if (!coreKind || !core) return renderFace();
        const { CoreDrivenList, CoreFace, CoreLivePanel, CoreOutputs, CorePictureCard } = core;
        // A device's outputs are drawn lit on its controls, not listed again.
        // What a live panel shows itself (a recorder's clock, a microphone's meter) is not read out again.
        // A core kind with no face of its own: the generic core face.
        const dynamic = dynamicPlugin;
        const outputs = coreOutputs;
        // A kind that makes pictures from words: the Picture card, with the inputs a wire drives under it.
        const generator = generatorOf(coreKind);
        if (dynamic && dynamicManifest && generator) {
            const shownOutputs = outputs.filter((port) => port.name !== generator.made.name && port.name !== generator.said?.name && !JOB_OUTPUTS.has(port.name));
            const sockets = node.ports.filter((port) => port.direction === 'output' && onPictureRow(port.id)).map((port) => renderPort({ ...port, hideExternalLabel: true }, 'output'));
            const fieldSocket = (name: string | undefined) => {
                const port = node.ports.find((each) => each.direction === 'input' && each.id === name && onFace(each.id));
                return port ? renderPort({ ...port, hideExternalLabel: true }, 'input') : undefined;
            };
            const fileSockets = new Map(generator.files.map((port) => [port.name, fieldSocket(port.name)]));
            // What the card shows itself is not listed again: its references, as slots, and its words, in the field.
            const own = new Set([...[...generator.images, ...generator.files].map((port) => port.name), generator.prompt?.name ?? '']);
            return <><CorePictureCard node={node} kind={coreKind} generator={generator} manifest={dynamicManifest} sockets={sockets} promptSocket={fieldSocket(generator.prompt?.name)} fileSockets={fileSockets} socket={slotSocket} /><CoreDrivenList node={node} kind={coreKind} skip={own} /><CoreOutputs nodeId={node.id} outputs={shownOutputs} /></>;
        }
        // On a Photo and on live video one socket stands at rest, the picture's, centred on the frame. What the engine
        // said of it is its hint; that socket shows once a wire takes it, and while the card is pointed at or
        // focused, to start one.
        const frameSockets = () => node.ports.filter((port) => port.direction === 'output').map((port) => {
            const socket = renderPort({ ...port, hideExternalLabel: true }, 'output');
            if (port.id === 'picture') return socket;
            return <span key={port.id} className="core-photo-card__more-socket" data-socket-at-rest={hasConnection(port.id) ? 'shown' : 'hidden'}>{socket}</span>;
        });
        // A Photo: the picture alone, its sockets on the frame's edge.
        if (dynamic && photo) {
            return <><core.CorePhotoCard node={node} sockets={frameSockets()} /><CoreDrivenList node={node} kind={coreKind} /></>;
        }
        if (dynamic && soundTrack) {
            const sockets = node.ports.filter((port) => onPictureRow(port.id)).map((port) => renderPort({ ...port, hideExternalLabel: true }, 'output'));
            return <core.TrackFace id={node.id} sockets={sockets} />;
        }
        if (dynamic && node.pluginId && sourceShown) {
            return <core.CoreWrittenSource node={node} kind={coreKind} />;
        }
        if (dynamic && dynamicManifest) {
            return <><CoreLivePanel kind={coreKind.id} node={node} plugin={Boolean(coreKind.plugin)} socket={controlSocket} sockets={video ? frameSockets() : undefined} /><CoreFace node={node} manifest={dynamicManifest} kind={coreKind} /><CoreOutputs nodeId={node.id} outputs={outputs} /></>;
        }
        return <>{renderFace()}<CoreDrivenList node={node} kind={coreKind} skip={drawn} /><CoreOutputs nodeId={node.id} outputs={outputs} /></>;
    };

    const renderFace = () => {
        // M6: an AI-authored code node carries an OPEN `pluginId` resolving to a
        // dynamic plugin with `ui:'auto'` + the node's REAL compiled params. Render
        // those via the FREE AutoParamPanel (the wasm code-node identity).
        if (node.pluginId !== undefined) {
            const dynamic = getDynamicPlugin(node.pluginId);
            if (dynamic) {
                const dynManifest = manifestForDynamic(node.pluginId, dynamic);
                if (dynManifest.ui === 'auto') {
                    return <AutoParamPanel node={node} manifest={dynManifest} />;
                }
            }
        }
        switch (node.type) {
            case 'multiplier':
                return <MultiplierNode node={node} />;
            default: {
                // Additive manifest fallback: any node type WITHOUT a bespoke
                // React component (ui:'auto') gets the FREE AutoParamPanel UI
                // derived from its manifest — this is how a
                // node renders with no hand-written component.
                const manifest = manifestFor(node.type);
                if (manifest.ui === 'auto') {
                    return <AutoParamPanel node={node} manifest={manifest} />;
                }
                return <div>Unknown node type</div>;
            }
        }
    };

    const renderPort = (port: GraphNode['ports'][number], side: 'input' | 'output') => {
        // GATED port (declared but not engine-wired yet): render it visibly inert
        // — dimmed, a "why" tooltip, and NO pointer handlers — so a player can't
        // start/land a connection that would silently do nothing. It stays in the
        // DOM so it lights up the instant its routing lands; `landing.ts`
        // refuses it as a belt-and-braces guard.
        if (port.disabled) {
            return (
                <PortRow
                    key={port.id}
                    side={side}
                    kind={port.type === 'audio' ? 'audio' : 'control'}
                    connected={false}
                    hideLabel={!!port.hideExternalLabel}
                    label={port.name}
                    className="is-disabled"
                    title={port.disabledReason}
                    // The REASON is the socket's whole accessible name here.
                    // Overriding only `title` left assistive tech reading an
                    // inert port as "…drag to connect, or press Enter" — an
                    // instruction it will not obey. Latent (no built-in ships a
                    // gated port today) but the affordance is kept on purpose.
                    aria-label={port.disabledReason ?? `${port.name} — not wired yet`}
                    aria-disabled={true}
                    data-node-id={node.id}
                    data-port-id={port.id}
                    data-port-type={port.type}
                    data-port-disabled="true"
                />
            );
        }
        return (
            <PortRow
                key={port.id}
                side={side}
                {...socketProps(port, side)}
                hideLabel={!!port.hideExternalLabel}
                label={port.name}
            />
        );
    };

    return (
        <NodeRestContext value={rest}>
        <NodeFrame
            data-canvas-node-root={node.id}
            position={node.position}
            dragging={isDragging}
            className={`node ${node.type}${isSelected || isOpen ? ' is-in-hand' : ''}${coreStopped ? ' is-watchdog-bypassed' : ''}${corePlugin?.editor ? ' is-window-open' : ''}`}
            data-plugin-state={corePlugin?.state}
            onDoubleClick={hosted ? (event) => {
                // A double-click on the card opens the plugin's own editor, or brings it
                // forward; on a control, a field or a port it stays theirs.
                if ((event.target as Element).closest('button, input, select, textarea, [role="slider"], .oj-knob, [data-port-id]')) return;
                event.stopPropagation();
                void focusEditor(node.id);
            } : undefined}
            // What is a picture itself is seen from far away as it is.
            data-as-drawn={device?.look || pictureGenerator || photo || video ? '' : undefined}
            onMouseDown={handleCardMouseDown}
            onClick={handleCardClick}
            onMouseUp={handleCardMouseUp}
            onMouseEnter={handleNodeMouseEnter}
            onMouseLeave={handleNodeMouseLeave}
        >
            <NodeShell
                title={headerTitleNode}
                className={[device?.look && 'is-device', isRefusing && 'deletion-attempted', aimedAt && 'hover-connecting'].filter(Boolean).join(' ') || undefined}
                data-lane={lane.tint ? (lane.chosen ? 'chosen' : 'open') : undefined}
                style={lane.tint ? { '--track-tint': lane.tint } as React.CSSProperties : undefined}
                headerAction={<>
                    {/* A node whose changes a worker's job below has not made yet: one small Make, in the header,
                        so the node keeps its height and its wires stay where they are when it comes and goes. A
                        Picture card has its own Make. */}
                    {nodePill}
                    {downstreamMake}
                    {coreKind?.switched && <EffectSwitch node={node} mutes={isSource(coreKind)} />}
                    {hosted ? <Hint {...HINTS.pluginWindow} hint={corePlugin?.editor ? 'Close plugin window' : 'Open plugin window'}><button
                    type="button"
                    className="oj-node__window"
                    aria-label={`${corePlugin?.editor ? 'Close' : 'Open'} ${hosted.name} window`}
                    aria-pressed={corePlugin?.editor === true}
                    disabled={corePlugin !== undefined && corePlugin.state !== 'running'}
                    onMouseDown={(event) => event.stopPropagation()}
                    onClick={(event) => { event.stopPropagation(); void toggleEditor(node.id); }}
                ><span aria-hidden="true">↗</span></button></Hint> : undefined}
                </>}
                selected={isSelected}
                dragging={isDragging}
                agentPending={isAgentPending}
                headerProps={{ onMouseDown: handleHeaderMouseDown }}
                inputs={inputPorts.map((port) => renderPort(port, 'input'))}
                outputs={bundleHandle ? [...outputPorts.map(outputSocket), bundleHandle] : outputPorts.map(outputSocket)}
            >
                <SocketContext value={socketAt}>{renderNodeContent()}</SocketContext>
            </NodeShell>
        </NodeFrame>
        </NodeRestContext>
    );
});
