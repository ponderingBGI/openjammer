/**
 * Hand-made faces on the core: the control of an input a cable drives (the
 * multiplier's factor) moves with the cable and takes no hand.
 */

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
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
        'node g audio.gain',
        'node p audio.pan',
        'wire lfo.value -> g.gain',
        'wire lfo.value -> p.pan',
    ]),
    layout: docFromLines([]),
};
const nodes = projectGraph(model, emptyOverlay()).nodes;

afterEach(cleanup);

describe('driven inputs on bespoke faces', () => {
    it('maps a driven input to the face field it fills', () => {
        expect(drivenFacePaths(nodes.get('g')!.data as Record<string, unknown>)).toEqual(new Map([['factor', 'lfo.value']]));
        expect(drivenFacePaths(nodes.get('p')!.data as Record<string, unknown>)).toEqual(new Map([['pan', 'lfo.value']]));
        expect(drivenFacePaths(nodes.get('lfo')!.data as Record<string, unknown>).size).toBe(0);
    });

    it('lets the cable set the multiplier, and no hand', () => {
        const { container } = render(<MultiplierNode node={nodes.get('g')!} />);
        expect(container.querySelector('.oj-value-scrubber')!.className).toContain('is-disabled');
    });
});
