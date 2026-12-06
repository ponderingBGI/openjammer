/**
 * A preset rig written as the old app's workflow file (version 1.1.0): the
 * nodes with the registry's own data and ports, the wires by port id.
 *
 * On the core a rig is not installed through the old graph store: it goes
 * through the same importer an old project goes through (`core/importOld.ts`),
 * so the starter patches and the old projects take one road onto the core.
 */

import { getNodeDefinition } from '../engine/registry';
import type { PortDefinition, SerializedWorkflow } from '../engine/types';
import type { RigSpec } from './types';

function endpoint(text: string): { ref: string; port?: string } {
    const at = text.indexOf(':');
    return at < 0 ? { ref: text.trim() } : { ref: text.slice(0, at).trim(), port: text.slice(at + 1).trim() };
}

/** The port a rig's wire names, by name first and then by what it carries (`buildRig.ts`). */
function portFor(ports: readonly PortDefinition[], name: string | undefined, direction: 'input' | 'output', signal: 'audio' | 'control'): string | undefined {
    const candidates = ports.filter((port) => port.direction === direction);
    const byName = name ? candidates.find((port) => port.name === name) : undefined;
    return (byName ?? candidates.find((port) => port.type === signal || port.type === 'universal') ?? candidates[0])?.id;
}

/** A rig as a workflow file. Node ids are the rig's refs. */
export function rigWorkflow(spec: RigSpec): SerializedWorkflow {
    const nodes = spec.nodes.map((node) => {
        const definition = getNodeDefinition(node.type);
        return {
            id: node.ref,
            type: node.type,
            category: definition.category,
            position: { ...node.position },
            data: structuredClone({ ...definition.defaultData, ...(node.data ?? {}) }),
            ports: definition.defaultPorts.map((port) => ({ ...port })),
        };
    });
    const byRef = new Map(nodes.map((node) => [node.id, node]));
    const connections = spec.wires.flatMap((wire, index) => {
        const from = endpoint(wire.from);
        const to = endpoint(wire.to);
        const signal = wire.signal ?? 'audio';
        const source = byRef.get(from.ref);
        const target = byRef.get(to.ref);
        const sourcePortId = source && portFor(source.ports, from.port, 'output', signal);
        const targetPortId = target && portFor(target.ports, to.port, 'input', signal);
        if (!sourcePortId || !targetPortId) return [];
        return [{ id: `wire-${index + 1}`, sourceNodeId: from.ref, sourcePortId, targetNodeId: to.ref, targetPortId, type: signal }];
    });
    return { version: '1.1.0', name: spec.label, createdAt: '2026-01-01T00:00:00.000Z', nodes, connections };
}
