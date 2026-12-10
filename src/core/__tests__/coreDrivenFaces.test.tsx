/**
 * Bespoke faces on the core: a control for an input a wire drives is marked
 * and still (the effect knobs, the multiplier's factor) or not offered (a
 * manifest face such as the pan's), and says where it is driven from.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getHintState } from '@openjammer/oj-ui';
import { afterEach, describe, expect, it } from 'vitest';
import { EffectNode } from '../../components/Nodes/EffectNode';
import { MultiplierNode } from '../../components/Nodes/MultiplierNode';
import { drivenFacePaths } from '../faces';
import { emptyOverlay, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import shipped from './fixtures/kinds.json';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model: CoreModel = {
    kinds: KINDS,
    patch: docFromLines([
        'node lfo ctl.lfo rate=0.5',
        'node f audio.filter',
        'node g audio.gain',
        'node p audio.pan',
        'wire lfo.value -> f.cutoff',
        'wire lfo.value -> g.gain',
        'wire lfo.value -> p.pan',
    ]),
    layout: docFromLines([]),
};
const nodes = projectGraph(model, emptyOverlay()).nodes;

afterEach(cleanup);

describe('driven inputs on bespoke faces', () => {
    it('maps a driven input to the face field it fills', () => {
        expect(drivenFacePaths(nodes.get('f')!.data as Record<string, unknown>)).toEqual(new Map([['params.frequency', 'lfo.value']]));
        expect(drivenFacePaths(nodes.get('p')!.data as Record<string, unknown>)).toEqual(new Map([['pan', 'lfo.value']]));
        expect(drivenFacePaths(nodes.get('lfo')!.data as Record<string, unknown>).size).toBe(0);
    });

    it('marks the effect knob a wire drives and leaves the other free', () => {
        const { container } = render(<EffectNode node={nodes.get('f')!} />);
        const driven = container.querySelector('[data-driven-by="lfo.value"]');
        expect(driven).not.toBeNull();
        expect(driven!.className).toContain('is-disabled');
        fireEvent.pointerEnter(driven!, { pointerType: 'mouse' });
        expect(getHintState().target?.hint).toBe('frequency is driven by lfo.value');
        expect(container.querySelectorAll('.oj-knob-wrap:not(.is-disabled)').length).toBe(1);
    });

    it('stills the multiplier a wire drives and says from where', () => {
        render(<MultiplierNode node={nodes.get('g')!} />);
        expect(screen.getByText('driven by lfo.value')).toBeTruthy();
    });
});
