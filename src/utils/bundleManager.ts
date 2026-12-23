/**
 * BundleManager - Centralized bundle management utility
 *
 * Handles:
 * - "Always one empty slot" invariant for panels
 * - Bundle detection from source ports
 * - Bundle expansion (reveal channels on target)
 * - Bundle collapse back to single port
 * - Channel label generation ({ParentName} {InputType} {Number})
 */

import type {
    GraphNode,
    PortDefinition,
    Connection,
    BundleInfo,
    BundleChannel,
    BundlePortDefinition
} from '../engine/types';
import { isValidCompositePortId } from './portSync';

// ============================================================================
// Configuration
// ============================================================================

/** Port ID prefix for empty placeholder ports */
const EMPTY_PORT_PREFIX = 'empty-';

// ============================================================================
// Empty Slot Management
// ============================================================================

/**
 * Check if a port is an empty placeholder
 */
export function isEmptyPort(port: PortDefinition): boolean {
    return port.id.startsWith(EMPTY_PORT_PREFIX) || port.name === '';
}

// ============================================================================
// Bundle Detection
// ============================================================================

/**
 * Human-readable names for node types
 */
const NODE_TYPE_NAMES: Record<string, string> = {
    'keyboard': 'Keyboard',
    'minilab-3': 'MiniLab3',
    'midi': 'MIDI',
    'container': 'Container'
};

/**
 * Human-readable names for control types (derived from port ID patterns)
 */
function getControlTypeName(portId: string): string {
    if (portId.startsWith('key-')) return 'Key';
    if (portId.startsWith('pad-')) return 'Pad';
    if (portId.startsWith('knob-')) return 'Knob';
    if (portId.startsWith('fader-')) return 'Fader';
    if (portId.includes('pitch')) return 'Pitch';
    if (portId.includes('mod')) return 'Mod';
    if (portId.includes('row')) return 'Row';
    return 'Ch';  // Generic channel
}

/**
 * Generate channel label in format: "{ParentName} {InputType} {Number}"
 */
function generateChannelLabel(
    sourceNodeName: string,
    portId: string,
    index: number
): string {
    const controlType = getControlTypeName(portId);
    return `${sourceNodeName} ${controlType} ${index + 1}`;
}

/**
 * Get bundle info from a source port
 *
 * Analyzes the internal connections to an output-panel port to determine:
 * - How many channels are in the bundle
 * - What to label each channel
 *
 * @param sourceNodeId - The source node (e.g., keyboard, minilab-3)
 * @param sourcePortId - The source port ID (may be composite: "output-panel-xxx:port-1")
 * @param nodes - All nodes in the graph
 * @param connections - All connections in the graph
 * @returns BundleInfo or null if not a bundle
 */
export function getBundleInfo(
    sourceNodeId: string,
    sourcePortId: string,
    nodes: Map<string, GraphNode>,
    connections: Map<string, Connection>
): BundleInfo | null {
    // Validate port ID
    if (!isValidCompositePortId(sourcePortId)) {
        return null;
    }

    // Parse composite port ID: "output-panel-xxx:port-1"
    const colonIndex = sourcePortId.indexOf(':');
    if (colonIndex === -1) {
        return null;  // Not a composite ID, not from a panel
    }

    const panelId = sourcePortId.substring(0, colonIndex);
    const portId = sourcePortId.substring(colonIndex + 1);

    // Get the source node
    const sourceNode = nodes.get(sourceNodeId);
    if (!sourceNode) return null;

    // Get the output-panel node
    const panel = nodes.get(panelId);
    if (!panel || panel.type !== 'output-panel') {
        return null;
    }

    // Get label from panel's portLabels
    const portLabels = panel.data.portLabels as Record<string, string> | undefined;
    const bundleLabel = (portLabels && portLabels[portId]) || 'Bundle';

    // Get source node name
    const sourceNodeName = NODE_TYPE_NAMES[sourceNode.type] || sourceNode.type;

    // Collect internal connections to this panel port
    const internalConnections: Array<{ sourceNodeId: string; sourcePortId: string }> = [];
    for (const conn of connections.values()) {
        if (conn.targetNodeId === panelId && conn.targetPortId === portId) {
            internalConnections.push({
                sourceNodeId: conn.sourceNodeId,
                sourcePortId: conn.sourcePortId
            });
        }
    }

    if (internalConnections.length === 0) {
        return null;  // No connections, not a bundle
    }

    // Create channel entries
    const channels: BundleChannel[] = internalConnections.map((conn, index) => ({
        id: `${sourcePortId}-ch-${index}`,
        label: generateChannelLabel(sourceNodeName, conn.sourcePortId, index),
        sourcePortId: conn.sourcePortId,
        sourceNodeId: conn.sourceNodeId
    }));

    const fullLabel = `${sourceNodeName} ${bundleLabel}`;
    return {
        bundleId: sourcePortId,
        bundleLabel: fullLabel,
        label: fullLabel,  // Alias for bundleLabel
        size: channels.length,  // Number of channels
        sourceNodeName,
        sourceNodeType: sourceNode.type,
        channels,
        expanded: false  // Start collapsed
    };
}

// ============================================================================
// Utility Functions
// ============================================================================

/**
 * Check if a port is a bundle port
 */
export function isBundlePort(port: PortDefinition): port is BundlePortDefinition {
    return 'bundleInfo' in port && (port as BundlePortDefinition).bundleInfo !== undefined;
}
