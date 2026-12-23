/**
 * Container Node — a named box you go inside.
 *
 * What is in there, and how do I get in? A renameable title, the ports it
 * publishes to this level, a dial for each number among them, and a window with
 * the inside in it, small. Pressing the window, pinching into it and the `E`
 * key are the same door.
 */

import { useCallback, useMemo, useState } from 'react';
import type { GraphNode } from '../../engine/types';
import { useGraphStore } from '../../store/graphStore';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useUIFeedbackStore } from '../../store/uiFeedbackStore';
import { useIsAgentPending } from '../../store/askStore';
import { Chip, EditableLabel, NodeShell, PortRow } from '@openjammer/oj-ui';
import { NodeFeedback } from './NodeFeedback';
import { Porthole } from './Porthole';
import { useNodeRefusal } from './nodeControls';
import { useCoreRuntime } from '../../core/coreRuntime';
import { coreParts } from '../../core/coreParts';
import { CORE_KIND_KEY, CORE_PLUGIN_PREFIX } from '../../core/nodeKeys';
import { getDynamicPlugin } from '../../engine/dynamicRegistry';
import { manifestForDynamic } from '../../engine/manifest';
import { AutoParamPanel } from '../params/AutoParamPanel';
import './ContainerNode.css';

interface ContainerNodeProps {
    node: GraphNode;
    style?: React.CSSProperties;
    handleHeaderMouseDown?: (e: React.MouseEvent) => void;
    handleNodeMouseEnter?: () => void;
    handleNodeMouseLeave?: () => void;
    handlePortMouseDown?: (portId: string, e: React.MouseEvent) => void;
    handlePortMouseUp?: (portId: string, e: React.MouseEvent) => void;
    handlePortMouseEnter?: (portId: string) => void;
    handlePortMouseLeave?: () => void;
    isSelected?: boolean;
    isDragging?: boolean;
    isHoveredWithConnections?: boolean;
    hasConnection?: (portId: string) => boolean;
    /** Its inputs that have a dial, each with its socket there (`groupDials`). */
    dials?: ReadonlySet<string>;
}

export function ContainerNode({
    node,
    style,
    handleHeaderMouseDown,
    handleNodeMouseEnter,
    handleNodeMouseLeave,
    handlePortMouseDown,
    handlePortMouseUp,
    handlePortMouseEnter,
    handlePortMouseLeave,
    isSelected,
    isDragging,
    isHoveredWithConnections,
    hasConnection,
    dials,
}: ContainerNodeProps) {
    const updateNodeData = useGraphStore((s) => s.updateNodeData);
    const beginGesture = useGraphStore((s) => s.beginGesture);
    const endGesture = useGraphStore((s) => s.endGesture);
    const enterNode = useCanvasNavigationStore((s) => s.enterNode);
    const flashNode = useUIFeedbackStore((s) => s.flashNode);
    const isRefusing = useNodeRefusal(node.id);
    const isAgentPending = useIsAgentPending(node.id);
    const [editing, setEditing] = useState(false);
    // On the core, a group's outputs are picked up as one from a handle under them (`docs/bundled-cables.md`).
    const coreKindId = (node.data as Record<string, unknown>)[CORE_KIND_KEY];
    const coreKind = useCoreRuntime((s) => (typeof coreKindId === 'string' ? s.binding?.session.kinds.get(coreKindId) : undefined));

    const displayName = (node.data.displayName as string | undefined) ?? 'Untitled';

    /**
     * What the player put in here. The container's own input/output panels are
     * plumbing it did not create, so they do not count — a fresh, empty
     * container must read as empty.
     */
    const childCount = useMemo(() => {
        const special = new Set(node.specialNodes ?? []);
        return (node.childIds ?? []).filter((id) => !special.has(id)).length;
    }, [node.childIds, node.specialNodes]);

    const rename = useCallback((next: string) => {
        setEditing(false);
        if (!next || next === displayName) return;
        beginGesture();
        updateNodeData(node.id, { displayName: next });
        endGesture();
    }, [beginGesture, displayName, endGesture, node.id, updateNodeData]);

    /**
     * The same door `E` opens, and the same refusal when there is nothing behind
     * it (NodeCanvas flashes the node for exactly this case).
     */
    const open = useCallback((event: React.MouseEvent) => {
        event.stopPropagation();
        if (childCount === 0 && (node.childIds?.length ?? 0) === 0) {
            flashNode(node.id);
            return;
        }
        enterNode(node.id);
    }, [childCount, enterNode, flashNode, node.childIds, node.id]);

    const face = useMemo(() => {
        const id = `${CORE_PLUGIN_PREFIX}${String(coreKindId)}`;
        const definition = dials?.size && coreKind ? getDynamicPlugin(id) : undefined;
        if (!definition) return null;
        const manifest = manifestForDynamic(id, definition);
        return { ...manifest, params: manifest.params.filter((param) => dials!.has(param.name)) };
    }, [coreKind, coreKindId, dials]);
    const inputPorts = node.ports.filter((p) => p.direction === 'input' && !(face && dials?.has(p.id)));
    const outputPorts = node.ports.filter((p) => p.direction === 'output');

    const portRow = (port: GraphNode['ports'][number], side: 'input' | 'output') => (
        <PortRow
            key={port.id}
            side={side}
            kind={port.type === 'audio' ? 'audio' : port.type === 'universal' ? 'universal' : 'control'}
            label={port.name}
            connected={!!hasConnection?.(port.id)}
            {...(port.type === 'universal' && port.resolvedType ? { resolvedKind: port.resolvedType } : {})}
            data-node-id={node.id}
            data-port-id={port.id}
            data-port-type={port.type}
            onMouseDown={(e: React.MouseEvent) => { e.stopPropagation(); handlePortMouseDown?.(port.id, e); }}
            onMouseUp={(e: React.MouseEvent) => { e.stopPropagation(); handlePortMouseUp?.(port.id, e); }}
            onMouseEnter={() => handlePortMouseEnter?.(port.id)}
            onMouseLeave={handlePortMouseLeave}
        />
    );

    const cableParts = coreKind ? coreParts()?.cables : undefined;
    const bundled = cableParts && coreKind ? cableParts.bundleOutputs(coreKind) : [];
    const bundleHandle = cableParts && bundled.length > 1
        ? <cableParts.BundleHandle key=":bundle" nodeId={node.id} outputs={bundled} kind={cableParts.bundleColour(coreKind, bundled)} />
        : null;

    return (
        <NodeShell
            className={`schematic-node container-node${isRefusing ? ' deletion-attempted' : ''}${isHoveredWithConnections ? ' hover-connecting' : ''}`}
            style={style}
            title={
                <span
                    className="container-title"
                    /* While the field is open, the header must stop being a drag
                       handle — otherwise clicking to place the caret drags the
                       node. Resting, the title still selects like any header. */
                    onMouseDown={(e) => { if (editing) e.stopPropagation(); }}
                    onDoubleClick={(e) => { e.stopPropagation(); setEditing(true); }}
                    onKeyDown={(e) => {
                        if (e.key === 'Enter' && !editing) {
                            e.preventDefault();
                            e.stopPropagation();
                            setEditing(true);
                        }
                    }}
                >
                    <EditableLabel
                        value={displayName}
                        editing={editing}
                        placeholder="Untitled"
                        onCommit={rename}
                        onCancel={() => setEditing(false)}
                    />
                </span>
            }
            selected={!!isSelected}
            dragging={!!isDragging}
            agentPending={isAgentPending}
            headerProps={{ onMouseDown: handleHeaderMouseDown }}
            onMouseEnter={handleNodeMouseEnter}
            onMouseLeave={handleNodeMouseLeave}
            inputs={inputPorts.map((port) => portRow(port, 'input'))}
            outputs={bundleHandle ? [...outputPorts.map((port) => portRow(port, 'output')), bundleHandle] : outputPorts.map((port) => portRow(port, 'output'))}
        >
            {node.ports.length === 0 && (
                <div className="oj-node__meta container-empty">
                    <Chip>no ports published</Chip>
                </div>
            )}
            {face && <AutoParamPanel node={node} manifest={face} />}
            <Porthole nodeId={node.id} name={displayName || 'Untitled'} onEnter={open} />
            <NodeFeedback active={isRefusing} message={`${displayName} is empty — there is nothing to open yet.`} />
        </NodeShell>
    );
}
