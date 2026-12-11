/**
 * AutoParamPanel (M6) — the FREE control surface for AI/Faust-authored nodes.
 *
 * Proves the panel renders one slider per manifest `ParamDecl` (id/name/min/max/
 * default) and writes a change back through `updateNodeData` — so an AI-authored
 * code node gets editable controls with no bespoke component.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AutoParamPanel } from '../AutoParamPanel';
import { getHintState, resetHints } from '@openjammer/oj-ui';
import { formatParam, formatParamValue, isWholeParam, seededParamIds, togglePinnedParam } from '../paramModel';
import { kindParams } from '../../../core/projection';
import type { Kind } from '../../../core/protocol';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import type { PluginManifest } from '../../../engine/manifest';
import type { GraphNode } from '../../../engine/types';
import { useGraphStore } from '../../../store/graphStore';

function makeNode(data: Record<string, unknown>): GraphNode {
    return {
        id: 'n1',
        type: 'effect',
        category: 'effects',
        position: { x: 0, y: 0 },
        data,
        ports: [],
        parentId: null,
        childIds: [],
    } as GraphNode;
}

const manifest: PluginManifest = {
    id: 'ai.wasm.deadbeef',
    name: 'Tremolo',
    kind: 'WasmHost',
    dsp: 'wasm',
    ui: 'auto',
    params: [
        { id: 0, name: 'rate', min: 0.1, max: 20, default: 4 },
        { id: 1, name: 'depth', min: 0, max: 1, default: 0.5 },
    ],
    ports: { audio_in: 1, audio_out: 1, control_in: 0, control_out: 0 },
};

describe('AutoParamPanel', () => {
    beforeEach(() => {
        cleanup();
    });

    it('pins at most eight parameters and toggles by stable id', () => {
        expect(togglePinnedParam([1, 2], 2)).toEqual([1]);
        expect(togglePinnedParam([1, 2, 3, 4, 5, 6, 7, 8], 9)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
        expect(seededParamIds([], [2, 3, 2, 4, 5])).toEqual([2, 3, 4, 5]);
    });

    it('shows plugin value text verbatim and invents no unit on fallback', () => {
        expect(formatParamValue(1240, '1.24 kHz')).toBe('1.24 kHz');
        expect(formatParamValue(1240)).toBe('1240.00');
    });

    it('shows a whole-number input as a whole number, with its unit, and keeps decimals for the rest', () => {
        const comfy = (shipped as unknown as Kind[]).find((kind) => kind.id === 'picture.comfyui')!;
        const params = new Map(kindParams(comfy).map((param) => [param.name, param]));
        const shown = (name: string, value?: number) => formatParam(params.get(name)!, value ?? params.get(name)!.default);
        expect(shown('steps')).toBe('20');
        expect(shown('wait')).toBe('600 s');
        expect(shown('size')).toBe('512 px');
        expect(shown('seed')).toBe('1');
        // Inputs that need decimals keep them: their sliders move by tenths and hundredths.
        expect(isWholeParam(params.get('cfg')!)).toBe(false);
        expect(shown('cfg')).toBe('7.00');
        expect(shown('cfg', 7.5)).toBe('7.50');
        expect(shown('strength')).toBe('0.60');
        // A whole input a patch set to a fraction shows the fraction.
        expect(shown('wait', 2.5)).toBe('2.50 s');
        // A plugin's own text still wins, and a whole range with a fine slider keeps decimals.
        expect(formatParam({ id: 0, name: 'x', min: 0, max: 10, default: 5, valueText: 'five' }, 5)).toBe('five');
        expect(formatParam({ id: 0, name: 'x', min: 0, max: 10, default: 5 }, 5)).toBe('5.00');
        expect(formatParam({ id: 0, name: 'x', min: 0, max: 10, default: 5, stepped: true }, 5)).toBe('5');
    });

    it('renders one slider per manifest param with its label + default', () => {
        render(<AutoParamPanel node={makeNode({})} manifest={manifest} />);
        const sliders = screen.getAllByRole('slider');
        expect(sliders).toHaveLength(2);
        // Labels are present.
        expect(screen.getByText('rate')).toBeDefined();
        expect(screen.getByText('depth')).toBeDefined();
        // Defaults are shown (formatted to 2dp).
        expect(screen.getByText('4.00')).toBeDefined();
        expect(screen.getByText('0.50')).toBeDefined();
    });

    it('shows the empty state when there are no params', () => {
        render(<AutoParamPanel node={makeNode({})} manifest={{ ...manifest, params: [] }} />);
        expect(screen.getByText('No parameters')).toBeDefined();
    });

    it('writes a control change back through the real graph store', () => {
        // Use the REAL store: add a node, render the panel over it, move a
        // control, and assert the store recorded the new value (the panel writes
        // via useGraphStore.updateNodeData keyed by param name).
        //
        // A handful of parameters renders as KNOBS — a node with two controls is
        // an instrument face, not a table — so the gesture here is the knob's
        // keyboard step rather than a range input's change event.
        const id = useGraphStore.getState().addNode('effect', { x: 0, y: 0 }, null, { rate: 4 });
        const node = useGraphStore.getState().nodes.get(id)!;

        render(<AutoParamPanel node={node} manifest={manifest} />);
        const dials = screen.getAllByRole('slider');
        fireEvent.keyDown(dials[0]!, { key: 'ArrowUp' });

        const updated = useGraphStore.getState().nodes.get(id)!;
        expect((updated.data as Record<string, unknown>).rate).toBeGreaterThan(4);

        useGraphStore.getState().removeNode(id);
    });

    it('shows the hint it is given on the name of a row, not the name again', () => {
        resetHints();
        const cfg = { id: 0, name: 'cfg', min: 0, max: 30, default: 7 };
        const hints = (name: string) => (name === 'cfg' ? { hint: 'How closely it follows the words.' } : undefined);
        render(<AutoParamPanel node={makeNode({})} manifest={{ ...manifest, params: [cfg] }} hints={hints} rows />);
        fireEvent.pointerEnter(screen.getByRole('button', { name: 'cfg' }), { pointerType: 'mouse' });
        expect(getHintState().target?.hint).toBe('How closely it follows the words.');
        resetHints();
    });

    it('falls back to scannable rows when a plugin has more controls than a face', () => {
        const many = Array.from({ length: 9 }, (_, index) => ({
            id: index,
            name: `p${index}`,
            min: 0,
            max: 1,
            default: 0.5,
        }));
        const { container } = render(
            <AutoParamPanel node={makeNode({})} manifest={{ ...manifest, params: many }} />,
        );
        expect(container.querySelector('.auto-param-panel__dials')).toBeNull();
        expect(container.querySelectorAll('.oj-param-row')).toHaveLength(9);
    });

    it('is rows at any number of parameters when asked for rows, and the same rows as a table\'s', () => {
        const many = (length: number) => Array.from({ length }, (_, index) => ({ id: index, name: `p${index}`, min: 0, max: 1, default: 0.5 }));
        for (const length of [1, 5, 7, 12]) {
            const { container, unmount } = render(<AutoParamPanel node={makeNode({})} manifest={{ ...manifest, params: many(length) }} rows />);
            expect(container.querySelector('.auto-param-panel--rows'), `${length}`).not.toBeNull();
            expect(container.querySelector('.auto-param-panel--table, .auto-param-panel__dials'), `${length}`).toBeNull();
            expect(container.querySelectorAll('.oj-param-row'), `${length}`).toHaveLength(length);
            expect(screen.getAllByRole('slider'), `${length}`).toHaveLength(length);
            unmount();
        }
    });

    it('keeps the filter while it still filters, though the list became short', () => {
        const many = Array.from({ length: 25 }, (_, index) => ({ id: index, name: `p${index}`, min: 0, max: 1, default: 0.5 }));
        const { rerender, container } = render(<AutoParamPanel node={makeNode({})} manifest={{ ...manifest, params: many }} />);
        fireEvent.change(screen.getByLabelText('Filter parameters'), { target: { value: 'p24' } });
        // One taken off the face: 24 shown, which is no longer a long list.
        rerender(<AutoParamPanel node={makeNode({})} manifest={{ ...manifest, params: many.map((param) => (param.id === 0 ? { ...param, hidden: true } : param)) }} />);
        expect(screen.getByLabelText('Filter parameters')).toHaveValue('p24');
        fireEvent.change(screen.getByLabelText('Filter parameters'), { target: { value: '' } });
        expect(container.querySelectorAll('.oj-param-row')).toHaveLength(24);
        expect(screen.queryByLabelText('Filter parameters')).toBeNull();
    });
});
