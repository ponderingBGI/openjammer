import { afterEach, describe, expect, it } from 'vitest';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import { between, joinedTo } from '../morph';
import { listenWith, useListening } from '../morphStore';
import { firstSets } from '../playsAtOnce';
import { closePatch, openPatch, settled, type OpenPatch } from './corePatch';

/** One fader that turns many dials: what a hand on a dial, on the fader and on a cable makes of the patch. */

const PATCH = ['node mood ctl.morph at=1', 'node lp audio.filter cutoff=400', 'node verb audio.reverb mix=0.2', 'node wobble ctl.lfo'];
const store = () => useGraphStore.getState();
const sets = ({ session }: OpenPatch, node: string) => Object.fromEntries(session.patch.nodes.get(node)!.sets);
const turn = async (node: string, data: Record<string, number>) => {
    store().updateNodeData(node, data);
    await settled();
};

afterEach(() => {
    listenWith(null);
    closePatch();
});

describe('a fader between two moods', () => {
    it('takes a dial that is turned while an end listens: that end has the new value, the other the old one', async () => {
        const patch = await openPatch(PATCH);
        listenWith({ node: 'mood', end: 'b' });
        await turn('lp', { cutoff: 4000 });
        await turn('verb', { mix: 0.8 });
        expect(patch.session.patch.wires).toEqual(new Map([['lp.cutoff', 'mood.v1'], ['verb.mix', 'mood.v2']]));
        // A cutoff goes by equal ratios, as its knob does; a mix does not.
        expect(sets(patch, 'mood')).toEqual({ at: '1', a1: '400', b1: '4000', log: '1', a2: '0.2', b2: '0.8' });
        expect(sets(patch, 'lp')).toEqual({ cutoff: '400' });
    });

    it('is one step of undo with everything else one turn did', async () => {
        const patch = await openPatch(PATCH);
        listenWith({ node: 'mood', end: 'b' });
        store().beginGesture();
        for (const cutoff of [500, 900, 2000]) await turn('lp', { cutoff });
        store().endGesture();
        await settled();
        expect(sets(patch, 'mood')).toMatchObject({ a1: '400', b1: '2000' });
        expect(useHistoryStore.getState().entries).toHaveLength(1);
        useHistoryStore.getState().undo();
        await settled();
        expect(patch.session.patch.wires.size).toBe(0);
        expect(sets(patch, 'mood')).toEqual({ at: '1' });
    });

    it('leaves alone what a cable turns, itself, and every dial once no end listens', async () => {
        const patch = await openPatch([...PATCH, 'wire wobble.value -> verb.mix']);
        listenWith({ node: 'mood', end: 'a' });
        await turn('mood', { at: 0.5, glide: 2 });
        expect(sets(patch, 'mood')).toEqual({ at: '0.5', glide: '2' });
        await turn('verb', { mix: 0.6 });
        listenWith(null);
        await turn('lp', { cutoff: 700 });
        expect(patch.session.patch.wires).toEqual(new Map([['verb.mix', 'wobble.value']]));
        expect(sets(patch, 'lp')).toEqual({ cutoff: '700' });
    });

    it('goes on being turned by hand: the dial goes where the hand puts it, and the nearer end gives way', async () => {
        const patch = await openPatch(['node mood ctl.morph at=0.75 a1=0.2 b1=0.6', 'node verb audio.reverb mix=0.2', 'wire mood.v1 -> verb.mix']);
        await turn('verb', { mix: 0.65 });
        const { a1, b1 } = sets(patch, 'mood');
        expect(a1).toBe('0.2');
        expect(between(Number(a1), Number(b1), 0.75, false)).toBeCloseTo(0.65, 5);
        // Back to what it would hold with no fader is a turn too.
        await turn('mood', { at: 0 });
        await turn('verb', { mix: 0.5 });
        await turn('verb', { mix: 0.2 });
        expect(sets(patch, 'mood').a1).toBe('0.2');
        // An end stays within what the dial can hold.
        await turn('mood', { at: 0.6 });
        await turn('verb', { mix: 1 });
        expect(sets(patch, 'mood').b1).toBe('1');
    });

    it('says so when it is full', async () => {
        const wires = Array.from({ length: 16 }, (_, i) => [`node lfo${i + 1} ctl.lfo`, `wire mood.v${i + 1} -> lfo${i + 1}.rate`]).flat();
        const { binding, session } = await openPatch([...PATCH, ...wires]);
        const said: string[] = [];
        binding.onNotice(({ text }) => said.push(text));
        listenWith({ node: 'mood', end: 'b' });
        await turn('lp', { cutoff: 900 });
        expect(said.join()).toContain('16 dials already');
        expect(session.patch.wires.has('lp.cutoff')).toBe(false);
        // A cable is told the same, and shares no place with another dial.
        said.length = 0;
        expect(store().addConnection('mood', 'v1', 'lp', 'cutoff')).toBeNull();
        await settled();
        expect(said.join()).toContain('16 dials already');
        expect(session.patch.wires.has('lp.cutoff')).toBe(false);
        // One that is moved from dial to dial takes its place along.
        store().reconnectConnection('lfo3.rate', 'mood', 'v3', 'lp', 'cutoff');
        await settled();
        expect(session.patch.wires.get('lp.cutoff')).toBe('mood.v3');
    });

    it('takes a cable pulled to a dial as it is, at a place of its own', async () => {
        const patch = await openPatch([...PATCH, 'wire mood.v1 -> verb.mix']);
        store().addConnection('mood', 'v1', 'lp', 'cutoff');
        await settled();
        expect(patch.session.patch.wires.get('lp.cutoff')).toBe('mood.v2');
        expect(sets(patch, 'mood')).toEqual({ at: '1', a2: '400', b2: '400', log: '2' });
    });

    it('takes several dials that one hand turns at once, each going its own way', async () => {
        const patch = await openPatch(PATCH);
        listenWith({ node: 'mood', end: 'b' });
        await turn('lp', { cutoff: 4000, resonance: 8 });
        expect(sets(patch, 'mood')).toMatchObject({ b1: '4000', b2: '8', log: '3' });
    });

    it('leaves a dial that has joined at its place, whatever cable of the fader is let go on it', async () => {
        const patch = await openPatch([...PATCH, 'wire mood.v1 -> verb.mix', 'wire mood.v2 -> lp.cutoff']);
        store().addConnection('mood', 'v1', 'lp', 'cutoff');
        await settled();
        expect(patch.session.patch.wires.get('lp.cutoff')).toBe('mood.v2');
    });

    it('listens to nothing once its patch is closed', async () => {
        await openPatch(PATCH);
        listenWith({ node: 'mood', end: 'b' });
        closePatch();
        expect(useListening.getState().listening).toBeNull();
    });

    it('starts on the right, where the other mood is made', () => {
        expect([...firstSets('ctl.morph')]).toEqual([['at', 1]]);
    });

    it('takes a dial that a wave swings as well, and the wave goes on around it', async () => {
        const waved = ['node sway ctl.sway rest=0.5', 'wire wobble.value -> sway.by', 'wire sway.move -> lp.cutoff'];
        const patch = await openPatch([...PATCH, ...waved]);
        listenWith({ node: 'mood', end: 'b' });
        await turn('lp', { cutoff: 4000 });
        listenWith(null);
        const wires = new Map([['sway.by', 'wobble.value'], ['lp.cutoff', 'sway.move'], ['sway.at', 'mood.v1']]);
        expect(patch.session.patch.wires).toEqual(wires);
        expect(sets(patch, 'mood')).toMatchObject({ a1: '400', b1: '4000' });
        // The hand still has it, through the fader.
        await turn('lp', { cutoff: 5000 });
        expect(sets(patch, 'mood')).toMatchObject({ a1: '400', b1: '5000' });
        expect(sets(patch, 'lp')).toEqual({ cutoff: '400' });
        expect(joinedTo(patch.binding.model(), 'mood').map(({ to }) => to)).toEqual(['lp.cutoff']);
        // Pulled again from the fader, it is there already.
        store().addConnection('mood', 'v2', 'lp', 'cutoff');
        await settled();
        expect(patch.session.patch.wires).toEqual(wires);
    });

    it('is drawn with each dial as high as it is turned at either end', async () => {
        const { binding } = await openPatch(['node mood ctl.morph a1=20 b1=20000 log=1 a2=0.25 b2=1', 'node lp audio.filter', 'node verb audio.reverb', 'wire mood.v1 -> lp.cutoff', 'wire mood.v2 -> verb.mix']);
        const [cutoff, mix] = joinedTo(binding.model(), 'mood');
        expect(cutoff).toMatchObject({ to: 'lp.cutoff', a: 0 });
        expect(cutoff!.b).toBeGreaterThan(0.95);
        expect(mix).toMatchObject({ to: 'verb.mix', a: 0.25, b: 1 });
    });
});

it('goes between two numbers as the kind does', () => {
    expect([0, 0.5, 1].map((t) => between(200, 3200, t, true))).toEqual([200, 800, 3200]);
    expect(between(200, 3200, 0.5, false)).toBe(1700);
    // Equal ratios need two numbers above zero.
    expect(between(0, 8, 0.5, true)).toBe(4);
});
