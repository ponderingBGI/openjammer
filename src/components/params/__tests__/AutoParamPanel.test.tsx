/**
 * AutoParamPanel: the controls of a node with no component of its own.
 *
 * Proves the panel renders one slider per manifest `ParamDecl` (id/name/min/max/
 * default) and writes a change back through `updateNodeData`.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { AutoParamPanel } from '../AutoParamPanel';
import { getHintState, resetHints } from '@openjammer/oj-ui';
import { formatParam, isWholeParam, seededParamIds, togglePinnedParam } from '../paramModel';
import { kindParams } from '../../../core/projection';
import type { Kind } from '../../../core/protocol';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import type { PluginManifest } from '../../../engine/manifest';
import type { GraphNode } from '../../../engine/types';
import { closePatch, openPatch, settled, shown } from '../../../core/__tests__/corePatch';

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
    ui: 'auto',
    params: [
        { id: 0, name: 'rate', min: 0.1, max: 20, default: 4 },
        { id: 1, name: 'depth', min: 0, max: 1, default: 0.5 },
    ],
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

    it('says the word a dial chooses, and holds at whole numbers', () => {
        const scale = { id: 0, name: 'scale', min: 0, max: 1, default: 0, choices: ['major', 'minor'] };
        expect([formatParam(scale, 0), formatParam(scale, 1)]).toEqual(['major', 'minor']);
        render(<AutoParamPanel node={makeNode({ scale: 1 })} manifest={{ ...manifest, params: [scale] }} />);
        const dial = screen.getByRole('slider', { name: 'scale' });
        expect(dial.getAttribute('aria-valuetext')).toBe('minor');
        expect(dial.closest('.is-said')).not.toBeNull();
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

    it('writes a control change back through the real graph store', async () => {
        // A handful of parameters renders as KNOBS, so the gesture here is the
        // knob's keyboard step rather than a range input's change event.
        await openPatch(['node lfo ctl.lfo rate=4']);
        render(<AutoParamPanel node={shown('lfo')} manifest={manifest} />);
        fireEvent.keyDown(screen.getAllByRole('slider')[0]!, { key: 'ArrowUp' });
        await settled();
        expect((shown('lfo').data as Record<string, unknown>).rate).toBeGreaterThan(4);
        closePatch();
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
        const many = Array.from({ length: 10 }, (_, index) => ({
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
        expect(container.querySelectorAll('.oj-param-row')).toHaveLength(10);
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
