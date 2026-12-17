/**
 * The Bench on the core: past the first three stopped plugin nodes, one press
 * shows every one of them, each with its own Restart and Show node.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { Bench } from '../Bench';
import type { CorePlugin } from '../../../core/coreLive';
import { useCoreLive } from '../../../core/coreLiveStore';
import { _resetCoreModeForTests } from '../../../core/coreSwitch';

const stopped = (node: string): CorePlugin => ({ node, kind: `clap.test.${node}`, state: 'stopped', latency: 0, late: 0, editor: false, confined: true, said: 'its host ended' });

afterEach(() => {
    cleanup();
    useCoreLive.setState({ plugins: {} });
    _resetCoreModeForTests();
});

describe('Bench on the core', () => {
    it('shows every stopped node past the first three, not only the fourth', () => {
        _resetCoreModeForTests(true);
        useCoreLive.setState({ plugins: Object.fromEntries(['a', 'b', 'c', 'd', 'e'].map((node) => [node, stopped(node)])) });
        const { container } = render(<Bench />);
        const shown = () => [...container.querySelectorAll('[data-bench-node]')].map((card) => card.getAttribute('data-bench-node'));
        expect(shown()).toEqual(['a', 'b', 'c']);
        fireEvent.click(screen.getByRole('button', { name: '2 more stopped' }));
        expect(shown()).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(screen.getAllByRole('button', { name: 'Show node' })).toHaveLength(5);
        fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }));
        expect(shown()).toEqual(['a', 'b', 'c']);
    });
});
