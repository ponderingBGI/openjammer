/**
 * The breathing violet ring shows which cards an ask is at work on. A node
 * that renders its own `NodeShell` must pass `agentPending` itself, so every
 * one of them is mounted here through the real `NodeWrapper` with a real ask.
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../../store/graphStore';
import { useHistoryStore } from '../../../store/historyStore';
import { useAskStore, _resetAsksForTests } from '../../../store/askStore';
import type { NodeType } from '../../../engine/types';
import { NodeWrapper } from '../NodeWrapper';

function resetGraph() {
    useGraphStore.setState({
        nodes: new Map(),
        connections: new Map(),
        connectionsByNode: new Map(),
        rootNodeIds: [],
        selectedNodeIds: new Set(),
        selectedConnectionIds: new Set(),
        clipboard: null,
        version: 0,
    });
    useHistoryStore.getState().clear();
    _resetAsksForTests();
}

/** Put a node on the canvas, with an ask in this phase that has touched it, or another node. */
function renderNode(type: NodeType, phase: 'working' | 'done', touched?: string) {
    const id = useGraphStore.getState().addNode(type, { x: 0, y: 0 });
    useAskStore.setState({ asks: [{ id: 1, words: 'louder', phase, text: '', touched: [touched ?? id], changed: true }] });
    return render(<NodeWrapper node={useGraphStore.getState().nodes.get(id)!} />);
}

beforeEach(resetGraph);
afterEach(cleanup);

/** Every node type whose component owns its own `NodeShell`: a new one belongs here too. */
const OWNED: readonly NodeType[] = [
    'add',
    'subtract',
    'speaker',
    'microphone',
    'container',
    'song',
    'canvas-input',
    'canvas-output',
    'input-panel',
    'output-panel',
    'looper',
    'sampler',
    'sampler-visual',
    'library',
] as const;

describe('the ring of an ask at work', () => {
    it.each(OWNED)('is on %s while the ask that touched it runs', (type) => {
        const { container } = renderNode(type, 'working');
        expect(container.querySelector('.oj-node')!.className).toContain('is-agent-pending');
    });

    it.each(OWNED)('leaves %s once the ask is done', (type) => {
        const { container } = renderNode(type, 'done');
        expect(container.querySelector('.oj-node')!.className).not.toContain('is-agent-pending');
    });

    it('is not on a node the ask did not touch', () => {
        const { container } = renderNode('add', 'working', 'another');
        expect(container.querySelector('.oj-node')!.className).not.toContain('is-agent-pending');
    });
});
