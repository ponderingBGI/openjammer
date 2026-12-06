/**
 * The generic face of a core kind: the existing AutoParamPanel for the number
 * inputs a person sets, plus what that panel cannot show.
 *
 * - An input a wire feeds is DRIVEN: it holds what the wire brings, so its dial
 *   is not offered. It is listed as driven, with where from and, when the wire
 *   carries a value, what it brings now.
 * - A text input is a text field, a colour input a colour well. Each is written
 *   when the person is done (Enter or leaving the field; the well on change).
 */

import { memo, useMemo, useState } from 'react';
import { Input } from '@openjammer/oj-ui';
import type { GraphNode, NodeData } from '../../engine/types';
import type { PluginManifest } from '../../engine/manifest';
import { CORE_DRIVEN_KEY, isColourInput, isTextInput } from '../../core/projection';
import { splitRef, type Kind, type KindPort } from '../../core/protocol';
import { useCoreRuntime } from '../../core/coreRuntime';
import { readout } from '../../core/readout';
import { useCoreValue } from '../../core/useCoreValue';
import { useGraphStore } from '../../store/graphStore';
import { AutoParamPanel } from '../params/AutoParamPanel';
import './CoreFace.css';

const DrivenRow = memo(function DrivenRow({ nodeId, port, from, source }: { nodeId: string; port: KindPort; from: string; source: KindPort | undefined }) {
    // Only a value can be watched; a stream or an event shows where it comes from.
    const value = useCoreValue(source?.flow === 'value' ? from : null);
    return <li className="core-face__driven" data-driven-input={port.name}>
        <span className="core-face__name">{port.name}</span>
        <span className="core-face__from" title={`${nodeId}.${port.name} is driven by ${from}`}>← {from}</span>
        {source?.flow === 'value' && <output className="core-face__value" aria-label={`${nodeId} ${port.name} now`}>{readout(source, value)}</output>}
    </li>;
});

function TextRow({ node, port, value }: { node: GraphNode; port: KindPort; value: string }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const [draft, setDraft] = useState(value);
    // What the engine holds changed (an undo, another client): the field follows.
    const [held, setHeld] = useState(value);
    if (held !== value) {
        setHeld(value);
        setDraft(value);
    }
    const commit = () => {
        if (draft !== value) updateNodeData<NodeData>(node.id, { [port.name]: draft });
    };
    return <label className="core-face__row">
        <span className="core-face__name">{port.name}</span>
        <Input
            aria-label={`${node.id} ${port.name}`}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={commit}
            onKeyDown={(event) => {
                if (event.key === 'Enter') commit();
                if (event.key === 'Escape') setDraft(value);
                // Typing is not playing: keys stay in the field.
                event.stopPropagation();
            }}
            onMouseDown={(event) => event.stopPropagation()}
        />
    </label>;
}

const hex = (n: number) => Math.round(Math.min(1, Math.max(0, n)) * 255).toString(16).padStart(2, '0');

function ColourRow({ node, port, value }: { node: GraphNode; port: KindPort; value: [number, number, number, number] }) {
    const updateNodeData = useGraphStore((state) => state.updateNodeData);
    const [r, g, b, a] = value;
    return <label className="core-face__row">
        <span className="core-face__name">{port.name}</span>
        <input
            type="color"
            className="core-face__colour"
            aria-label={`${node.id} ${port.name}`}
            value={`#${hex(r)}${hex(g)}${hex(b)}`}
            onMouseDown={(event) => event.stopPropagation()}
            onChange={(event) => {
                const text = event.target.value;
                const channel = (at: number) => parseInt(text.slice(at, at + 2), 16) / 255;
                // The well has no alpha: the alpha the input holds is kept.
                updateNodeData<NodeData>(node.id, { [port.name]: [channel(1), channel(3), channel(5), a] });
            }}
        />
    </label>;
}

/** The generic face for a node of a core kind. */
export function CoreFace({ node, manifest, kind }: { node: GraphNode; manifest: PluginManifest; kind: Kind }) {
    const data = node.data as Record<string, unknown>;
    const driven = (data[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const drivenKey = Object.entries(driven).map(([port, from]) => `${port}<${from}`).join(',');
    // Driven inputs have no dial: the panel is given them hidden.
    const shown = useMemo<PluginManifest>(
        () => ({ ...manifest, params: manifest.params.map((param) => (param.name in driven ? { ...param, hidden: true } : param)) }),
        // eslint-disable-next-line react-hooks/exhaustive-deps -- drivenKey is the content of `driven`
        [manifest, drivenKey],
    );
    const rows = kind.in.filter((port) => (isTextInput(port) || isColourInput(port)) && !(port.name in driven));
    return <div className="core-face">
        {shown.params.some((param) => !param.hidden) && <AutoParamPanel node={node} manifest={shown} />}
        {rows.length > 0 && <div className="core-face__rows">
            {rows.map((port) => (isTextInput(port)
                ? <TextRow key={port.name} node={node} port={port} value={typeof data[port.name] === 'string' ? data[port.name] as string : ''} />
                : <ColourRow key={port.name} node={node} port={port} value={(data[port.name] as [number, number, number, number]) ?? [0, 0, 0, 1]} />))}
        </div>}
        <CoreDrivenList node={node} kind={kind} />
    </div>;
}

/**
 * The inputs of a core node that a wire drives, with where from and what the
 * wire brings now. Under the generic face, and under a bespoke one, whose own
 * control for that input stays (and sets a constant the wire overrides).
 */
export function CoreDrivenList({ node, kind }: { node: GraphNode; kind: Kind }) {
    const driven = ((node.data as Record<string, unknown>)[CORE_DRIVEN_KEY] ?? {}) as Record<string, string>;
    const session = useCoreRuntime((state) => state.binding?.session);
    const rows = kind.in.filter((port) => port.flow === 'value' && port.name in driven);
    if (!rows.length) return null;
    // The output a wire comes from, read from the session: not a store
    // subscription, or every face would render again on any edit anywhere.
    const sourceOf = (from: string): KindPort | undefined => {
        const [id, output] = splitRef(from);
        const sourceKind = session?.patch.nodes.get(id)?.kind;
        return sourceKind ? session?.kinds.get(sourceKind)?.out.find((port) => port.name === output) : undefined;
    };
    return <ul className="core-face__drivens" aria-label="Driven inputs">
        {rows.map((port) => {
            const from = driven[port.name]!;
            return <DrivenRow key={port.name} nodeId={node.id} port={port} from={from} source={sourceOf(from)} />;
        })}
    </ul>;
}
