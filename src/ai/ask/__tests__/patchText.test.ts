/** The patch as an agent reads it, and what its lines ask the engine for. */

import { describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds.json';
import { docFromLines, type Kind } from '../../../core/protocol';
import type { CoreModel } from '../../../core/projection';
import { planEdit, printKinds, printPatch, type EditPlace, type PlannedEdit } from '../patchText';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));
const HASH = 'ab'.repeat(32);
const PATCH = ['node osc audio.sine freq=220', 'node out audio.out', 'wire osc.audio -> out.audio'];
const PLACES: Record<string, { x: number; y: number }> = { osc: { x: 0, y: 0 }, out: { x: 600, y: 0 } };

const model = (patch: string[] = PATCH): CoreModel => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) });
const plan = (text: string, given: { patch?: string[]; claimed?: string[]; at?: EditPlace['at'] } = {}) =>
    planEdit(model(given.patch), new Set(given.claimed), text, { at: given.at, placeOf: (id) => PLACES[id] });
const planned = (...args: Parameters<typeof plan>): PlannedEdit => {
    const made = plan(...args);
    if ('refused' in made) throw new Error(made.refused);
    return made;
};
const ops = (made: PlannedEdit) => made.lines.filter((line) => !line.startsWith('layout '));
const placeOf = (made: PlannedEdit, id: string) => {
    const found = made.lines.map((line) => new RegExp(`^layout node ${id} place x=(-?\\d+) y=(-?\\d+)$`).exec(line)).find(Boolean)!;
    return { x: Number(found[1]), y: Number(found[2]) };
};

describe('what an agent reads', () => {
    it('is the patch in its own language, with a stored file named by the start of its hash', () => {
        expect(printPatch(model([...PATCH, `node pad audio.sampler sample=blob:${HASH}:kick.wav`]))).toBe(
            ['node osc audio.sine freq=220', 'node out audio.out', `node pad audio.sampler sample=blob:${HASH.slice(0, 12)}:kick.wav`, 'wire osc.audio -> out.audio'].join('\n'),
        );
    });

    it('is one line a kind, with what each port carries, and no converters', () => {
        const lines = printKinds(KINDS).split('\n');
        expect(lines.find((line) => line.startsWith('audio.lowpass '))).toMatch(/^audio\.lowpass \(audio~, cutoff=\d+\[20\.\.20000 Hz\]\) -> audio~$/);
        expect(lines.some((line) => line.startsWith('audio.widen '))).toBe(false);
        expect(lines.find((line) => line.startsWith('picture.openai '))).toContain('# the person starts each run');
    });
});

describe('an edit an agent writes', () => {
    it('puts a new node between two, and takes the old wire away first', () => {
        const made = planned('node lp audio.lowpass cutoff=800\nwire osc.audio -> lp.audio\nwire lp.audio -> out.audio');
        expect(ops(made)).toEqual(['node lp audio.lowpass cutoff=800', 'wire osc.audio -> lp.audio', 'unwire out.audio', 'wire lp.audio -> out.audio']);
        expect(made.added).toEqual(['lp']);
        expect(new Set(made.touched)).toEqual(new Set(['lp', 'osc', 'out']));
    });

    it('gives a new node another name when its own is taken or on its way, and follows it through', () => {
        const made = planned('node osc audio.saw\nwire osc.audio -> out.audio\nset osc.freq 110', { claimed: ['osc2'] });
        expect(ops(made)).toEqual(['node osc3 audio.saw', 'unwire out.audio', 'wire osc3.audio -> out.audio', 'set osc3.freq 110']);
        expect(made.renamed).toEqual(['osc -> osc3']);
    });

    it('names a stored file whole again', () => {
        const patch = [...PATCH, `node pad audio.sampler sample=blob:${HASH}:kick.wav`];
        expect(ops(planned(`node two audio.sampler sample=blob:${HASH.slice(0, 12)}:kick.wav`, { patch }))).toEqual([`node two audio.sampler sample=blob:${HASH}:kick.wav`]);
    });

    it('asks for nothing when it is so already', () => {
        expect(planned('wire osc.audio -> out.audio').lines).toEqual([]);
    });

    it('deletes a node with its wires, and does not call it touched', () => {
        const made = planned('del osc');
        expect(ops(made)).toContain('del osc');
        expect(made.touched).toEqual([]);
    });

    it.each([
        ['make it louder', 'line 1 is not an op'],
        ['', 'no line'],
        ['node a audio.lowpas', 'near it: audio.lowpass'],
        ['node a audio.saw\nnode a audio.sine', 'two nodes'],
        ['del ghost', 'no node ghost'],
    ])('refuses %j before the engine is asked', (text, why) => {
        expect(plan(text)).toEqual({ refused: expect.stringContaining(why) });
    });
});

describe('where new nodes go', () => {
    it('right of what feeds them, covering nothing', () => {
        const made = planned('node lp audio.lowpass\nwire osc.audio -> lp.audio');
        expect(placeOf(made, 'lp').x).toBeGreaterThan(100);
        const both = planned('node a audio.lowpass\nnode b audio.lowpass\nwire osc.audio -> a.audio\nwire osc.audio -> b.audio');
        expect(placeOf(both, 'a').x).toBe(placeOf(both, 'b').x);
        expect(Math.abs(placeOf(both, 'a').y - placeOf(both, 'b').y)).toBeGreaterThan(40);
    });

    it('left of what they feed, a chain in its order', () => {
        const made = planned('node s audio.saw\nnode lp audio.lowpass\nwire s.audio -> lp.audio\nwire lp.audio -> out.audio', { patch: ['node out audio.out'] });
        expect(placeOf(made, 's').x).toBeLessThan(placeOf(made, 'lp').x);
        expect(placeOf(made, 'lp').x).toBeLessThan(PLACES.out.x);
    });

    it('where the person pointed, when it is wired to nothing there', () => {
        expect(placeOf(planned('node s audio.saw', { at: { x: 2000, y: 1500 } }), 's')).toEqual({ x: 2000, y: 1500 });
    });
});
