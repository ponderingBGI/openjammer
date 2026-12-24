/** Movement on a dial: what the card is told of it, and where it takes the dial, as the engine reckons. */

import { describe, expect, it } from 'vitest';
import { laneTrouble } from '../coreAutomation';
import { swayOf } from '../nodeKeys';
import { emptyOverlay, projectGraph, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';
import { swayed, swingOf } from '../sway';
import shipped from './fixtures/kinds.json';

const kinds = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const model: CoreModel = {
    kinds,
    layout: docFromLines([]),
    patch: docFromLines(['node lfo ctl.lfo', 'node s ctl.sway rest=0.5 depth=0.4', 'node lp audio.filter cutoff=600', 'node far ctl.scale', 'wire lfo.value -> s.by', 'wire s.move -> lp.cutoff', 'wire far.value -> lp.resonance']),
};

describe('movement on a dial', () => {
    it('is told to the card of the dial, with the cable from what moves it', () => {
        const { nodes, connections } = projectGraph(model, emptyOverlay());
        expect(nodes.has('s')).toBe(false);
        const { data } = nodes.get('lp')!;
        expect(swayOf(data, 'cutoff')).toEqual({ node: 's', depth: 0.4, rest: 0.5, min: 20, max: 20000 });
        expect(swayOf(data, 'resonance')).toBeUndefined();
        // The hand has it still.
        expect((data as unknown as { cutoff: number }).cutoff).toBe(600);
        expect([...connections.values()].map(({ sourceNodeId, targetPortId }) => `${sourceNodeId} ${targetPortId}`)).toContain('lfo cutoff');
    });

    it('names the cable that turns the dial, where one does', () => {
        const patch = docFromLines(['node hand ctl.scale', 'node lfo ctl.lfo', 'node s ctl.sway', 'node lp audio.filter', 'wire lfo.value -> s.by', 'wire hand.value -> s.at', 'wire s.move -> lp.cutoff']);
        const { nodes, connections } = projectGraph({ ...model, patch }, emptyOverlay());
        const { data } = nodes.get('lp')!;
        expect((data as unknown as { coreDriven: unknown }).coreDriven).toEqual({ cutoff: 'hand.value' });
        expect(swayOf(data, 'cutoff')?.node).toBe('s');
        expect([...connections.values()].map(({ sourceNodeId, targetPortId }) => `${sourceNodeId} ${targetPortId}`).sort()).toEqual(['hand cutoff', 'lfo cutoff']);
    });

    it('takes the dial along its own way, and no further than its ends', () => {
        const cutoff = { min: 20, max: 20000 };
        expect(swayed(cutoff, 200, 0.5)).toBeCloseTo(6324.555, 2);
        expect(swayed({ min: 0, max: 2 }, 0.5, 0.25)).toBe(1);
        expect(swayed({ min: 0, max: 2 }, 0.5, -1)).toBe(0);
        const [low, high] = swingOf({ node: 's', rest: 0.5, depth: 0.4, ...cutoff }, 600);
        expect(low * high).toBeCloseTo(600 * 600, 3);
        expect(swingOf({ node: 's', rest: 0, depth: 0.5, min: 0, max: 1 }, 0.25)).toEqual([0.25, 0.75]);
    });

    it('leaves the dial to a line of the song', () => {
        expect(laneTrouble(model.patch, kinds, 'lp.cutoff')).toBeNull();
        expect(laneTrouble(model.patch, kinds, 'lp.resonance')).toContain('Wired');
        // So does any kind whose output says that it only moves.
        const mine = new Map(kinds).set('my.wobble', { ...kinds.get('ctl.sway')!, id: 'my.wobble' });
        const patch = docFromLines(['node w my.wobble', 'node lp audio.filter', 'wire w.move -> lp.cutoff']);
        expect(laneTrouble(patch, mine, 'lp.cutoff')).toBeNull();
    });
});
