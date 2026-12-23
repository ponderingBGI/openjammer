/**
 * OpenJammer - Core Type Definitions
 * 
 * This file defines all the core types for the node graph system.
 * Connection types are color-coded and directional/bidirectional.
 */

import type { ParamDecl } from './manifest';

// ============================================================================
// Connection Types
// ============================================================================

export type ConnectionType = 'audio' | 'control' | 'universal';

export interface PortDefinition {
    id: string;
    name: string;
    type: ConnectionType;
    direction: 'input' | 'output';
    // For universal ports: what type they resolved to after connection
    resolvedType?: 'audio' | 'control' | null;

    // An input that follows another node's output with no wire, as `node.port`
    // (a core kind's `from=`: a metronome's click follows the transport). Shown
    // as carrying something, with no cable drawn.
    follows?: string;

    // Hide label on parent node's external port (label still shows inside panel)
    // Default: false (labels are shown on parent)
    hideExternalLabel?: boolean;

    // GATED port: the surface is declared (so it can light up the moment its
    // routing lands) but is NOT wired to the engine yet, so connections to it are
    // REJECTED (canConnect) and the UI renders it visibly inert instead of
    // shipping a silently-dead port. `disabledReason` is the affordance copy shown
    // to the player. No built-in currently ships one — the affordance is kept for
    // future nodes whose routing is staged behind the kernel.
    // Default: false (the port is live).
    disabled?: boolean;
    disabledReason?: string;
}

// ============================================================================
// Bundle Types - For expandable/collapsible bundle connections
// ============================================================================

export interface Connection {
    id: string;
    sourceNodeId: string;
    sourcePortId: string;
    targetNodeId: string;
    targetPortId: string;
    type: ConnectionType;

    /** The track of the timeline that is played through it: between the two ends, and no card. */
    track?: string;
}

// ============================================================================
// Node Types
// ============================================================================

export type NodeCategory =
    | 'instruments'
    | 'input'
    | 'effects'
    | 'routing'
    | 'output'
    | 'utility'
    /** A kind that makes pictures from words (the Picture card): its card shows no category chip. */
    | 'picture';

/** How a card's controls are drawn: by a component of its own, or by the panel of dials (`AutoParamPanel`). */
export type UiKind = 'auto' | 'react';

/** A card the canvas draws (`registry.ts`). What an old project can name besides is `OldNodeType` (`oldNodeTypes.ts`). */
export type NodeType =
    | 'effect'         // Every kind with no card of its own
    | 'pan'
    | 'width'
    | 'multiplier'
    | 'speaker'
    | 'add'
    | 'subtract'
    | 'container'      // A group
    | 'input-panel'    // A group's inputs, seen from inside
    | 'output-panel';  // A group's outputs, seen from inside

export interface Position {
    x: number;
    y: number;
}

export interface NodeData {
    // Common fields
    [key: string]: unknown;

    /**
     * Engine-derived runtime flag (NOT a user edit, never in undo history): the
     * node degraded to a labeled passthrough stub — a hosted plugin that is
     * missing / `abi`-incompatible on load (invariant #4a) or that FAULTED at
     * runtime (the crash latch). The UI shows a non-modal "(missing plugin)" badge;
     * it clears automatically when the plugin resolves again (a rescan/auto-rebind).
     */
    pluginLoadError?: boolean;
}

/** What the old app's one Effect node could be (`core/oldEffects.ts`). */
export type EffectType = 'distortion' | 'filter' | 'reverb' | 'delay';

export interface MultiplierNodeData extends NodeData {
    /** The on-node multiplier, used when the second input ('in-2') is unconnected.
     *  Floors at 0 (×0 mutes); no ceiling. When 'in-2' is wired, that signal is the
     *  multiplier instead and this value is overridden. */
    factor: number;
    /** Resolved wire type for the universal ports once connected (audio/control). */
    resolvedType?: 'audio' | 'control' | null;
}

export interface SpeakerNodeData extends NodeData {
    volume: number; // 0-1
    isMuted: boolean;
    deviceId: string; // ID of selected output device
}

// ============================================================================
// Node Definition
// ============================================================================

export interface GraphNode {
    id: string;
    type: NodeType;
    category: NodeCategory;

    /**
     * OPEN node identity (M5), carried ALONGSIDE the closed {@link NodeType}.
     *
     * When present, this is the id of a DYNAMIC plugin (e.g. an AI-authored DSP
     * node, `"ai.dsp.<hash>"`) registered in the dynamic registry. The node's
     * DISPLAY / params / canEnter then resolve from that dynamic definition
     * (see `registry.resolveNodeDefinition`), while {@link type} stays a valid
     * NodeType (typically `'effect'`) so EXECUTION and SERIALIZATION are
     * unchanged. Absent for ordinary built-in nodes — their identity IS `type`.
     */
    pluginId?: string;

    /** What somebody called it, where that says more than its kind does ("Bass", not "Voice"). */
    name?: string;
    /** Somebody gave it that name on the card itself: it goes before what its device is called. */
    named?: true;

    position: Position;  // Position relative to parent's coordinate space
    data: NodeData;
    ports: PortDefinition[];

    // Normalized hierarchical structure (flat with references)
    parentId: string | null;  // null = root-level node, otherwise ID of parent node
    childIds: string[];       // IDs of child nodes (empty array if leaf node)
    specialNodes?: string[];  // IDs of special child nodes (canvas-input/output, undeletable)

    // Port visibility configuration (for hierarchical nodes)

    // Per-node viewport state (preserved when navigating)
    internalViewport?: {
        pan: Position;
        zoom: number;
    };
}

// ============================================================================
// Node Registry
// ============================================================================

export interface NodeDefinition {
    type: NodeType;
    category: NodeCategory;
    name: string;

    /**
     * `'react'` if and only if NodeWrapper draws the type with a component of
     * its own; `'auto'` is the panel of dials (`AutoParamPanel`). The
     * `node-registry` gate checks that the two agree.
     */
    ui: UiKind;

    /** The numbers the panel of dials turns. */
    params?: readonly ParamDecl[];

    /** The size of the card: what places its sockets before it is drawn. */
    dimensions?: { width: number; height: number };

    /** Whether E goes inside it (default: true). */
    canEnter?: boolean;
}
