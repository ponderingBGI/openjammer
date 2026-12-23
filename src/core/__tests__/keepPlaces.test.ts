/**
 * Where cards stand when a project is opened again: once anything is placed, by
 * whatever way it came, the cards the page laid out itself have their places in
 * the file too, and a plugin's card is taken for the size it is drawn at.
 */

import { afterEach, expect, it } from 'vitest';
import { nodeSize } from '../projection';
import { docFromLines, type Kind, type KindPort } from '../protocol';
import { closePatch, openPatch } from './corePatch';

afterEach(closePatch);

it('an edit that places a node keeps every other where it is seen, but for those it places or takes away itself', async () => {
    const { binding, engine } = await openPatch(['node keys keys.in', 'node synth audio.poly', 'node gone audio.reverb', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
    const made = await binding.applyEdit(() => ['node verb audio.reverb', 'layout node verb place x=500 y=300', 'layout node out place x=900 y=40', 'del gone'], 'Add verb');
    expect(made.ok).toBe(true);
    const place = (id: string) => Object.fromEntries(engine.layout.nodes.get(id)?.sets ?? []);
    expect(place('keys')).toMatchObject({ x: '40', y: '40' });
    expect(Number(place('synth').x)).toBeGreaterThan(200);
    expect(place('out')).toMatchObject({ x: '900', y: '40' });
    expect([...engine.layout.nodes.keys()].sort()).toEqual(['keys', 'out', 'synth', 'verb']);
});

it('a plugin with hundreds of parameters is no taller than one with a few, and as wide as its row of dials', () => {
    const param = (_: unknown, n: number) => ({ name: `p${n}`, flow: 'value', type: 'number', default: 0, min: 0, max: 1 }) as KindPort;
    const plugin = (params: number) => ({ id: 'clap.x', in: [{ name: 'notes', flow: 'event', type: 'note' }, ...Array.from({ length: params }, param)], out: [{ name: 'audio', flow: 'stream', type: 'audio' }], plugin: { format: 'clap', name: 'X', instrument: true } }) as unknown as Kind;
    const size = (params: number) => nodeSize({ kinds: new Map([['clap.x', plugin(params)]]), patch: docFromLines(['node a clap.x']), layout: docFromLines([]) }, 'clap.x', 'a');
    expect(size(769)).toEqual(size(8));
    expect(size(769).width).toBe(32 + 78 * 6);
});
