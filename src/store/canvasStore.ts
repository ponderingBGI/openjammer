/**
 * Canvas Store - Manages canvas pan/zoom state
 */

import { create } from 'zustand';
import type { Position } from '../engine/types';
import type { NodeBounds } from './graphStore';

interface ConnectionSource {
    nodeId: string;
    portId: string;
}

interface HoverTarget {
    nodeId: string;
    portId?: string;
    portType?: 'audio' | 'control' | 'universal';
    portDirection?: 'input' | 'output';
}

/** On the way between near by, where a card is a card, and far away, where it is a tile: the zoom at either end, and the cards that are in sight near by. */
export interface Flight { near: number; far: number; ids: ReadonlySet<string> }

interface CanvasStore {
    // Transform State
    pan: Position;
    zoom: number;
    flight: Flight | null;
    /** Whether any card is a tile (`turnCards.ts`). */
    tiled: boolean;
    canvasRect: { left: number; top: number; width: number; height: number };
    /** How much of it the dock hides, from the bottom up, in pixels. */
    underDock: number;

    // Interaction State
    isDragging: boolean;
    isPanning: boolean;
    isConnecting: boolean;
    // Normalized to array for multi-connect support
    connectingFrom: ConnectionSource[] | null;
    // Track which node is being hovered while connecting
    hoverTarget: HoverTarget | null;
    // Connection to disconnect when new connection is confirmed
    pendingDisconnect: string | null;

    /** The one card opened to everything it has; the others are at rest. */
    openNodeId: string | null;
    /** The open card that was gone into: it spreads out, and the canvas is its room. */
    roomNodeId: string | null;

    // Ghost Mode - reduces node opacity, disables buttons, only connections editable
    ghostMode: boolean;

    // Transform Actions
    setPan: (pan: Position) => void;
    setZoom: (zoom: number) => void;
    panBy: (delta: Position) => void;
    zoomTo: (zoom: number, center?: Position) => void;
    resetView: () => void;
    setCanvasRect: (rect: { left: number; top: number; width: number; height: number }) => void;

    // Interaction Actions
    setDragging: (isDragging: boolean) => void;
    setPanning: (isPanning: boolean) => void;
    // Accept either (nodeId, portIds) or pre-built sources array
    startConnecting: (nodeIdOrSources: string | ConnectionSource[], portIds?: string | string[], pendingDisconnectId?: string) => void;
    stopConnecting: () => void;
    setHoverTarget: (nodeId: string | null, portId?: string, portType?: 'audio' | 'control' | 'universal', portDirection?: 'input' | 'output') => void;
    toggleGhostMode: () => void;
    setOpenNode: (nodeId: string | null) => void;

    // Coordinate Transforms
    screenToCanvas: (screenPos: Position) => Position;
    canvasToScreen: (canvasPos: Position) => Position;

    // Navigation
    fitToNodes: (bounds: NodeBounds, viewportWidth: number, viewportHeight: number) => void;
}

const MAX_ZOOM = 2;
const DEFAULT_ZOOM = 1;

/** Where a fresh view puts the patch's corner: clear of the controls in the top corners. */
const HOME: Position = { x: 0, y: 56 };

/** What the controls, the dock and the open library cover of the canvas, so a fitted view goes between them. */
let covered = { top: HOME.y, right: 0, bottom: 0 };
export function setCanvasCovered(more: Partial<typeof covered>): void {
    covered = { ...covered, ...more };
}

export const canvasCovered = (): Readonly<typeof covered> => covered;

/** Free on every side of the whole, on the screen however far away it is: a tile's name is wider than the tile. */
const AROUND = 28;

/** The view in which `bounds` are seen whole, between what covers the canvas, and never larger than life. */
export function wholeView(bounds: NodeBounds, viewportWidth: number, viewportHeight: number): { pan: Position; zoom: number } {
    const usable = { width: Math.max(1, viewportWidth - covered.right), height: Math.max(1, viewportHeight - covered.top - covered.bottom) };
    const room = (size: number) => Math.max(1, size - 2 * AROUND);
    const zoom = Math.min(room(usable.width) / Math.max(1, bounds.width), room(usable.height) / Math.max(1, bounds.height), 1);
    return {
        zoom,
        pan: {
            x: usable.width / 2 - bounds.centerX * zoom,
            y: covered.top + usable.height / 2 - bounds.centerY * zoom,
        },
    };
}

export const useCanvasStore = create<CanvasStore>((set, get) => ({
    // Initial State
    flight: null,
    tiled: false,
    pan: { ...HOME },
    zoom: DEFAULT_ZOOM,
    canvasRect: { left: 0, top: 0, width: 0, height: 0 },
    underDock: 0,
    isDragging: false,
    isPanning: false,
    isConnecting: false,
    connectingFrom: null,
    hoverTarget: null,
    pendingDisconnect: null,
    openNodeId: null,
    roomNodeId: null,
    ghostMode: false,

    // Transform Actions
    setPan: (pan) => set({ pan }),

    setZoom: (zoom) => set({ zoom: Math.min(MAX_ZOOM, zoom) }),

    panBy: (delta) => set((state) => ({
        pan: {
            x: state.pan.x + delta.x,
            y: state.pan.y + delta.y
        }
    })),

    zoomTo: (newZoom, center) => {
        const clampedZoom = Math.min(MAX_ZOOM, newZoom);

        if (center) {
            const state = get();
            const zoomRatio = clampedZoom / state.zoom;

            // Adjust pan to keep the center point stationary
            const newPan = {
                x: center.x - (center.x - state.pan.x) * zoomRatio,
                y: center.y - (center.y - state.pan.y) * zoomRatio
            };

            set({ zoom: clampedZoom, pan: newPan });
        } else {
            set({ zoom: clampedZoom });
        }
    },

    resetView: () => set({ pan: { ...HOME }, zoom: DEFAULT_ZOOM }),
    setCanvasRect: (canvasRect) => set({ canvasRect }),

    // Interaction Actions
    setDragging: (isDragging) => set({ isDragging }),
    setPanning: (isPanning) => set({ isPanning }),

    startConnecting: (nodeIdOrSources, portIds, pendingDisconnectId) => {
        let sources: ConnectionSource[];

        // Check if first arg is already an array of sources
        if (Array.isArray(nodeIdOrSources)) {
            sources = nodeIdOrSources;
        } else {
            // Old format: (nodeId, portId | portIds[])
            const nodeId = nodeIdOrSources;
            if (Array.isArray(portIds)) {
                sources = portIds.map(pid => ({ nodeId, portId: pid }));
            } else if (portIds) {
                sources = [{ nodeId, portId: portIds }];
            } else {
                sources = [];
            }
        }

        set({
            isConnecting: true,
            connectingFrom: sources,
            pendingDisconnect: pendingDisconnectId || null
        });
    },

    stopConnecting: () => set({
        isConnecting: false,
        connectingFrom: null,
        hoverTarget: null,
        pendingDisconnect: null
    }),

    setHoverTarget: (nodeId, portId, portType, portDirection) => {
        if (nodeId === null) {
            set({ hoverTarget: null });
        } else {
            set({ hoverTarget: { nodeId, portId, portType, portDirection } });
        }
    },

    toggleGhostMode: () => set((state) => ({ ghostMode: !state.ghostMode })),

    setOpenNode: (openNodeId) => set({ openNodeId, roomNodeId: null }),

    // Coordinate Transforms
    screenToCanvas: (screenPos) => {
        const { pan, zoom, canvasRect } = get();
        return {
            x: (screenPos.x - canvasRect.left - pan.x) / zoom,
            y: (screenPos.y - canvasRect.top - pan.y) / zoom
        };
    },

    canvasToScreen: (canvasPos) => {
        const { pan, zoom, canvasRect } = get();
        return {
            x: canvasPos.x * zoom + pan.x + canvasRect.left,
            y: canvasPos.y * zoom + pan.y + canvasRect.top
        };
    },

    // Navigation
    fitToNodes: (bounds, viewportWidth, viewportHeight) => set(wholeView(bounds, viewportWidth, viewportHeight)),
}));
