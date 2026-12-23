// src/song/spec.ts — the graph half of an Arrangement, as an old song saved it.

import { migrateLegacyInstrumentNode } from '../engine/nodeTypeMigrations';
import { getNodeDefinition } from '../engine/registry';
import { currentPortName } from '../engine/portVocabulary';
import type { NodeType, PortDefinition } from '../engine/types';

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
 * This brings them over, read from that map. It runs once, at the load boundary (`readArrangement`), and the song is
 * held under the current names from then on: the importer (`importOldSong.ts`)
 * matches exactly, with no retired spelling left on its path.
 *
 * Only an endpoint whose name matches no current port is touched, and only when
 * a generic port of that direction answers to it. Unknown nodes and real port
 * names are left for the importer to report.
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
