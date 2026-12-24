/**
 * Node Canvas - Main canvas with pan/zoom, box selection, and node rendering
 */

import { useCallback, useRef, useState, useEffect, useLayoutEffect, useMemo } from 'react';
import { flushSync } from 'react-dom';
import type { Position, Connection, GraphNode } from '../../engine/types';
import { useGraphStore, getNodeDimensions, type NodeBounds } from '../../store/graphStore';
import { useCanvasStore } from '../../store/canvasStore';
import { useUIFeedbackStore } from '../../store/uiFeedbackStore';
import { liveBinding } from '../../core/liveBinding';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { nodeName } from '../../engine/registry';
import { attachStage, land, pinchThrough } from './flight';
import { openSongs } from '../Songs/door';
import { attachTouch } from './touch';
import { carriesFiles } from '../../utils/droppedFiles';
import { getPortPosition as calculatePortPosition } from '../../utils/portPositions';
import { useScrollCapture, type ScrollData } from '../../hooks/useScrollCapture';
import { ToolRing, type OpenRing } from '../Ring/ToolRing';
import { cardTools } from './cardTools';
import { useGlide } from './glide';
import { liveAmong } from '../../motion/live';
import { nameCard } from '../Nodes/naming';
import { goInside } from './goInside';
import { openAsk } from '../Ask/openAsk';
import { canvasBox, nodeOnScreen } from '../Ask/onScreen';
import { registerAll } from '../../store/commandRegistry';
import { canvasActions, canvasVerbs, unplugWires } from './canvasVerbs';
import { announce } from '../../a11y/announce';
import { NodeWrapper } from '../Nodes/NodeWrapper';
import { beginConnectionFrom, completeConnectionAt } from '../Nodes/connectionVerbs';
import { switchEffects } from '../Nodes/switchEffects';
import { landings } from '../Nodes/landing';
import { bundleGeometry, getHintState, Hint, type CableBundleWire } from '@openjammer/oj-ui';
import { dropTargetAt, isPaper, useBundleDrag } from './bundleDrag';
import { MoveTag } from './MoveTag';
import { nearestCable } from './nearestCable';
import { farness, paintedAt } from './farness';
import { drawnSize } from './levelBounds';
import { showAll, showFocused } from './showWhole';
import { endIn, nearestIn, shareSockets } from './sharedSocket';
import { LiveBundle, LiveCable, LooseCable } from './LiveCable';
import { cardsDrawn, waysAround, type CableRun, type CableWay, type WaysFound } from './cableWays';
import type { CableFeed } from './cableSignal';
import { stepBack } from './cardRoom';
import { useIntoCable } from './intoCable';
import { leanWhileCarried, tilt, useLean } from './leanIn';
import { feelPresses } from './pressed';
import { stepAside } from './stepAside';
import { PresenceOverlay } from '../Collab/PresenceOverlay';
import { registerBindingSet } from '../../keymap/registry';
import { runHistory } from '../../keymap/history';
import { setKeysMode } from '../../core/coreKeys';
import { useCorePresence } from '../../core/corePresenceStore';
import './NodeCanvas.css';
import { HINTS } from '../../hints';
import { useFollowsDock } from '../Dock/dockMotion';
import { pressSpace } from '../../core/toggleTransport';
import { coreParts } from '../../core/coreParts';
import { leaveInside, nodeKeys } from '../Nodes/selectedNodeKeys';

/** A take dragged out of a Picture card (`core/corePhotos.ts`, where it is made). */
const TAKE_DRAG_TYPE = 'application/x-oj-take';
import { useCoreRuntime } from '../../core/coreRuntime';
import { useSteps } from '../../steps/view';
import { useCoreLibraryPanel } from '../../core/coreLibraryPanel';
import { BLOB_DRAG_TYPE } from '../../core/nodeKeys';
import { whenKept } from '../../core/keptDrag';

/**
 * Editing commands that must reach the canvas in EVERY mode, not just config
 * mode — they are chords, not notes. See the comment at their handler below.
 */
/**
 * ONE sentence for one event (U10). A cable in the air can be let go from four
 * places — the socket's own `Escape`, the global Escape cascade, a click on empty
 * paper, and a mouse-up that landed on nothing — and three of them used to do it
 * in silence while the fourth said "Cable dropped." "Released" rather than
 * "dropped" because a cable *dropped on a port* is the successful landing.
 */
const CABLE_RELEASED = 'Cable released.';
const CABLE_OUT = 'Cable pulled out.';
/** Let go this close to its socket, in screen pixels, a cable goes back in. */
const BACK_IN = 48;

const COMMAND_ACTIONS = new Set([
    'edit.undo', 'edit.redo', 'canvas.copy', 'canvas.paste', 'canvas.selectAll', 'canvas.duplicate', 'canvas.group', 'canvas.ungroup',
]);

interface SelectionBox {
    startX: number;
    startY: number;
    currentX: number;
    currentY: number;
}

/** The card a press lands on. Every face marks its root, whatever it is drawn with. */
function cardUnder(target: EventTarget): GraphNode | undefined {
    const id = (target as Element).closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot;
    return id ? useGraphStore.getState().nodes.get(id) : undefined;
}

export function NodeCanvas() {
    const AddonAsks = coreParts()?.AddonAsks;
    const canvasRef = useRef<HTMLDivElement>(null);
    // The level in view, as `flight.ts` moves it: what cuts it off, its paper, what the camera moves, and its cards.
    const stageRef = useRef<HTMLDivElement>(null);
    const paperRef = useRef<HTMLDivElement>(null);
    const worldRef = useRef<HTMLDivElement>(null);
    const contentRef = useRef<HTMLDivElement>(null);
    const [ring, setRing] = useState<OpenRing | null>(null);
    const rings = useRef(0);
    const [selectionBox, setSelectionBox] = useState<SelectionBox | null>(null);

    // The right button on the paper: a drag moves the canvas, a click asks there.
    const [rightClickStart, setRightClickStart] = useState<Position | null>(null);
    const rightClickMoved = useRef(false);

    // Track if Ctrl was held when starting selection box (for port selection mode)
    const selectionBoxCtrlHeld = useRef(false);


    // Canvas navigation store (simplified - just track which node we're viewing)
    const currentViewNodeId = useCanvasNavigationStore((s) => s.currentViewNodeId);
    const exitToParent = useCanvasNavigationStore((s) => s.exitToParent);

    // Graph store - use flat structure helpers to get nodes/connections at current view level
    const getNodesAtLevel = useGraphStore((s) => s.getNodesAtLevel);
    const getConnectionsAtLevel = useGraphStore((s) => s.getConnectionsAtLevel);
    const allNodes = useGraphStore((s) => s.nodes);
    const allConnections = useGraphStore((s) => s.connections);

    // Determine which nodes/connections to render based on current view
    const placed = useMemo(() => {
        const nodeArray = getNodesAtLevel(currentViewNodeId);
        return new Map(nodeArray.map(n => [n.id, n]));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- allNodes is the reactivity trigger: getNodesAtLevel reads the store via get(), so this memo must recompute when the nodes Map identity changes
    }, [currentViewNodeId, getNodesAtLevel, allNodes]);
    const isDraggingCards = useCanvasStore((s) => s.isDragging);
    const nodes = useGlide(placed, isDraggingCards);

    const connections = useMemo(() => {
        const connArray = getConnectionsAtLevel(currentViewNodeId);
        return new Map(connArray.map(c => [c.id, c]));
        // eslint-disable-next-line react-hooks/exhaustive-deps -- allConnections is the reactivity trigger: getConnectionsAtLevel reads the store via get(), so this memo must recompute when the connections Map identity changes
    }, [currentViewNodeId, getConnectionsAtLevel, allConnections]);
    const selectedConnectionIds = useGraphStore((s) => s.selectedConnectionIds);
    // Read high, because the canvas EDIT VERBS below need it and the collab
    // presence effect further down needs the same subscription.
    const selectedNodeIds = useGraphStore((s) => s.selectedNodeIds);
    const selectConnection = useGraphStore((s) => s.selectConnection);
    const clearSelection = useGraphStore((s) => s.clearSelection);
    const selectNodesInRect = useGraphStore((s) => s.selectNodesInRect);

    // Canvas store
    const pan = useCanvasStore((s) => s.pan);
    const zoom = useCanvasStore((s) => s.zoom);
    const painted = paintedAt(zoom);
    const isPanning = useCanvasStore((s) => s.isPanning);
    const setPanning = useCanvasStore((s) => s.setPanning);
    const setDragging = useCanvasStore((s) => s.setDragging);
    const panBy = useCanvasStore((s) => s.panBy);
    const zoomTo = useCanvasStore((s) => s.zoomTo);
    const screenToCanvas = useCanvasStore((s) => s.screenToCanvas);
    const isConnecting = useCanvasStore((s) => s.isConnecting);
    const connectingFrom = useCanvasStore((s) => s.connectingFrom);
    const startConnecting = useCanvasStore((s) => s.startConnecting);
    const stopConnecting = useCanvasStore((s) => s.stopConnecting);
    const ghostMode = useCanvasStore((s) => s.ghostMode);
    const toggleGhostMode = useCanvasStore((s) => s.toggleGhostMode);
    const fitToNodes = useCanvasStore((s) => s.fitToNodes);
    const followDock = useFollowsDock<HTMLButtonElement>();
    const setCanvasRect = useCanvasStore((s) => s.setCanvasRect);
    const canvasRect = useCanvasStore((s) => s.canvasRect);
    // Whether the project has been read: until then no cards does not mean that there are none.
    const [read, setRead] = useState(false);
    useEffect(() => { void liveBinding().then(() => setRead(true)); }, []);

    const refreshCanvasRect = useCallback(() => {
        const element = canvasRef.current;
        if (!element) return useCanvasStore.getState().canvasRect;
        const rect = element.getBoundingClientRect();
        const next = { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
        const current = useCanvasStore.getState().canvasRect;
        if (current.left !== next.left || current.top !== next.top ||
            current.width !== next.width || current.height !== next.height) {
            setCanvasRect(next);
        }
        return next;
    }, [setCanvasRect]);

    useEffect(() => {
        const element = canvasRef.current;
        if (!element) return;
        const updateRect = () => { refreshCanvasRect(); };
        const surfaceRoot = element.closest('[data-surface-root]');
        updateRect();
        const frame = requestAnimationFrame(updateRect);
        const observer = new ResizeObserver(updateRect);
        observer.observe(element);
        window.addEventListener('resize', updateRect);
        window.addEventListener('scroll', updateRect, true);
        surfaceRoot?.addEventListener('transitionend', updateRect);
        surfaceRoot?.addEventListener('animationend', updateRect);
        return () => {
            cancelAnimationFrame(frame);
            observer.disconnect();
            window.removeEventListener('resize', updateRect);
            window.removeEventListener('scroll', updateRect, true);
            surfaceRoot?.removeEventListener('transitionend', updateRect);
            surfaceRoot?.removeEventListener('animationend', updateRect);
        };
    }, [refreshCanvasRect]);

    // Presence: publish the local cursor / selection / view level to the people
    // of the other pages on the same engine (`corePresence.ts`). No-ops when
    // nobody else is there.
    const collabActive = useCorePresence((s) => s.active);
    const publishCursor = useCorePresence((s) => s.setCursor);
    const publishSelection = useCorePresence((s) => s.setSelection);
    const publishViewNode = useCorePresence((s) => s.setViewNode);

    // Mouse position state is updated only while connecting for the temporary cable.
    // For the cables it was moved with: until it moves, a new one has not left its socket.
    const [mousePos, setMousePos] = useState<{ at: Position; moving: unknown } | null>(null);
    const lastPanPos = useRef<Position>({ x: 0, y: 0 });

    // Get port position in canvas coordinates for a given node and port
    // Used for box selection of ports
    const getPortCanvasPositionForSelection = useCallback((node: { id: string; position: Position; ports: { id: string; position?: { x: number; y: number } }[] }, portId: string): Position | null => {
        // First try DOM query for actual port position (more accurate)
        const portElement = canvasRef.current?.querySelector(
            `[data-node-id="${CSS.escape(node.id)}"][data-port-id="${CSS.escape(portId)}"]`
        ) as HTMLElement | null;

        if (portElement && canvasRef.current) {
            const canvasRect = canvasRef.current.getBoundingClientRect();
            const portRect = portElement.getBoundingClientRect();

            const screenX = portRect.left + portRect.width / 2;
            const screenY = portRect.top + portRect.height / 2;

            const canvasX = (screenX - canvasRect.left - pan.x) / zoom;
            const canvasY = (screenY - canvasRect.top - pan.y) / zoom;

            return { x: canvasX, y: canvasY };
        }

        // Fallback: the ONE port-geometry home (utils/portPositions), so the
        // marquee and the cables can never disagree about where a socket is.
        const graphNode = useGraphStore.getState().nodes.get(node.id);
        if (!graphNode) return null;
        return calculatePortPosition(graphNode, portId);
    }, [pan, zoom]);

    // The verbs by name, for whoever types or says them.
    useEffect(() => registerAll(canvasActions()), []);

    /** The tools of a card, around the hand. What it points at is chosen, unless it is among what is. */
    const openRing = useCallback((node: GraphNode, at: Position, by: OpenRing['by']) => {
        const graph = useGraphStore.getState();
        if (!graph.selectedNodeIds.has(node.id)) graph.selectNode(node.id);
        const tools = cardTools(node, { ...canvasVerbs, ask: () => openAsk({ at: useCanvasStore.getState().screenToCanvas(at) }) });
        setRing({
            id: ++rings.current,
            title: nodeName(node),
            at,
            by,
            tools,
            ground: {
                room: canvasBox,
                follow: (from, moved) => {
                    const spot = useCanvasStore.getState().screenToCanvas(from);
                    const stops = [
                        useCanvasStore.subscribe(({ canvasToScreen }) => moved(canvasToScreen(spot))),
                        useGraphStore.subscribe((now) => !now.nodes.has(node.id) && moved(null)),
                    ];
                    return () => stops.forEach((stop) => stop());
                },
            },
        });
    }, []);
    const ringGone = useCallback((id: number) => setRing((now) => (now?.id === id ? null : now)), []);
    /** The hand went on past the ring: the canvas is what it wanted to move. */
    const panFromRing = useCallback((at: Position) => {
        rightClickMoved.current = true;
        setRightClickStart(at);
    }, []);

    // The mouse has opened the ring already, and a finger does it by staying.
    const handleContextMenu = useCallback((e: React.MouseEvent) => e.preventDefault(), []);
    useEffect(() => attachTouch(canvasRef.current!, (target, at) => {
        const node = cardUnder(target);
        if (node) openRing(node, at, 'press');
        else openAsk({ at: screenToCanvas(at) });
    }), [openRing, screenToCanvas]);

    // Handle mouse down (start panning or box selection)
    const handleMouseDown = useCallback((e: React.MouseEvent) => {
        // The right button: on a card its tools, on the paper a pan or, let go in place, an ask.
        if (e.button === 2) {
            e.preventDefault();
            const at = { x: e.clientX, y: e.clientY };
            const node = cardUnder(e.target);
            if (node) {
                openRing(node, at, 'hold');
                return;
            }
            setRightClickStart(at);
            rightClickMoved.current = false;
            return;
        }

        // Middle mouse button or Alt + left click for panning
        if (e.button === 1 || (e.button === 0 && e.altKey)) {
            e.preventDefault();
            setPanning(true);
            lastPanPos.current = { x: e.clientX, y: e.clientY };
            return;
        }

        // Left click on empty canvas - start box selection
        // Check for all node and port classes (standard and schematic)
        // The union must always be EVERY node-root + port class currently mounted on
        // the canvas (Invariant B). oj-ui classes are added additively as nodes migrate;
        // legacy classes are dropped only after their last emitter is gone.
        const isNodeOrPort = (e.target as HTMLElement).closest(
            '.node, .schematic-node, .oj-node-frame, .oj-node, ' +
                '.oj-port, .oj-port-row'
        );
        if (e.button === 0 && !isNodeOrPort) {
            clearSelection();
            // A click on empty paper discards an armed cable. For a keyboard
            // player that gesture had no other feedback at all, so it says so.
            if (useCanvasStore.getState().isConnecting) announce(CABLE_RELEASED);
            stopConnecting();

            // Track if Ctrl is held (for port selection mode)
            selectionBoxCtrlHeld.current = e.ctrlKey;

            // Start box selection
            const canvasPos = screenToCanvas({ x: e.clientX, y: e.clientY });
            setSelectionBox({
                startX: canvasPos.x,
                startY: canvasPos.y,
                currentX: canvasPos.x,
                currentY: canvasPos.y
            });
            setDragging(true);
        }
    }, [setPanning, setDragging, clearSelection, stopConnecting, screenToCanvas, openRing]);

    // Throttle presence cursor broadcasts to one per animation frame.
    const cursorPublishScheduled = useRef(false);
    const cursorPublishFrame = useRef<number | null>(null);
    useEffect(() => () => {
        if (cursorPublishFrame.current !== null) cancelAnimationFrame(cursorPublishFrame.current);
        cursorPublishFrame.current = null;
        cursorPublishScheduled.current = false;
    }, []);

    /** Where the pointer last was over the canvas (screen), for a paste where the pointer is. */
    const pointerRef = useRef<Position | null>(null);

    // Handle mouse move
    const handleMouseMove = useCallback((e: React.MouseEvent) => {
        pointerRef.current = { x: e.clientX, y: e.clientY };
        // Broadcast cursor position (in canvas coords) to collaborators, throttled.
        if (collabActive && !cursorPublishScheduled.current) {
            cursorPublishScheduled.current = true;
            const screen = { x: e.clientX, y: e.clientY };
            cursorPublishFrame.current = requestAnimationFrame(() => {
                cursorPublishScheduled.current = false;
                publishCursor(screenToCanvas(screen));
            });
        }

        // Only update state when connecting (for temp connection line)
        if (isConnecting) {
            setMousePos({ at: { x: e.clientX, y: e.clientY }, moving: connectingFrom });
        }

        // Right-click drag panning
        if (rightClickStart) {
            const dx = e.clientX - rightClickStart.x;
            const dy = e.clientY - rightClickStart.y;

            // If moved more than threshold, it's a drag (pan the canvas)
            if (Math.abs(dx) > 3 || Math.abs(dy) > 3) {
                rightClickMoved.current = true;
                setDragging(true);
                panBy({ x: dx, y: dy });
                setRightClickStart({ x: e.clientX, y: e.clientY });
            }
        }

        if (isPanning) {
            const dx = e.clientX - lastPanPos.current.x;
            const dy = e.clientY - lastPanPos.current.y;
            panBy({ x: dx, y: dy });
            lastPanPos.current = { x: e.clientX, y: e.clientY };
        }

        // Update box selection and select nodes in real-time
        if (selectionBox) {
            const canvasPos = screenToCanvas({ x: e.clientX, y: e.clientY });
            const newBox = {
                ...selectionBox,
                currentX: canvasPos.x,
                currentY: canvasPos.y
            };
            setSelectionBox(newBox);

            // Live selection - select nodes as the box changes
            const width = newBox.currentX - newBox.startX;
            const height = newBox.currentY - newBox.startY;
            if (Math.abs(width * zoom) > 5 || Math.abs(height * zoom) > 5) {
                selectNodesInRect({
                    x: Math.min(newBox.startX, newBox.currentX),
                    y: Math.min(newBox.startY, newBox.currentY),
                    width: Math.abs(width),
                    height: Math.abs(height)
                }, drawnSize);
            }
        }
    }, [isPanning, panBy, setDragging, selectionBox, screenToCanvas, rightClickStart, selectNodesInRect, isConnecting, connectingFrom, collabActive, publishCursor, zoom]);

    // A cable that was pulled out runs back into its output; until it has, the engine may still show it wired.
    /** Where a cable was taken by its body (canvas points), not by its socket. */
    const takenAt = useRef<{ wire: string; at: Position } | null>(null);
    const [loose, setLoose] = useState<{ ids: ReadonlySet<string>; start: Position; end: Position; kind: Connection['type'] } | null>(null);
    /** Pull out the cable of these wires, let go on paper `at` a place away from where it was `taken` (canvas points). Whether it is out. */
    const pullOut = useCallback((ids: readonly string[], taken: Position, at: Position): boolean => {
        const cable = useGraphStore.getState().connections.get(ids[0] ?? '');
        if (!cable || Math.hypot(at.x - taken.x, at.y - taken.y) * zoom < BACK_IN) return false;
        const source = nodes.get(cable.sourceNodeId);
        const start = source && getPortCanvasPositionForSelection(source, cable.sourcePortId);
        if (start) setLoose({ ids: new Set(ids), start, end: at, kind: cable.type });
        unplugWires(ids);
        return true;
    }, [nodes, getPortCanvasPositionForSelection, zoom]);

    // Handle mouse up
    const handleMouseUp = useCallback((e?: React.MouseEvent) => {
        setPanning(false);
        setDragging(false);

        // Let go where it was pressed: ask there.
        if (rightClickStart) {
            if (!rightClickMoved.current) {
                // What is picked goes on the chosen cable, unless this is about another place.
                if (!(e?.target as Element | undefined)?.closest('.oj-cable-group.is-selected')) useGraphStore.setState({ selectedConnectionIds: new Set() });
                openAsk({ at: screenToCanvas(rightClickStart) });
            }
            setRightClickStart(null);
            rightClickMoved.current = false;
        }

        // Complete box selection - check for ports first (if Ctrl held), then nodes
        if (selectionBox) {
            const width = selectionBox.currentX - selectionBox.startX;
            const height = selectionBox.currentY - selectionBox.startY;

            // Only select if dragged more than 5 pixels
            if (Math.abs(width * zoom) > 5 || Math.abs(height * zoom) > 5) {
                const rect = {
                    minX: Math.min(selectionBox.startX, selectionBox.currentX),
                    maxX: Math.max(selectionBox.startX, selectionBox.currentX),
                    minY: Math.min(selectionBox.startY, selectionBox.currentY),
                    maxY: Math.max(selectionBox.startY, selectionBox.currentY)
                };

                // Only check for ports if Ctrl was held when starting the selection
                if (selectionBoxCtrlHeld.current) {
                    const selectedPorts: { nodeId: string; portId: string }[] = [];

                    nodes.forEach(node => {
                        node.ports.forEach(port => {
                            const pos = getPortCanvasPositionForSelection(node, port.id);
                            if (pos && pos.x >= rect.minX && pos.x <= rect.maxX &&
                                pos.y >= rect.minY && pos.y <= rect.maxY) {
                                selectedPorts.push({ nodeId: node.id, portId: port.id });
                            }
                        });
                    });

                    if (selectedPorts.length > 0) {
                        // Ports found - start connecting with them (they follow cursor)
                        startConnecting(selectedPorts);
                        setSelectionBox(null);
                        selectionBoxCtrlHeld.current = false;
                        return;
                    }
                }

                // Normal node selection (no Ctrl or no ports found)
                selectNodesInRect({
                    x: rect.minX,
                    y: rect.minY,
                    width: Math.abs(width),
                    height: Math.abs(height)
                }, drawnSize);
            }

            setSelectionBox(null);
            selectionBoxCtrlHeld.current = false;
        }

        // Cancel connection if mouseup happens on empty canvas (not on a valid port)
        // This runs after port mouseup handlers, so if isConnecting is still true,
        // it means the connection wasn't completed on a port
        // Note: We use requestAnimationFrame instead of setTimeout(0) for more reliable
        // timing with React's synthetic events
        if (isConnecting) {
            // On paper, away from every card, a cable taken out of its input is out. On a card it was a miss.
            const at = e && isPaper(e.target) ? screenToCanvas({ x: e.clientX, y: e.clientY }) : null;
            requestAnimationFrame(() => {
                // The mouse came up somewhere that is not a port: the drag is
                // over and the cable goes with it. Say so rather than having the
                // wire simply vanish.
                const { isConnecting: stillInHand, pendingDisconnect, connectingFrom: held } = useCanvasStore.getState();
                if (!stillInHand) return;
                stopConnecting();
                // A cable that was plugged in is there again. A new one springs back into its socket.
                const fresh = e && !pendingDisconnect ? held?.[0] : undefined;
                const owner = fresh && nodes.get(fresh.nodeId);
                const start = owner && getPortCanvasPositionForSelection(owner, fresh!.portId);
                if (start) setLoose({ ids: new Set(), start, end: screenToCanvas({ x: e!.clientX, y: e!.clientY }), kind: owner.ports.find((port) => port.id === fresh!.portId)?.type ?? 'control' });
                // The card it was let go on has said why it does not go in there.
                if (e && !at) return;
                const card = held?.[0] && nodes.get(held[0].nodeId);
                const from = takenAt.current?.wire === pendingDisconnect ? takenAt.current?.at : card && getPortCanvasPositionForSelection(card, held[0]!.portId);
                announce(at && from && pendingDisconnect && pullOut([pendingDisconnect], from, at) ? CABLE_OUT : CABLE_RELEASED);
            });
        }
    }, [setPanning, setDragging, selectionBox, selectNodesInRect, rightClickStart, screenToCanvas, isConnecting, stopConnecting, nodes, startConnecting, getPortCanvasPositionForSelection, zoom, pullOut]);

    // Handle what is dragged over the canvas
    const handleDragOver = useCallback((e: React.DragEvent) => {
        // A sample, a take dragged out of a Picture card, or files.
        if (e.dataTransfer.types.includes(BLOB_DRAG_TYPE) || e.dataTransfer.types.includes(TAKE_DRAG_TYPE) || carriesFiles(e.dataTransfer)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
        }
    }, []);

    // Handle what is dropped on the canvas
    const handleDrop = useCallback(async (e: React.DragEvent) => {
        // A sound of the library goes into the card it is let go on, or becomes one.
        const blob = e.dataTransfer.getData(BLOB_DRAG_TYPE);
        if (blob) {
            e.preventDefault();
            const binding = useCoreRuntime.getState().binding;
            if (!binding) return;
            const at = useCanvasStore.getState().screenToCanvas({ x: e.clientX - 120, y: e.clientY - 20 });
            const card = (e.target as Element).closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot;
            const holder = useCanvasNavigationStore.getState().currentViewNodeId;
            whenKept(blob, (constant) => void coreParts()?.placeSound(binding, constant, at, holder, card));
            return;
        }
        // A take dragged out of a Picture card becomes a Photo node that starts from it.
        const take = e.dataTransfer.getData(TAKE_DRAG_TYPE);
        if (take) {
            e.preventDefault();
            const binding = useCoreRuntime.getState().binding;
            const dropTake = coreParts()?.dropTakeOnCanvas;
            const hash = (JSON.parse(take) as { picture?: string }).picture;
            if (!binding || !dropTake || !hash) return;
            const at = useCanvasStore.getState().screenToCanvas({ x: e.clientX - 100, y: e.clientY - 20 });
            // The level the take was let go at, with where: the canvas may show another by the time it is kept.
            const holder = useCanvasNavigationStore.getState().currentViewNodeId;
            const id = await dropTake(binding, hash, at, holder);
            if (id && useCanvasNavigationStore.getState().currentViewNodeId === holder) useGraphStore.setState({ selectedNodeIds: new Set([id]), selectedConnectionIds: new Set() });
            return;
        }
        // Files from the computer or the shelf, each the node that opens it.
        if (carriesFiles(e.dataTransfer)) {
            e.preventDefault();
            const at = useCanvasStore.getState().screenToCanvas({ x: e.clientX - 100, y: e.clientY - 20 });
            // The drag and the level are read now: both may be others once this waits.
            const target = e.target as Element;
            const wire = target.closest('.oj-cable-group')?.querySelector<SVGElement>('[data-wire]')?.dataset.wire;
            const card = target.closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot;
            void coreParts()?.dropFiles(e.dataTransfer, at, useCanvasNavigationStore.getState().currentViewNodeId, { wire, card });
            return;
        }
    }, []);

    // Handle wheel for zoom and two-finger trackpad pan
    // Uses standardized scroll capture to prevent propagation and handle touchpad/mouse correctly
    const handleCanvasScroll = useCallback((data: ScrollData) => {
        // Pinch-to-zoom gesture (ctrlKey/metaKey set by browser for pinch gestures)
        if (data.isPinch) {
            const liveRect = refreshCanvasRect();
            // As much as the fingers moved; a notch of a wheel is one tenth.
            const factor = Math.exp(-Math.max(-10, Math.min(10, data.deltaY)) / 100);
            if (pinchThrough(factor, data.target)) return;
            zoomTo(zoom * factor, {
                x: data.clientX - liveRect.left,
                y: data.clientY - liveRect.top,
            });
            return;
        }

        // Two-finger trackpad pan - pans in all directions (horizontal, vertical, diagonal)
        // This allows natural panning with two fingers on laptop trackpads
        panBy({ x: -data.deltaX, y: -data.deltaY });
    }, [zoom, zoomTo, panBy, refreshCanvasRect]);

    // Attach scroll capture to canvas
    const { ref: scrollCaptureRef } = useScrollCapture<HTMLDivElement>({
        onScroll: handleCanvasScroll,
        capture: true, // Block all scrolling, handle custom zoom/pan
    });

    // Handle keyboard shortcuts using keybindings store
    useEffect(() => {
        function handleKeyDown(e: KeyboardEvent, actionId?: string) {
            // ESC Key - Unified escape behavior (works in all modes)
            if (actionId === 'canvas.escape') {
                // A menu that was open closed with this key: nothing else does.
                const taken = e.defaultPrevented;
                e.preventDefault();

                // Priority 1: Cancel box selection
                if (selectionBox) {
                    setSelectionBox(null);
                    return;
                }

                /*
                 * Priority 2: Cancel connection in progress.
                 *
                 * This path is reached whenever focus is NOT on the socket that
                 * armed the cable — press `Enter`, `Tab` away, `Escape` — and it
                 * used to drop the cable in silence, leaving the live region
                 * still saying "…armed. Move to another card's socket…". The
                 * player is then told they are holding something they are not,
                 * which is HA-07's shape inside the feature built to close it.
                 */
                if (useCanvasStore.getState().isConnecting) {
                    stopConnecting();
                    announce(CABLE_RELEASED);
                    return;
                }

                // Priority 3: Clear node/connection selection
                const graphState = useGraphStore.getState();
                if (graphState.selectedNodeIds.size > 0 || graphState.selectedConnectionIds.size > 0) {
                    clearSelection();
                    return;
                }

                // Priority 4: Exit current node level (like Q key)
                if (currentViewNodeId !== null) {
                    exitToParent();
                    return;
                }

                // Priority 5: the line of steps, the library, whichever is open, then the help panel
                if (taken || useSteps.getState().stepOut()) return;
                if (useCoreLibraryPanel.getState().open) useCoreLibraryPanel.getState().close();
                else if (getHintState().explain) window.dispatchEvent(new CustomEvent('openjammer:toggle-help'));
                return;
            }

            // 1 to 9: that keyboard on, or none.
            const keyNum = parseInt(e.key, 10);
            if (!isNaN(keyNum) && keyNum >= 1 && keyNum <= 9) {
                e.preventDefault();
                setKeysMode(keyNum);
                return;
            }

            // The tools of what is chosen, or with nothing chosen an ask, where the hand is not needed.
            if (actionId === 'canvas.tools') {
                e.preventDefault();
                const last = [...useGraphStore.getState().selectedNodeIds].pop();
                const node = last ? useGraphStore.getState().nodes.get(last) : undefined;
                const card = node && nodeOnScreen(node.id);
                if (card) openRing(node, { x: card.left + card.width / 2, y: card.top + card.height / 2 }, 'key');
                else {
                    const { left, top, width, height } = useCanvasStore.getState().canvasRect;
                    openAsk({ at: useCanvasStore.getState().screenToCanvas({ x: left + width / 2, y: top + height / 3 }) });
                }
                return;
            }

            // Delete/Backspace always works - delete what is selected
            if (actionId === 'edit.delete' || actionId === 'canvas.deleteBackspace') {
                e.preventDefault();
                canvasVerbs.remove();
                return;
            }

            // While a keyboard is on, `core/coreKeys.ts` takes its notes before this: what arrives here is a shortcut in every mode.
            if (COMMAND_ACTIONS.has(actionId ?? '')) {
                // History is the same handler Studio binds (`keymap/history.ts`).
                if (runHistory(actionId ?? '', e, true)) return;

                if (actionId === 'canvas.copy') {
                    e.preventDefault();
                    canvasVerbs.copy();
                    return;
                }

                if (actionId === 'canvas.paste') {
                    e.preventDefault();
                    canvasVerbs.paste(pointerRef.current ? useCanvasStore.getState().screenToCanvas(pointerRef.current) : undefined);
                    return;
                }

                if (actionId === 'canvas.selectAll') {
                    e.preventDefault();
                    canvasVerbs.selectAll();
                    return;
                }

                if (actionId === 'canvas.duplicate') {
                    e.preventDefault();
                    canvasVerbs.duplicate();
                    return;
                }

                if (actionId === 'canvas.group' || actionId === 'canvas.ungroup') {
                    e.preventDefault();
                    const binding = useCoreRuntime.getState().binding;
                    if (useGraphStore.getState().selectedNodeIds.size) void (actionId === 'canvas.group' ? binding?.groupSelected() : binding?.ungroupSelected());
                    return;
                }
            }

            // The level grammar, the same on all three surfaces: `E` goes in, `Q` comes out.
            if (actionId === 'canvas.exitLevel') {
                // Out of a written node's source first, as out of a group.
                if (leaveInside() || stepBack()) {
                    e.preventDefault();
                    return;
                }
                if (currentViewNodeId !== null) {
                    e.preventDefault();
                    exitToParent();
                    return;
                }
                // One step further back is all the songs.
                openSongs();
                e.preventDefault();
                return;
            }

            if (actionId === 'canvas.confirmNode') {
                // Enter on the one node selected: its one action (a written node's Allow). Otherwise the key is not
                // the canvas's, and a focused control keeps its own Enter.
                const selectedIds = Array.from(useGraphStore.getState().selectedNodeIds);
                const onControl = e.target instanceof Element && e.target.closest('button, a, [role="button"], [role="slider"], [data-port-id]');
                if (selectedIds.length === 1 && !onControl && nodeKeys(selectedIds[0]!)?.enter?.()) e.preventDefault();
                return;
            }

            if (actionId === 'canvas.switchEffect') {
                if (switchEffects(useGraphStore.getState().selectedNodeIds)) e.preventDefault();
                return;
            }

            if (actionId === 'canvas.renameNode') {
                const [chosen, another] = useGraphStore.getState().selectedNodeIds;
                if (!chosen || another) return;
                e.preventDefault();
                nameCard(chosen);
                return;
            }

            if (actionId === 'canvas.enterNode') {
                // None chosen: the one the pointer is on.
                const at = pointerRef.current;
                const under = at && !useGraphStore.getState().selectedNodeIds.size && document.elementFromPoint(at.x, at.y)?.closest<HTMLElement>('[data-canvas-node-root]')?.dataset.canvasNodeRoot;
                if (under) useGraphStore.getState().selectNode(under);
                const selectedIds = Array.from(useGraphStore.getState().selectedNodeIds);
                // Use fresh state to avoid stale closure issues.
                const selectedNode = selectedIds.length === 1 ? useGraphStore.getState().nodes.get(selectedIds[0]) : undefined;
                if (selectedNode) goInside(selectedNode);
                e.preventDefault();
                return;
            }

            if (actionId === 'canvas.transport' && !e.repeat) {
                e.preventDefault();
                pressSpace();
                return;
            }

            if (actionId === 'view.ghostMode') {
                e.preventDefault();
                toggleGhostMode();
                return;
            }

            if (actionId === 'view.zoomIn' || actionId === 'view.zoomOut') {
                e.preventDefault();
                const state = useCanvasStore.getState();
                state.zoomTo(state.zoom * (actionId === 'view.zoomIn' ? 1.1 : 0.9), {
                    x: state.canvasRect.width / 2,
                    y: state.canvasRect.height / 2,
                });
                return;
            }

            if (actionId === 'view.resetView') {
                e.preventDefault();
                showAll();
                return;
            }

            if (actionId === 'canvas.multiConnect') {
                // Ctrl+A while hovering over a port - select all ports of same type on that node
                const hoverTarget = useCanvasStore.getState().hoverTarget;

                if (e.ctrlKey && hoverTarget?.portId && hoverTarget?.portType && hoverTarget?.portDirection) {
                    e.preventDefault();

                    const graphNodes = useGraphStore.getState().nodes;
                    const node = graphNodes.get(hoverTarget.nodeId);
                    if (!node) return;

                    // Find all ports matching type AND direction on this node
                    const matchingPorts = node.ports.filter(
                        p => p.type === hoverTarget.portType &&
                             p.direction === hoverTarget.portDirection
                    );

                    if (matchingPorts.length > 0) {
                        // Start connecting with all matching ports
                        startConnecting(
                            matchingPorts.map(p => ({ nodeId: node.id, portId: p.id }))
                        );
                    }
                    return;
                }

                // If already dragging a connection, expand to include all empty ports of same type/direction
                const { isConnecting, connectingFrom } = useCanvasStore.getState();
                if (isConnecting && connectingFrom && connectingFrom.length > 0) {
                    e.preventDefault();

                    const graphNodes = useGraphStore.getState().nodes;
                    const graphConnections = useGraphStore.getState().connections;

                    // Build set of already-connected port keys
                    const existingKeys = new Set(connectingFrom.map(s => `${s.nodeId}:${s.portId}`));

                    // Get unique source nodes and their port types from current selection
                    const nodePortInfo = new Map<string, { type: string; direction: string }>();
                    for (const source of connectingFrom) {
                        const node = graphNodes.get(source.nodeId);
                        if (!node) continue;
                        const port = node.ports.find(p => p.id === source.portId);
                        if (port) {
                            nodePortInfo.set(source.nodeId, { type: port.type, direction: port.direction });
                        }
                    }

                    // Expand: add all other empty ports of same type/direction from those nodes
                    const expandedSources = [...connectingFrom];
                    for (const [nodeId, portInfo] of nodePortInfo) {
                        const node = graphNodes.get(nodeId);
                        if (!node) continue;

                        const matchingPorts = node.ports.filter(
                            p => p.type === portInfo.type && p.direction === portInfo.direction
                        );

                        for (const port of matchingPorts) {
                            const key = `${nodeId}:${port.id}`;
                            if (existingKeys.has(key)) continue; // Already included

                            // Check if port is empty (not connected)
                            const hasConnection = Array.from(graphConnections.values()).some(conn =>
                                (portInfo.direction === 'output'
                                    ? conn.sourceNodeId === nodeId && conn.sourcePortId === port.id
                                    : conn.targetNodeId === nodeId && conn.targetPortId === port.id)
                            );

                            if (!hasConnection) {
                                expandedSources.push({ nodeId, portId: port.id });
                                existingKeys.add(key);
                            }
                        }
                    }

                    if (expandedSources.length > connectingFrom.length) {
                        startConnecting(expandedSources);
                    }
                    return;
                }

                // Fallback: Get all selected nodes (original behavior)
                const selectedIds = useGraphStore.getState().selectedNodeIds;
                const graphNodes = useGraphStore.getState().nodes;
                const graphConnections = useGraphStore.getState().connections;

                if (selectedIds.size >= 1) {
                    e.preventDefault();

                    // Build array of all empty output ports from all selected nodes
                    const allSources: { nodeId: string; portId: string }[] = [];

                    for (const nodeId of selectedIds) {
                        const node = graphNodes.get(nodeId);
                        if (!node) continue;

                        // Get all output ports (both audio and control)
                        const outputPorts = node.ports.filter(p => p.direction === 'output');

                        // Filter to only empty (unconnected) ports
                        const emptyOutputs = outputPorts.filter(port => {
                            const hasConnection = Array.from(graphConnections.values()).some(
                                conn => conn.sourceNodeId === nodeId && conn.sourcePortId === port.id
                            );
                            return !hasConnection;
                        });

                        for (const port of emptyOutputs) {
                            allSources.push({ nodeId, portId: port.id });
                        }
                    }

                    if (allSources.length > 0) {
                        startConnecting(allSources);
                    }
                }
                return;
            }

            // `canvas.enterNode` (`E`) and `canvas.exitLevel` (`Q`) are handled
            // ABOVE the gate — §4's level grammar is not a config-mode feature.
        }

        const actions = [
            'canvas.enterNode', 'canvas.exitLevel', 'canvas.confirmNode', 'canvas.renameNode', 'canvas.switchEffect',
            'canvas.escape', 'canvas.tools', 'edit.delete', 'canvas.deleteBackspace',
            'canvas.transport', 'view.ghostMode', 'edit.undo', 'edit.redo',
            'canvas.copy', 'canvas.paste', 'canvas.multiConnect',
            'canvas.selectAll', 'canvas.duplicate', 'canvas.group', 'canvas.ungroup', 'view.zoomIn', 'view.zoomOut', 'view.resetView',
        ];
        const unregister = registerBindingSet({
            id: 'node-canvas',
            scope: 'surface',
            surface: 'canvas',
            entries: [
                ...actions.map((actionId) => ({
                    actionId,
                    run: (event: KeyboardEvent) => {
                        handleKeyDown(event, actionId);
                        return event.defaultPrevented;
                    },
                })),
            ],
        });
        return unregister;
        // eslint-disable-next-line react-hooks/exhaustive-deps -- stable window listeners by design: selectionBox (frequently-changing local state read via closure) intentionally omitted so the handlers are not torn down/re-added mid-keystroke; clearSelection/stopConnecting are stable Zustand actions
    }, [toggleGhostMode, startConnecting, exitToParent, allNodes, currentViewNodeId, openRing]);

    // Collaboration presence (U23): publish current view level + node selection
    // whenever they change. No-op when no session is active.
    useEffect(() => {
        if (!collabActive) return;
        publishViewNode(currentViewNodeId);
    }, [collabActive, currentViewNodeId, publishViewNode]);

    useEffect(() => {
        if (!collabActive) return;
        publishSelection(Array.from(selectedNodeIds));
    }, [collabActive, selectedNodeIds, publishSelection]);

    // Cache for port positions - invalidated when pan/zoom/nodes change
    // This prevents expensive DOM queries on every render for every connection
    const portPositionCache = useRef<Map<string, Position>>(new Map());
    // Every socket element by `node:port`, read in ONE pass over the canvas and
    // dropped with the cache. A `querySelector` per cable end scanned the whole
    // DOM twice per wire: on a 1,000-node patch an edit spent over half a second
    // there (measured with a CPU profile, `e2e/perf/core-values.spec.ts`).
    const portElementIndex = useRef<Map<string, HTMLElement> | null>(null);
    const contentRectForPorts = useRef<DOMRect | null>(null);
    const findPortElement = useCallback((nodeId: string, portId: string): HTMLElement | null => {
        if (!portElementIndex.current) {
            const index = new Map<string, HTMLElement>();
            canvasRef.current?.querySelectorAll<HTMLElement>('[data-node-id][data-port-id]').forEach((element) => {
                const key = `${element.dataset.nodeId}:${element.dataset.portId}`;
                // The first in document order, as `querySelector` would find.
                if (!index.has(key)) index.set(key, element);
            });
            portElementIndex.current = index;
        }
        return portElementIndex.current.get(`${nodeId}:${portId}`) ?? null;
    }, []);
    const [portLayoutVersion, setPortLayoutVersion] = useState(0);
    const lastPanZoom = useRef({ pan, zoom });

    // Invalidate cache when pan/zoom changes
    useEffect(() => {
        if (lastPanZoom.current.pan.x !== pan.x ||
            lastPanZoom.current.pan.y !== pan.y ||
            lastPanZoom.current.zoom !== zoom) {
            portPositionCache.current.clear();
            portElementIndex.current = null;
            contentRectForPorts.current = null;
            lastPanZoom.current = { pan, zoom };
        }
    }, [pan, zoom]);

    // Also invalidate cache when nodes change (positions may have changed)
    useEffect(() => {
        portPositionCache.current.clear();
        portElementIndex.current = null;
        contentRectForPorts.current = null;
    }, [allNodes]);

    const measureSockets = useCallback(() => {
        portPositionCache.current.clear();
        portElementIndex.current = null;
        contentRectForPorts.current = null;
        setPortLayoutVersion((version) => version + 1);
    }, []);

    // Connections render before nodes, so the first render pass of a mount or a
    // node add can only use fallback math. This runs AFTER the DOM is committed
    // but BEFORE the browser paints, so the re-render it schedules is flushed
    // synchronously and the very first painted frame already has cables measured
    // off the real sockets. As a rAF this was one frame late — visible as cables
    // snapping from the card corner into the well on every add. (Design for
    // instant: the player watches the change land, never a correction.)
    useLayoutEffect(() => measureSockets(), [nodes, connections.size, measureSockets]);

    useEffect(() => feelPresses(), []);
    useEffect(() => stepAside(measureSockets), [measureSockets]);

    // Cable anchors can move without a graph mutation when a node's content or
    // loaded font changes its measured box. Observe the rendered node roots and
    // republish the cached layout after either event.
    useEffect(() => {
        const observer = new ResizeObserver(measureSockets);
        canvasRef.current?.querySelectorAll('[data-canvas-node-root]').forEach((element) => {
            // Schematic nodes use a display:contents marker; observe their actual,
            // resizable visual root. NodeFrame roots are observed directly.
            observer.observe(element.firstElementChild ?? element);
        });
        let cancelled = false;
        void document.fonts?.ready.then(() => {
            if (!cancelled) measureSockets();
        });
        return () => {
            cancelled = true;
            observer.disconnect();
        };
    }, [nodes, measureSockets]);

    useLayoutEffect(() => attachStage({ clip: stageRef.current!, paper: paperRef.current!, world: worldRef.current! }), []);
    // The new level is in the DOM and not on screen yet: from here it is flown to.
    useLayoutEffect(() => land(), [currentViewNodeId]);

    // Get port position for connection rendering
    // Uses cached positions or DOM query for accurate positions, falls back to math calculation
    const getPortPosition = useCallback((nodeId: string, portId: string): Position | null => {
        const cacheKey = `${nodeId}:${portId}`;

        // Check cache first
        const cached = portPositionCache.current.get(cacheKey);
        if (cached) {
            return cached;
        }

        // Try DOM query for actual port position (more accurate for schematic nodes)
        const portElement = findPortElement(nodeId, portId);

        if (portElement && contentRef.current) {
            // Read once per invalidation, with the socket index: the canvas does not move between cables.
            contentRectForPorts.current ??= contentRef.current.getBoundingClientRect();
            const content = contentRectForPorts.current;
            const scale = content.width / contentRef.current.offsetWidth || zoom;
            // Against the level as it is drawn, also while it is flown through.
            // A cable of several wires goes into the card at one socket, and from there to the dials under it.
            const goesIn = (portElement.dataset.goesIn && findPortElement(nodeId, portElement.dataset.goesIn)) || portElement;
            const rect = goesIn.getBoundingClientRect();
            const position = { x: (rect.left + rect.width / 2 - content.left) / scale, y: (rect.top + rect.height / 2 - content.top) / scale };
            portPositionCache.current.set(cacheKey, position);
            return position;
        }

        // Fall back to math-based calculation
        const node = allNodes.get(nodeId);
        if (!node) return null;
        return calculatePortPosition(node, portId);
    }, [allNodes, zoom, findPortElement]);

    /*
     * What a cable carries is asked of the engine only while the cable is in
     * sight, and none of it renders: `LiveCable` draws it.
     */
    const engineRuns = useCoreRuntime((s) => s.hub !== null);
    const feedsOf = useCallback((wires: readonly Pick<Connection, 'sourceNodeId' | 'sourcePortId'>[], start: Position, end: Position): CableFeed[] | null => {
        const margin = 80;
        const [left, right] = [Math.min(start.x, end.x), Math.max(start.x, end.x)].map((x) => x * zoom + pan.x);
        const [top, bottom] = [Math.min(start.y, end.y), Math.max(start.y, end.y)].map((y) => y * zoom + pan.y);
        if (right! < -margin || bottom! < -margin || left! > canvasRect.width + margin || top! > canvasRect.height + margin) return null;
        const parts = engineRuns ? coreParts()?.cables : null;
        return !parts ? [] : [...new Set(wires.flatMap((wire) => parts.cableFeed(allNodes, allConnections, wire) ?? []))];
    }, [engineRuns, allNodes, allConnections, zoom, pan, canvasRect]);

    // The cable a hand has taken out of its input: the hand draws it.
    const unplugged = useCanvasStore((s) => s.pendingDisconnect);

    /*
     * Bundled cables (`docs/bundled-cables.md`): the wires of this
     * level between the same two nodes are drawn as one rope. Worked out once
     * per change of the wires, in one pass; null until the core's lazy chunk is
     * here, when every wire is drawn on its own.
     */
    const cableLayout = useMemo(() => {
        const parts = coreParts()?.cables;
        return parts ? parts.cablesOf(connections.values()) : null;
    }, [connections]);

    const selectWires = useCallback((ids: readonly string[]) => {
        useGraphStore.setState({ selectedNodeIds: new Set(), selectedConnectionIds: new Set(ids) });
    }, []);

    // A press on a cable: a click chooses it (its own handler); moved past a few pixels, it is picked up.
    const ropeTakenAt = useRef<Position>({ x: 0, y: 0 });
    const pressRope = useCallback((rope: { sourceNodeId: string; type: Connection['type']; wires: readonly Connection[] }, event: React.MouseEvent, onClick?: () => void) => {
        if (event.button !== 0) return;
        const parts = coreParts()?.cables;
        const ids = rope.wires.map((wire) => wire.id);
        event.stopPropagation();
        if (!parts?.movable(ids)) return;
        const from = { x: event.clientX, y: event.clientY };
        const onMove = (move: MouseEvent) => {
            if (Math.hypot(move.clientX - from.x, move.clientY - from.y) < 5) return;
            stop();
            const [one, another] = rope.wires;
            if (one && !another) {
                // One wire is in hand as it is when its socket was pressed, and lands where that would.
                const card = allNodes.get(one.targetNodeId);
                if (!card) return;
                takenAt.current = { wire: one.id, at: screenToCanvas(from) };
                beginConnectionFrom(card, one.targetPortId, one.id);
                return;
            }
            ropeTakenAt.current = screenToCanvas(from);
            useBundleDrag.getState().pick(parts.ropeInHand(rope.sourceNodeId, rope.wires), rope.type, { x: move.clientX, y: move.clientY });
        };
        const stop = () => {
            window.removeEventListener('mousemove', onMove, true);
            window.removeEventListener('mouseup', clicked, true);
        };
        const clicked = () => { stop(); onClick?.(); };
        window.addEventListener('mousemove', onMove, true);
        window.addEventListener('mouseup', clicked, true);
    }, [allNodes, screenToCanvas]);

    // The bundle in hand: a cable being moved, or one from a handle.
    const bundleInHand = useBundleDrag((s) => s.bundle);

    // Every card where it is drawn, but for those in a hand: cables go around them (`cableWays.ts`).
    const [waysFound] = useState<WaysFound>(() => ({ cards: '', of: new Map() }));
    const ways = useMemo(() => {
        if (!contentRef.current) return new Map<string, CableWay>();
        const cards = cardsDrawn(contentRef.current);
        const run = (key: string, wires: readonly Connection[]): CableRun[] => {
            const ends = wires.flatMap((wire) => {
                const start = getPortPosition(wire.sourceNodeId, wire.sourcePortId);
                const end = getPortPosition(wire.targetNodeId, wire.targetPortId);
                return start && end ? [{ start, end }] : [];
            });
            if (!ends.length) return [];
            const { ropeStart, ropeEnd } = bundleGeometry(ends);
            return [{ key, start: ropeStart, end: ropeEnd, from: wires[0]!.sourceNodeId, to: wires[0]!.targetNodeId }];
        };
        return waysAround(cableLayout
            ? [...cableLayout.single.flatMap((wire) => run(wire.id, [wire])), ...cableLayout.ropes.flatMap((rope) => run(rope.key, rope.wires))]
            : [...connections.values()].flatMap((wire) => run(wire.id, [wire])), cards, waysFound, isDraggingCards ? selectedNodeIds : undefined);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- portLayoutVersion is the cache-bust renderConnection has too: the cards are read from the DOM
    }, [cableLayout, connections, getPortPosition, portLayoutVersion, isDraggingCards, selectedNodeIds, waysFound]);

    // Cables that share a socket lie side by side in it, but for the one that is out of it.
    const sharedSockets = useMemo(() => {
        const out = new Set([...(bundleInHand?.wires ?? []), ...(loose?.ids ?? []), unplugged]);
        const ends = (wires: readonly Connection[]) => wires.flatMap((wire) => {
            if (out.has(wire.id)) return [];
            const start = getPortPosition(wire.sourceNodeId, wire.sourcePortId);
            const end = getPortPosition(wire.targetNodeId, wire.targetPortId);
            return start && end ? [{ start, end }] : [];
        });
        return shareSockets([
            ...(cableLayout?.single ?? []).map((wire) => ({ key: wire.id, wires: ends([wire]), past: ways.get(wire.id)?.at(-1) })),
            ...(cableLayout?.ropes ?? []).map((rope) => ({ key: rope.key, wires: ends(rope.wires), past: ways.get(rope.key)?.at(-1) })),
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps -- portLayoutVersion is the cache-bust renderConnection has too: getPortPosition reads an untracked cache
    }, [cableLayout, getPortPosition, portLayoutVersion, bundleInHand, loose, unplugged, ways]);

    const renderConnection = useCallback((conn: Connection) => {
        if (conn.id === unplugged || loose?.ids.has(conn.id)) return null;
        const startPos = getPortPosition(conn.sourceNodeId, conn.sourcePortId);
        const socket = getPortPosition(conn.targetNodeId, conn.targetPortId);

        if (!startPos || !socket) return null;
        const endPos = endIn(sharedSockets, conn.id, socket);

        const isSelected = selectedConnectionIds.has(conn.id);

        return (
            <LiveCable
                key={conn.id}
                start={startPos}
                end={endPos}
                way={ways.get(conn.id)}
                feeds={feedsOf([conn], startPos, endPos)}
                kind={conn.type}
                selected={isSelected}
                onSelect={() => selectConnection(conn.id)}
                onTake={(event) => pressRope({ sourceNodeId: conn.sourceNodeId, type: conn.type, wires: [conn] }, event)}
                data-wire={conn.id}
            />
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps -- portLayoutVersion is a deliberate cache-bust: getPortPosition reads the portPositionCache ref (untracked), so this callback must change identity when the cache is invalidated after DOM paint, or cables render with stale anchor positions
    }, [getPortPosition, feedsOf, sharedSockets, ways, pressRope, unplugged, loose, selectedConnectionIds, selectConnection, portLayoutVersion]);

    /*
     * Where the wires of a rope all end in one socket, as on a card at rest,
     * they are one cable to the eye: taken by that socket, all of it comes. A
     * click there arms the socket, as any other. Of several cables in it, the
     * one under the pointer comes.
     */
    const pressSocket = useCallback((event: React.MouseEvent) => {
        takenAt.current = null;
        const { nodeId, portId, goesIn } = (event.target as HTMLElement).closest<HTMLElement>('[data-port-id]')?.dataset ?? {};
        const node = nodeId && allNodes.get(nodeId);
        // Taken by a dial's own socket, the one wire there comes.
        if (!node || !portId || goesIn || useCanvasStore.getState().isConnecting) return;
        const socket = getPortPosition(nodeId, portId);
        const nearest = socket && nearestIn(sharedSockets, socket, screenToCanvas({ x: event.clientX, y: event.clientY }));
        if (nearest && event.button === 0 && allConnections.has(nearest)) {
            event.stopPropagation();
            beginConnectionFrom(node, portId, nearest);
            return;
        }
        const rope = cableLayout?.ropes.find((one) => (!nearest || one.key === nearest) && one.wires.some((wire) => wire.targetNodeId === nodeId && wire.targetPortId === portId));
        if (!rope || !coreParts()?.cables.movable(rope.wires.map((wire) => wire.id))) return;
        const here = (wire: Connection) => {
            const end = getPortPosition(wire.targetNodeId, wire.targetPortId);
            return socket && end && Math.hypot(end.x - socket.x, end.y - socket.y) < 1;
        };
        if (rope.wires.every(here)) pressRope(rope, event, () => beginConnectionFrom(node, portId));
    }, [allNodes, allConnections, cableLayout, sharedSockets, getPortPosition, screenToCanvas, pressRope]);

    // A bundle in hand follows the pointer; let go on a node, it is wired there as one edit.
    useEffect(() => {
        if (!bundleInHand) return;
        // A bundle in hand drops a cable armed before it (Enter on a socket): one release lands one of them, never both.
        if (useCanvasStore.getState().isConnecting) {
            useCanvasStore.getState().stopConnecting();
            announce(CABLE_RELEASED);
        }
        const drag = useBundleDrag.getState();
        const onMove = (event: MouseEvent) => {
            drag.move(event.clientX, event.clientY);
            const [target, binding, parts] = [dropTargetAt(event.clientX, event.clientY), useCoreRuntime.getState().binding, coreParts()?.cables];
            const sockets = target && binding && parts ? parts.bundleAims(binding, bundleInHand, target.node, target.port) : [];
            const { over } = useBundleDrag.getState();
            if (over?.node !== target?.node || over?.sockets.join() !== sockets.join()) useBundleDrag.setState({ over: target && { node: target.node, sockets } });
        };
        const onUp = (event: MouseEvent) => {
            const bundle = useBundleDrag.getState().bundle;
            useBundleDrag.getState().clear();
            const binding = useCoreRuntime.getState().binding;
            const target = dropTargetAt(event.clientX, event.clientY);
            const parts = coreParts()?.cables;
            if (!bundle || !binding || !parts) return;
            if (!target) {
                const out = bundle.wires.length > 0 && isPaper(event.target) && pullOut(bundle.wires, ropeTakenAt.current, screenToCanvas({ x: event.clientX, y: event.clientY }));
                announce(out ? CABLE_OUT : CABLE_RELEASED);
                return;
            }
            if (bundle.wires.length) useGraphStore.setState({ selectedConnectionIds: new Set() });
            // Let go where it was, or on the card it comes from, it is only back.
            const back = [bundle.source, useGraphStore.getState().connections.get(bundle.wires[0] ?? '')?.targetNodeId].includes(target.node);
            void parts.dropBundle(binding, bundle, target.node, target.port).then((wired) => {
                if (wired || back) return;
                announce(CABLE_RELEASED);
                useUIFeedbackStore.getState().flashNode(target.node, 'cable');
            });
        };
        // Escape puts the bundle down and does nothing else: not the Escape ladder (leaving a group, clearing the selection).
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            useBundleDrag.getState().clear();
        };
        // The window lost: the release may never come here, so a later one must not drop it.
        const onBlur = () => useBundleDrag.getState().clear();
        // Caught on the way down: a socket under the drop stops the release from bubbling, and Escape must come before the ladder.
        window.addEventListener('mousemove', onMove, true);
        window.addEventListener('mouseup', onUp, true);
        window.addEventListener('keydown', onKey, true);
        window.addEventListener('blur', onBlur);
        return () => {
            window.removeEventListener('mousemove', onMove, true);
            window.removeEventListener('mouseup', onUp, true);
            window.removeEventListener('keydown', onKey, true);
            window.removeEventListener('blur', onBlur);
        };
    }, [bundleInHand, pullOut, screenToCanvas]);
    // A canvas that goes away puts down what it held.
    useEffect(() => () => useBundleDrag.getState().clear(), []);

    const renderRope = useCallback((rope: { key: string; sourceNodeId: string; type: Connection['type']; wires: Connection[] }) => {
        // In a hand, or on its way back into its output, it is not here.
        if (rope.wires.some((wire) => bundleInHand?.wires.includes(wire.id) || loose?.ids.has(wire.id))) return null;
        const wires: CableBundleWire[] = [];
        for (const conn of rope.wires) {
            const start = getPortPosition(conn.sourceNodeId, conn.sourcePortId);
            const end = getPortPosition(conn.targetNodeId, conn.targetPortId);
            if (!start || !end) continue;
            wires.push({ id: conn.id, start, end: endIn(sharedSockets, rope.key, end) });
        }
        if (wires.length < 2) return wires.length ? renderConnection(rope.wires.find((conn) => conn.id === wires[0]!.id)!) : null;
        const ids = wires.map((wire) => wire.id);
        const chosen = ids.filter((id) => selectedConnectionIds.has(id));
        return (
            <LiveBundle
                key={rope.key}
                ropeKey={rope.key}
                wires={wires}
                way={ways.get(rope.key)}
                feeds={feedsOf(rope.wires, wires[0]!.start, wires[0]!.end)}
                kind={rope.type}
                selectedIds={chosen}
                onSelectAll={() => selectWires(ids)}
                onSelectWire={selectConnection}
                onRopeMouseDown={(event) => pressRope(rope, event)}
            />
        );
        // eslint-disable-next-line react-hooks/exhaustive-deps -- portLayoutVersion is the cache-bust renderConnection has too: getPortPosition reads an untracked cache
    }, [getPortPosition, feedsOf, sharedSockets, ways, renderConnection, selectedConnectionIds, selectConnection, selectWires, pressRope, portLayoutVersion, bundleInHand, loose]);

    /*
     * Where cables lie over each other, the one nearest to the pointer is drawn
     * last, so that what lights up, what a click chooses and what a pull takes
     * is the one that is pointed at.
     */
    const [raised, setRaised] = useState<string | null>(null);
    const raiseNearest = useCallback((event: React.MouseEvent) => {
        if (event.buttons) return;
        const nearest = nearestCable(event.clientX, event.clientY);
        // At once: a press may follow in the same frame.
        if (nearest !== undefined && nearest !== raised) flushSync(() => setRaised(nearest));
    }, [raised]);
    // A cable under an effect in the hand parts, and runs through it (`intoCable.ts`).
    const into = useIntoCable((s) => s.into);
    const renderParted = () => {
        if (!into) return null;
        // What goes into the card is seen behind it as well: it will, once this is let go.
        const { card, wire } = into;
        return ([[wire.sourceNodeId, wire.sourcePortId, card, into.input], [card, into.output, wire.targetNodeId, wire.targetPortId]] as const).map(([from, output, to, input]) => {
            const [start, end] = [getPortPosition(from, output), getPortPosition(to, input)];
            return start && end && <LiveCable key={to} temp start={start} end={end} kind={wire.type} feeds={feedsOf([wire], start, end)} />;
        });
    };
    const renderCables = () => {
        const all = cableLayout
            ? [...cableLayout.single.map((wire) => ({ key: wire.id, drawn: renderConnection(wire) })), ...cableLayout.ropes.map((rope) => ({ key: rope.key, drawn: renderRope(rope) }))]
            : Array.from(connections.values(), (wire) => ({ key: wire.id, drawn: renderConnection(wire) }));
        const top = raised === null ? -1 : all.findIndex(({ key }) => key === raised);
        if (top >= 0) all.push(...all.splice(top, 1));
        return all.map(({ key, drawn }) => drawn && <g key={key} data-cable={key} className={into?.cable === key ? 'is-parted' : undefined}>{drawn}</g>);
    };

    // The bundle in hand: from its sockets (a cable being moved) or its handle, to the pointer.
    const bundlePointer = useBundleDrag((s) => s.pointer);
    const bundleAnchor = useBundleDrag((s) => s.anchor);
    const bundleKind = useBundleDrag((s) => s.kind);
    const bundleOver = useBundleDrag((s) => s.over);
    /** The middle of a socket as it is now, which may be on its way out from behind another. */
    const socketNow = (nodeId: string, portId: string | null | undefined): Position | null => {
        const box = portId ? contentRef.current?.querySelector(`[data-node-id="${CSS.escape(nodeId)}"][data-port-id="${CSS.escape(portId)}"]`)?.getBoundingClientRect() : undefined;
        return box?.width ? screenToCanvas({ x: box.left + box.width / 2, y: box.top + box.height / 2 }) : null;
    };
    const renderBundleInHand = () => {
        if (!bundleInHand || !bundlePointer) return null;
        const end = (bundleOver && socketNow(bundleOver.node, bundleOver.sockets[0])) ?? screenToCanvas(bundlePointer);
        let starts: Position[] = [];
        if (bundleInHand.wires.length) {
            for (const id of bundleInHand.wires) {
                const conn = connections.get(id);
                const start = conn ? getPortPosition(conn.sourceNodeId, conn.sourcePortId) : null;
                if (start) starts.push(start);
            }
        } else if (bundleAnchor) {
            starts = bundleInHand.outputs.map(() => screenToCanvas(bundleAnchor));
        }
        if (!starts.length) return null;
        return (
            <LiveBundle
                key=":in-hand"
                temp
                kind={bundleKind}
                wires={starts.map((start, index) => ({ id: `:in-hand-${index}`, start, end }))}
            />
        );
    };

    // The cables in hand, each from its socket to the pointer, or to the socket it goes into if it is let go now.
    const over = useCanvasStore((s) => (s.isConnecting ? s.hoverTarget : null));
    const renderTempConnection = () => {
        if (!isConnecting || !connectingFrom) return null;

        const card = over && allNodes.get(over.nodeId);
        const aims = card ? landings(card, over.portId) : [];

        const pointer = mousePos?.moving === connectingFrom ? screenToCanvas(mousePos.at) : null;
        // Taken out of an input, a cable still hangs from the output it comes from.
        const taken = unplugged ? connections.get(unplugged) : undefined;

        return (
            <>
                {connectingFrom.map((source, index) => {
                    const from = taken && index === 0 ? { nodeId: taken.sourceNodeId, portId: taken.sourcePortId } : source;
                    const startPos = getPortPosition(from.nodeId, from.portId);
                    const endPos = pointer ?? getPortPosition(source.nodeId, source.portId);
                    if (!startPos || !endPos) return null;

                    const port = allNodes.get(from.nodeId)?.ports.find((p) => p.id === from.portId);
                    // Several fan out below the pointer.
                    const end = (card && socketNow(card.id, aims[index]?.to)) ?? { x: endPos.x, y: endPos.y + index * 10 };

                    return (
                        <LiveCable
                            key={`${from.nodeId}-${from.portId}`}
                            temp
                            kind={port?.type ?? 'control'}
                            start={startPos}
                            end={end}
                            feeds={port?.direction === 'output' ? feedsOf([{ sourceNodeId: from.nodeId, sourcePortId: from.portId }], startPos, end) : undefined}
                        />
                    );
                })}
            </>
        );
    };

    // Two cards near each other lean in, and a cable reaches from one to the other (`leanIn.ts`).
    const lean = useLean((s) => s.lean);
    useEffect(() => leanWhileCarried(), []);
    useLayoutEffect(() => {
        if (!lean) return;
        const back = tilt(lean);
        const moved = () => {
            portPositionCache.current.clear();
            setPortLayoutVersion((version) => version + 1);
        };
        moved();
        return () => { back(); moved(); };
    }, [lean]);
    const renderReach = () => {
        const [output, input] = lean?.pairs[0] ?? [];
        const start = lean && output ? getPortPosition(lean.source, output) : null;
        const end = lean && input ? getPortPosition(lean.target, input) : null;
        if (!lean || !start || !end || lean.near <= 0) return null;
        const tip = { x: start.x + (end.x - start.x) * lean.near, y: start.y + (end.y - start.y) * lean.near };
        const kind = allNodes.get(lean.source)?.ports.find((port) => port.id === output)?.type ?? 'control';
        return <LiveCable temp start={start} end={tip} kind={kind} feeds={feedsOf([{ sourceNodeId: lean.source, sourcePortId: output! }], start, tip)} />;
    };

    // Calculate bounds for current level's nodes (not root)
    const getCurrentLevelBounds = useCallback((): NodeBounds | null => {
        if (nodes.size === 0) return null;

        let minX = Infinity, minY = Infinity;
        let maxX = -Infinity, maxY = -Infinity;

        nodes.forEach(node => {
            const dims = getNodeDimensions(node);
            minX = Math.min(minX, node.position.x);
            minY = Math.min(minY, node.position.y);
            maxX = Math.max(maxX, node.position.x + dims.width);
            maxY = Math.max(maxY, node.position.y + dims.height);
        });

        return {
            x: minX,
            y: minY,
            width: maxX - minX,
            height: maxY - minY,
            centerX: (minX + maxX) / 2,
            centerY: (minY + maxY) / 2
        };
    }, [nodes]);

    // Visibility detection for BackToAction button
    const nodesVisibility = useMemo(() => {
        if (nodes.size === 0) return { visible: true, direction: null };

        const bounds = getCurrentLevelBounds();
        if (!bounds) return { visible: true, direction: null };

        const viewportWidth = canvasRect.width;
        const viewportHeight = canvasRect.height;

        // Convert bounds to screen coordinates
        const screenLeft = bounds.x * zoom + pan.x;
        const screenTop = bounds.y * zoom + pan.y;
        const screenRight = (bounds.x + bounds.width) * zoom + pan.x;
        const screenBottom = (bounds.y + bounds.height) * zoom + pan.y;

        // Check if any part of bounds is visible
        const visible = !(
            screenRight < 0 ||           // All nodes to the left
            screenLeft > viewportWidth || // All nodes to the right
            screenBottom < 0 ||          // All nodes above
            screenTop > viewportHeight   // All nodes below
        );

        // Check if zoomed out too far (nodes too small to see)
        const nodeScreenSize = Math.max(bounds.width, bounds.height) * zoom;
        const tooSmall = nodeScreenSize < 20;

        // Calculate direction to nodes
        let direction: number | null = null;
        if (!visible || tooSmall) {
            const centerScreenX = bounds.centerX * zoom + pan.x;
            const centerScreenY = bounds.centerY * zoom + pan.y;
            const viewCenterX = viewportWidth / 2;
            const viewCenterY = viewportHeight / 2;

            direction = Math.atan2(
                centerScreenY - viewCenterY,
                centerScreenX - viewCenterX
            ) * (180 / Math.PI);
        }

        return {
            visible: visible && !tooSmall,
            direction
        };
    }, [nodes.size, pan.x, pan.y, zoom, getCurrentLevelBounds, canvasRect.width, canvasRect.height]);

    // Handle back to action navigation
    const handleBackToAction = useCallback(() => {
        const bounds = getCurrentLevelBounds();
        if (bounds) {
            fitToNodes(bounds, canvasRect.width, canvasRect.height);
        }
    }, [getCurrentLevelBounds, fitToNodes, canvasRect.width, canvasRect.height]);

    /* =====================================================================
     * KEYBOARD PORTS (U8 / HA-02) — one roving tab stop per card, arrows to
     * walk it, Enter to wire.
     *
     * Measured before this: 0 of 84 ports tabbable, 42 of 42 with no role and no
     * name. A keyboard-only player could build a rig from Ctrl+K and then had NO
     * route to connect any of it — not a shortcut, not a palette command, not a
     * menu item. `docs/shell.md` recorded the gap as an open product decision;
     * this closes it.
     *
     * Two decisions worth stating:
     *
     * 1. ONE STOP PER CARD, not one per port. The piano roll already learned this
     *    the hard way: 128 tab stops is not accessibility, it is a maze. Tab
     *    walks cards, Arrow keys walk that card's sockets.
     *
     * 2. The tab stop is written STRAIGHT TO THE DOM rather than passed down as a
     *    prop. Twenty-three faceplates render their own ports, and threading a
     *    roving index through all of them would put the same rule in twenty-three
     *    places. React never writes `tabindex` on a port (no component passes
     *    one), so it never fights us for the attribute — and one MutationObserver
     *    keeps it true for cards that appear later.
     * ===================================================================== */
    const nodesLayerRef = useRef<HTMLDivElement>(null);
    useEffect(() => liveAmong(nodes.size), [nodes.size]);
    /** The socket that currently holds each card's tab stop, by node id. */
    const rovingPort = useRef<Map<string, string>>(new Map());

    /** Every port on the canvas a keyboard may land on, in DOM order. */
    const keyboardPorts = useCallback((): HTMLElement[] => {
        const layer = nodesLayerRef.current;
        if (!layer) return [];
        return Array.from(layer.querySelectorAll<HTMLElement>('.oj-port[data-node-id][data-port-id]'))
            // A gated port is rendered visibly inert and carries no handlers; a
            // KeyTile's socket is hidden from the tree because the TILE is the
            // control there. Neither is a place to land.
            .filter((el) => el.getAttribute('aria-hidden') !== 'true' && el.dataset.portDisabled !== 'true');
    }, []);

    const applyRovingTabStops = useCallback(() => {
        const chosen = rovingPort.current;
        const byNode = new Map<string, HTMLElement[]>();
        for (const el of keyboardPorts()) {
            const nodeId = el.dataset.nodeId;
            if (!nodeId) continue;
            const list = byNode.get(nodeId);
            if (list) list.push(el);
            else byNode.set(nodeId, [el]);
        }
        for (const [nodeId, ports] of byNode) {
            const wanted = chosen.get(nodeId);
            const stop = ports.find((el) => el.dataset.portId === wanted) ?? ports[0];
            chosen.set(nodeId, stop.dataset.portId as string);
            for (const el of ports) {
                const at = el === stop ? 0 : -1;
                // Written only when it changes: this runs whenever anything in a card does.
                if (el.getAttribute('tabindex') !== String(at)) el.tabIndex = at;
            }
        }
        // Cards that went away must not keep a stale preference forever.
        for (const nodeId of Array.from(chosen.keys())) {
            if (!byNode.has(nodeId)) chosen.delete(nodeId);
        }
    }, [keyboardPorts]);

    useEffect(() => {
        applyRovingTabStops();
        const layer = nodesLayerRef.current;
        if (!layer || typeof MutationObserver === 'undefined') return;
        /*
         * `keyboardPorts()` filters on two ATTRIBUTES (`aria-hidden`,
         * `data-port-disabled`), so watching `childList` alone would leave a
         * card's roving stop pointing at a socket that had since become
         * unreachable — without any DOM insert to notice. Nothing toggles those
         * at runtime today; the gated-port affordance is kept deliberately for
         * future nodes, and this is what makes it safe when one arrives.
         *
         * Self-retrigger stays impossible: our own write is `tabindex`, which is
         * not in the filter.
         */
        const observer = new MutationObserver(() => applyRovingTabStops());
        observer.observe(layer, {
            childList: true,
            subtree: true,
            attributes: true,
            attributeFilter: ['aria-hidden', 'data-port-disabled'],
        });
        return () => observer.disconnect();
    }, [applyRovingTabStops, nodes]);

    /*
     * The ARMED socket, painted for the keyboard the same way the pointer path
     * paints it — a `data-armed` attribute `Port.css` styles. Written to the DOM
     * for the same reason the tab stop is: it must reach every faceplate without
     * a prop drilled through all of them.
     */
    useEffect(() => {
        const armed = new Set(
            (isConnecting && connectingFrom ? connectingFrom : []).map((source) => `${source.nodeId}:${source.portId}`),
        );
        for (const el of keyboardPorts()) {
            const key = `${el.dataset.nodeId}:${el.dataset.portId}`;
            if (armed.has(key)) el.setAttribute('data-armed', '');
            else el.removeAttribute('data-armed');
        }
    }, [isConnecting, connectingFrom, keyboardPorts, nodes]);

    /** The graph port behind a socket element. */
    const portModelOf = useCallback((el: HTMLElement) => {
        const nodeId = el.dataset.nodeId;
        const portId = el.dataset.portId;
        if (!nodeId || !portId) return null;
        const node = useGraphStore.getState().nodes.get(nodeId);
        const port = node?.ports.find((p) => p.id === portId);
        return node && port ? { node, port } : null;
    }, []);

    /**
     * Keys on a socket. Arrows walk this card's sockets; Enter arms and lands a
     * cable; Escape drops it.
     *
     * Arming and landing call the SHARED CONNECTION VERBS
     * (`../Nodes/connectionVerbs`) — the same two functions the card's pointer
     * handlers call, with the event plumbing stripped off. The first version of
     * this dispatched synthetic `MouseEvent`s at the socket to reach those
     * bodies; that reused the right code for the right reason (ghost ports
     * becoming real ports, an instrument growing inputs, the pending reconnect,
     * the one-`Ctrl+Z` bracket) but shared the wrong seam, and it left the
     * keyboard carrying a private pre-flight refusal set — a second opinion about
     * what is legal, which measurably disagreed with the pointer about a card
     * wiring to itself. The verb is the seam and owns the rules; this only speaks
     * the answer.
     */
    const handlePortKeyDown = useCallback((e: React.KeyboardEvent) => {
        const el = (e.target as HTMLElement).closest<HTMLElement>('.oj-port[data-node-id][data-port-id]');
        if (!el) return;
        const nodeId = el.dataset.nodeId as string;

        if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            const siblings = keyboardPorts().filter((candidate) => candidate.dataset.nodeId === nodeId);
            if (siblings.length < 2) return;
            e.preventDefault();
            e.stopPropagation();
            const step = e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 1;
            const index = siblings.indexOf(el);
            const next = siblings[(index + step + siblings.length) % siblings.length];
            rovingPort.current.set(nodeId, next.dataset.portId as string);
            applyRovingTabStops();
            next.focus();
            return;
        }

        if (e.key === 'Escape') {
            if (!useCanvasStore.getState().isConnecting) return;
            e.preventDefault();
            e.stopPropagation();
            stopConnecting();
            announce(CABLE_RELEASED);
            return;
        }

        if (e.key !== 'Enter') return;
        e.preventDefault();
        e.stopPropagation();

        const here = portModelOf(el);
        if (!here) return;

        if (!useCanvasStore.getState().isConnecting) {
            beginConnectionFrom(here.node, here.port.id);
            announce(`${here.port.name} armed. Move to another card's socket and press Enter to connect.`);
            return;
        }

        const result = completeConnectionAt(here.node, here.port.id);
        // A refusal keeps the cable in hand and says why; a landing says what it
        // did when it did something worth a sentence (a MOVE), and otherwise
        // lets the history announcement name the new connection.
        if (result.ok) announce(result.announcement ?? '');
        else announce(result.reason);
    }, [applyRovingTabStops, keyboardPorts, portModelOf, stopConnecting]);

    // Render selection box
    const renderSelectionBox = () => {
        if (!selectionBox) return null;

        const x = Math.min(selectionBox.startX, selectionBox.currentX);
        const y = Math.min(selectionBox.startY, selectionBox.currentY);
        const width = Math.abs(selectionBox.currentX - selectionBox.startX);
        const height = Math.abs(selectionBox.currentY - selectionBox.startY);

        return (
            <div
                className="selection-box"
                style={{
                    left: x,
                    top: y,
                    width,
                    height
                }}
            />
        );
    };

    // Merge canvas ref with scroll capture ref
    const mergedCanvasRef = useCallback((node: HTMLDivElement | null) => {
        // Update our internal ref
        (canvasRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
        // Also pass to scroll capture
        scrollCaptureRef(node);
    }, [scrollCaptureRef]);

    return (
        <div
            ref={mergedCanvasRef}
            className={`node-canvas ${ghostMode ? 'ghost-mode' : ''} ${isConnecting ? 'is-connecting' : ''}`}
            onFocus={(event) => showFocused(event.currentTarget, event.target)}
            onContextMenu={handleContextMenu}
            onMouseDown={handleMouseDown}
            onMouseMove={handleMouseMove}
            onMouseUp={handleMouseUp}
            onDoubleClick={(event) => {
                // On the bare paper, as the right button: whoever patches elsewhere adds that way.
                if (event.altKey || !(event.target as Element).matches('.node-canvas, .node-canvas-stage, .node-canvas-world, .node-canvas-content')) return;
                openAsk({ at: screenToCanvas({ x: event.clientX, y: event.clientY }) });
            }}
            onTransitionEnd={isConnecting || bundleInHand ? () => setPortLayoutVersion((version) => version + 1) : undefined}
            onMouseLeave={() => {
                pointerRef.current = null;
                handleMouseUp();
                // The others stop seeing a pointer that has left the paper.
                if (collabActive) {
                    if (cursorPublishFrame.current !== null) cancelAnimationFrame(cursorPublishFrame.current);
                    cursorPublishScheduled.current = false;
                    publishCursor(null);
                }
            }}
            onDragOver={handleDragOver}
            onDrop={handleDrop}
            style={{ cursor: isPanning || (rightClickStart && rightClickMoved.current) ? 'grabbing' : selectionBox ? 'crosshair' : 'default' }}
        >
            <div ref={stageRef} className="node-canvas-stage">
                <div ref={paperRef} className="node-canvas-grid" />
                <div ref={worldRef} className="node-canvas-world">
                <div
                    ref={contentRef}
                    className="node-canvas-content"
                    data-far={farness(zoom)}
                    style={{
                        transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`
                    }}
                >
                    {/* Connections Layer */}
                    <div className="connections-layer" style={{ transform: `scale(${1 / painted})` }}>
                        <svg onMouseMove={raiseNearest}><g transform={`scale(${painted})`}>
                            {renderCables()}
                            {renderTempConnection()}
                            {renderBundleInHand()}
                            {renderReach()}
                            {renderParted()}
                            {loose && <LooseCable key={`${[...loose.ids].join()} ${loose.end.x} ${loose.end.y}`} start={loose.start} end={loose.end} kind={loose.kind} onGone={() => setLoose(null)} />}
                        </g></svg>
                    </div>

                    {/* Nodes Layer */}
                    <div className="nodes-layer" ref={nodesLayerRef} onKeyDown={handlePortKeyDown} onMouseDownCapture={pressSocket}>
                        {Array.from(nodes.values()).map((node) => (
                            <NodeWrapper key={node.id} node={node} />
                        ))}
                        {AddonAsks && <AddonAsks />}
                        <MoveTag />
                    </div>

                    {/* Collaboration presence overlay (U23): remote peer cursors +
                        selection rings. Renders nothing when not in a session. */}
                    <PresenceOverlay />

                    {/* Selection Box */}
                    {renderSelectionBox()}
                </div>
                </div>
            </div>

            {/* Nothing here yet: the one thing to do, in the middle of what the dock leaves free. */}
            {read && nodes.size === 0 && !isConnecting && (
                <Hint {...HINTS.addNode}>
                    <button
                        ref={followDock}
                        type="button"
                        className="node-canvas-empty"
                        aria-label="Add a node"
                        onClick={(event) => {
                            const at = event.currentTarget.getBoundingClientRect();
                            openAsk({ at: screenToCanvas({ x: at.left + at.width / 2, y: at.top + at.height / 2 }) });
                        }}
                    >
                        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
                            <path d="M12 4v16M4 12h16" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
                        </svg>
                    </button>
                </Hint>
            )}

            {ring && <ToolRing key={ring.id} ring={ring} onPast={panFromRing} onGone={ringGone} />}

            {/* Back to Action button - appears when nodes are not visible on any level */}
            {nodes.size > 0 && !nodesVisibility.visible && nodesVisibility.direction !== null && (
                <button
                    className="back-to-action"
                    onClick={handleBackToAction}
                    style={{ '--arrow-rotation': `${nodesVisibility.direction}deg` } as React.CSSProperties}
                >
                    <span className="back-to-action-arrow">→</span>
                    <span className="back-to-action-label">Back to nodes</span>
                </button>
            )}

        </div>
    );
}
