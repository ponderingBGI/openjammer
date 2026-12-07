/**
 * The breadcrumb names the group being viewed as the graph store has it now,
 * also when another client renamed it (a change that records no history).
 */

import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Breadcrumbs } from '../Breadcrumbs';
import { useGraphStore } from '../../../store/graphStore';
import { useCanvasNavigationStore } from '../../../store/canvasNavigationStore';
import type { GraphNode } from '../../../engine/types';

const group = (displayName: string): GraphNode => ({
    id: 'g',
    type: 'container',
    category: 'utility',
    position: { x: 0, y: 0 },
    data: { displayName },
    ports: [],
    parentId: null,
    childIds: [],
    specialNodes: [],
});

afterEach(() => {
    useCanvasNavigationStore.setState({ currentViewNodeId: null });
    useGraphStore.setState({ nodes: new Map() });
});

describe('the breadcrumb', () => {
    it('follows a rename that reaches the graph store from elsewhere', () => {
        useGraphStore.setState({ nodes: new Map([['g', group('Wobbly')]]) });
        useCanvasNavigationStore.setState({ currentViewNodeId: 'g' });
        render(<Breadcrumbs />);
        expect(screen.getByText('Wobbly')).toBeTruthy();
        act(() => useGraphStore.setState({ nodes: new Map([['g', group('Wobble')]]) }));
        expect(screen.getByText('Wobble')).toBeTruthy();
    });
});
