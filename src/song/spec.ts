// src/song/spec.ts — the friendly graph spec -> {nodes, connections} builder.
//
// The graph half of an Arrangement.

import { migrateLegacyInstrumentNode } from '../engine/nodeTypeMigrations';
import { getNodeDefinition } from '../engine/registry';
import { currentPortName } from '../engine/portVocabulary';
import type { Connection, GraphNode, NodeType, PortDefinition } from '../engine/types';

/** A node in the friendly spec: a symbolic `ref`, a registry `type`, optional data. */
export interface SpecNode {
    ref: string;
    type: string;
    data?: Record<string, unknown>;
}

/** A wire: `from`/`to` are "ref" or "ref:Port Name" (default = first audio port). */
export interface SpecConn {
    from: string;
    to: string;
}

/** The graph half of an Arrangement. */
export interface GraphSpec {
    nodes: SpecNode[];
    connections?: SpecConn[];
}

/** Resolve "ref" or "ref:Port Name" against a node's ports for one direction. */
function resolvePort(
    endpoint: string,
    nodes: Map<string, GraphNode>,
    direction: 'input' | 'output',
): { nodeId: string; port: PortDefinition } {
    const [ref, portName] = endpoint.split(':').map((s) => s.trim());
    const node = nodes.get(ref!);
    if (!node) throw new Error(`connection references unknown node "${ref}"`);
    const candidates = node.ports.filter((p) => p.direction === direction);
    if (candidates.length === 0)
        throw new Error(`node "${ref}" has no ${direction} port to connect`);
    const port = portName
        ? candidates.find((p) => p.name === portName)
        : (candidates.find((p) => p.type === 'audio') ?? candidates[0]);
    if (!port) throw new Error(`node "${ref}" has no ${direction} port named "${portName}"`);
    return { nodeId: ref!, port };
}

/**
 * A saved graph with the instrument types the old app retired (`piano`, `cello`)
 * as what they became. Before {@link migrateSpecPortNames}: a retired type has no
 * ports to find the wires' names in. The same graph back when it has none.
 */
export function migrateSpecNodeTypes(spec: GraphSpec): GraphSpec {
    if (!Array.isArray(spec.nodes)) return spec;
    const nodes = spec.nodes.map((node) => migrateLegacyInstrumentNode(node));
    return nodes.some((node, index) => node !== spec.nodes[index]) ? { ...spec, nodes } : spec;
}

/**
 * Bring a saved graph spec's wire endpoints to the current port names.
 *
 * A song persists its graph by port NAME ("keys:Output" -> "spk:Audio In"), and
 * the In/Out vocabulary (`engine/portVocabulary.ts`) renamed the generic pair.
 * `graphStore.migrateNodePorts` migrates the canvas, which never sees this graph,
 * so this is the arrangement's half of the same migration, read from the same
 * map. It runs once, at the load boundary (`readArrangement`), and the song is
 * held and saved under the current names from then on: `resolvePort` keeps
 * matching exactly, with no retired spelling left on the lowering path.
 *
 * Only an endpoint whose name matches no current port is touched, and only when
 * a generic port of that direction answers to it. Unknown nodes and real port
 * names are left for `specToGraph` to report as it always has.
 */
export function migrateSpecPortNames(spec: GraphSpec): GraphSpec {
    if (!spec.connections?.length) return spec;
    const types = new Map(spec.nodes.map((node) => [node.ref, node.type]));
    const migrate = (endpoint: string, direction: 'input' | 'output'): string => {
        const colon = endpoint.indexOf(':');
        if (colon < 0) return endpoint;
        const ref = endpoint.slice(0, colon).trim();
        const name = endpoint.slice(colon + 1).trim();
        const type = types.get(ref);
        if (type === undefined) return endpoint;
        let ports: PortDefinition[];
        try {
            ports = getNodeDefinition(type as NodeType).defaultPorts.filter((port) => port.direction === direction);
        } catch {
            return endpoint;
        }
        if (ports.some((port) => port.name === name)) return endpoint;
        const port = ports.find((candidate) => currentPortName(candidate.id, name, direction) === candidate.name);
        return port ? `${ref}:${port.name}` : endpoint;
    };
    let changed = false;
    const connections = spec.connections.map((connection) => {
        const from = migrate(connection.from, 'output');
        const to = migrate(connection.to, 'input');
        if (from === connection.from && to === connection.to) return connection;
        changed = true;
        return { ...connection, from, to };
    });
    return changed ? { ...spec, connections } : spec;
}

/**
 * Build the live `{nodes, connections}` maps from a friendly graph spec, mirroring
 * `graphStore.addNode`'s node construction (so a spec node is byte-identical to a
 * hand-added one). Pure. Throws a friendly error on an unknown type or bad wire.
 */
export function specToGraph(spec: GraphSpec): {
    nodes: Map<string, GraphNode>;
    connections: Map<string, Connection>;
} {
    const nodes = new Map<string, GraphNode>();
    spec.nodes.forEach((sn, i) => {
        let def;
        try {
            def = getNodeDefinition(sn.type as NodeType);
        } catch {
            throw new Error(`unknown node type "${sn.type}" (ref "${sn.ref}")`);
        }
        nodes.set(sn.ref, {
            id: sn.ref,
            type: sn.type as NodeType,
            category: def.category,
            position: { x: i * 220, y: 0 },
            data: { ...def.defaultData, ...(sn.data ?? {}) },
            ports: def.defaultPorts.map((p) => ({ ...p })),
            parentId: null,
            childIds: [],
            specialNodes: [],
        });
    });

    const connections = new Map<string, Connection>();
    (spec.connections ?? []).forEach((sc, i) => {
        const src = resolvePort(sc.from, nodes, 'output');
        const dst = resolvePort(sc.to, nodes, 'input');
        const id = `c${i}`;
        connections.set(id, {
            id,
            sourceNodeId: src.nodeId,
            sourcePortId: src.port.id,
            targetNodeId: dst.nodeId,
            targetPortId: dst.port.id,
            type: src.port.type,
        });
    });

    return { nodes, connections };
}
