/**
 * The cards the canvas draws by a type of their own. Every kind of the engine
 * is one of these ten: the few with a face in `core/faces.ts`, a group and its
 * two panels, and `effect` for all the others, whose definition comes from the
 * kind itself (`dynamicRegistry.ts`). A new kind does not go here.
 *
 * The other types of the old app are data for the importer: `oldNodeTypes.ts`.
 */

import type { GraphNode, NodeDefinition, NodeType } from './types';
import { getDynamicPlugin } from './dynamicRegistry';

export const nodeDefinitions: Record<NodeType, NodeDefinition> = {
    // Every kind with no card of its own; the name and size are the kind's once it is known.
    effect: {
        type: 'effect',
        category: 'effects',
        name: 'Effect',
        ui: 'auto',
        dimensions: { width: 160, height: 100 }
    },
    pan: {
        type: 'pan',
        category: 'effects',
        name: 'Pan',
        ui: 'auto', // AutoParamPanel (one pan knob)
        params: [{ id: 0, name: 'pan', min: -1, max: 1, default: 0 }],
        dimensions: { width: 150, height: 90 }
    },
    width: {
        type: 'width',
        category: 'effects',
        name: 'Width',
        ui: 'auto', // AutoParamPanel (one width knob)
        params: [{ id: 0, name: 'width', min: 0, max: 2, default: 1 }],
        dimensions: { width: 150, height: 90 }
    },
    multiplier: {
        type: 'multiplier',
        category: 'utility',
        name: 'Multiplier',
        ui: 'react', // MultiplierNode
        dimensions: { width: 150, height: 100 }
    },
    speaker: {
        type: 'speaker',
        category: 'output',
        name: 'Speaker',
        ui: 'react', // SpeakerNode
        dimensions: { width: 140, height: 160 },
        canEnter: false
    },
    'output-panel': {
        type: 'output-panel',
        category: 'routing',
        name: 'Outputs',
        ui: 'react', // OutputPanelNode
        dimensions: { width: 160, height: 200 }
    },
    'input-panel': {
        type: 'input-panel',
        category: 'routing',
        name: 'Inputs',
        ui: 'react', // InputPanelNode
        dimensions: { width: 160, height: 80 }
    },
    container: {
        type: 'container',
        category: 'utility',
        name: 'Empty Node',
        ui: 'react', // ContainerNode
        dimensions: { width: 160, height: 100 },
        canEnter: true
    },
    add: {
        type: 'add',
        category: 'utility',
        name: 'Add',
        ui: 'react', // MathNode
        dimensions: { width: 120, height: 80 },
        canEnter: false
    },
    subtract: {
        type: 'subtract',
        category: 'utility',
        name: 'Subtract',
        ui: 'react', // MathNode
        dimensions: { width: 120, height: 80 },
        canEnter: false
    }
};

/** Stands in for a type nobody knows, so that a card is drawn and not a crash. */
const MISSING_DEFINITION: NodeDefinition = {
    type: 'container',
    category: 'utility',
    name: 'Unknown',
    ui: 'auto',
    dimensions: { width: 160, height: 100 },
    canEnter: false
};

/** The definition of a card, never `undefined`. */
export function getNodeDefinition(type: NodeType): NodeDefinition {
    return Object.hasOwn(nodeDefinitions, type) ? nodeDefinitions[type] : MISSING_DEFINITION;
}

/** What a node is drawn by: its kind's own definition where it has one, else its card's. */
export function resolveNodeDefinition(node: { type: NodeType; pluginId?: string }): NodeDefinition {
    if (node.pluginId !== undefined) {
        const dynamic = getDynamicPlugin(node.pluginId);
        if (dynamic) return dynamic;
    }
    return getNodeDefinition(node.type);
}

/** What a node is called wherever it is spoken of: by the name it was given, else by what it is. */
export function nodeName(node: Pick<GraphNode, 'type' | 'pluginId' | 'name' | 'data'>): string {
    const own = node.data.displayName;
    return (typeof own === 'string' && own) || node.name || resolveNodeDefinition(node).name;
}
