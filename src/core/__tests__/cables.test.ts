import { describe, expect, it } from 'vitest';
import type { Connection } from '../../engine/types';
import { bundleLines, bundleOutputs, cablesOf, joinOf, matchBundle, moveRopeLines, ropeKey } from '../cables';
import type { CoreModel } from '../projection';
import { docFromLines, type Kind, type KindPort } from '../protocol';
import shipped from './fixtures/kinds.json';

const SHIPPED = (shipped as Kind[]).map((kind): [string, Kind] => [kind.id, kind]);
const port = (name: string, flow: KindPort['flow'], type: string): KindPort => ({ name, flow, type });
const notes = (name: string) => port(name, 'event', 'note');
/** A group with three row inputs and two sound outputs, as the group command makes one. */
const GROUP: Kind = {
    id: 'group.1',
    dir: null,
    patch: true,
    in: [notes('row1'), notes('row2'), notes('row3')],
    out: [port('lead', 'stream', 'audio'), port('bass', 'stream', 'audio')],
};
const KINDS = new Map<string, Kind>([...SHIPPED, [GROUP.id, GROUP]]);

function model(patch: string[]): CoreModel {
    return { kinds: KINDS, patch: docFromLines(patch), layout: docFromLines([]) };
}

const wire = (source: string, sourcePort: string, target: string, targetPort: string, type: Connection['type'] = 'control'): Connection => ({
    id: `${target}.${targetPort}`,
    sourceNodeId: source,
    sourcePortId: sourcePort,
    targetNodeId: target,
    targetPortId: targetPort,
    type,
});

describe('cables of a level', () => {
    it('makes the wires between two nodes one rope, and leaves single wires as they were, in order', () => {
        const wires = [
            wire('keys', 'row1', 'g', 'row1'),
            wire('osc', 'audio', 'out', 'audio', 'audio'),
            wire('keys', 'row2', 'g', 'row2'),
            wire('keys', 'row3', 'g', 'row3'),
            wire('keys', 'sustain', 'lead', 'sustain'),
        ];
        const { single, ropes } = cablesOf(wires);
        expect(single.map((w) => w.id)).toEqual(['out.audio', 'lead.sustain']);
        expect(ropes).toHaveLength(1);
        expect(ropes[0]!.key).toBe(ropeKey(wires[0]!));
        expect(ropes[0]!.wires.map((w) => w.id)).toEqual(['g.row1', 'g.row2', 'g.row3']);
    });

    it('keeps sound and control between the same two nodes apart: a cable has one colour', () => {
        const { single, ropes } = cablesOf([wire('g', 'lead', 'mix', 'a', 'audio'), wire('g', 'level', 'mix', 'level')]);
        expect(ropes).toEqual([]);
        expect(single).toHaveLength(2);
    });

    it('gives a level with no rope every wire back as it was', () => {
        const wires = Array.from({ length: 3000 }, (_, i) => wire(`n${i}`, 'audio', `n${i + 1}`, 'audio', 'audio'));
        const { single, ropes } = cablesOf(wires);
        expect(single).toEqual(wires);
        expect(single).toHaveLength(3000);
        expect(ropes).toHaveLength(0);
    });
});

describe('a bundle handle', () => {
    it('carries a keyboard\'s rows, and a group\'s outputs when it has two or more', () => {
        expect(bundleOutputs(KINDS.get('keys.in'))).toEqual(['row1', 'row2', 'row3']);
        expect(bundleOutputs(GROUP)).toEqual(['lead', 'bass']);
        expect(bundleOutputs({ ...GROUP, out: [GROUP.out[0]!] })).toEqual([]);
        expect(bundleOutputs(KINDS.get('audio.voice'))).toEqual([]);
        expect(bundleOutputs(undefined)).toEqual([]);
    });
});

describe('matching a bundle on a node', () => {
    const rows = [notes('row1'), notes('row2'), notes('row3')];
    const all = () => true;

    it('takes inputs of the same name first', () => {
        const inputs = [notes('row3'), notes('row2'), notes('row1')];
        expect(matchBundle(rows, inputs, all)).toEqual([['row1', 'row1'], ['row2', 'row2'], ['row3', 'row3']]);
    });

    it('then free inputs that carry the same flow and type, in order', () => {
        const inputs = [port('level', 'value', 'number'), notes('a'), port('audio', 'stream', 'audio'), notes('b')];
        expect(matchBundle(rows, inputs, all)).toEqual([['row1', 'a'], ['row2', 'b']]);
    });

    it('leaves out a wired input, and an output with nothing to go to', () => {
        expect(matchBundle(rows, [notes('a'), notes('b')], (input) => input !== 'a')).toEqual([['row1', 'b']]);
        expect(matchBundle(rows, [port('level', 'value', 'number')], all)).toEqual([]);
    });

    it('starts from the input it was dropped on, then the ones before it', () => {
        const inputs = [notes('a'), notes('b'), notes('c')];
        expect(matchBundle(rows, inputs, all, undefined, 'b')).toEqual([['row1', 'b'], ['row2', 'c'], ['row3', 'a']]);
    });

    it('gives outputs wired nowhere yet first: the rows on three instruments, one after another', () => {
        const wired = new Set(['row1']);
        expect(matchBundle(rows, [notes('notes')], all, (o) => wired.has(o))).toEqual([['row2', 'notes']]);
    });

    it('a stream carries to any stream, whatever its type is called', () => {
        expect(matchBundle([port('lead', 'stream', 'audio')], [port('a', 'stream', 'mono')], all)).toEqual([['lead', 'a']]);
    });
});

describe('the lines of a bundle', () => {
    const patch = ['node keys keys.in', 'node lead audio.voice', 'node mid audio.voice', 'node low audio.voice', 'node g group.1', 'node mix audio.mix'];

    it('rows dropped on three instruments in turn give each its own row', () => {
        let m = model(patch);
        const drop = (target: string) => {
            const lines = bundleLines(m, 'keys', ['row1', 'row2', 'row3'], target)!;
            m = model([...patch, ...[...m.patch.wires.entries()].map(([to, from]) => `wire ${from} -> ${to}`), ...lines]);
            return lines;
        };
        expect(drop('lead')).toEqual(['wire keys.row1 -> lead.notes']);
        expect(drop('mid')).toEqual(['wire keys.row2 -> mid.notes']);
        expect(drop('low')).toEqual(['wire keys.row3 -> low.notes']);
        // All rows are out now: a fourth instrument takes the first again.
        expect(bundleLines(m, 'keys', ['row1', 'row2', 'row3'], 'lead')).toBeNull();
    });

    it('rows dropped on a group wire each row by name, in one edit', () => {
        expect(bundleLines(model(patch), 'keys', ['row1', 'row2', 'row3'], 'g')).toEqual([
            'wire keys.row1 -> g.row1',
            'wire keys.row2 -> g.row2',
            'wire keys.row3 -> g.row3',
        ]);
    });

    it('a group\'s outputs go to a mixer\'s inputs in order', () => {
        expect(bundleLines(model(patch), 'g', ['lead', 'bass'], 'mix')).toEqual(['wire g.lead -> mix.a', 'wire g.bass -> mix.b']);
    });

    it('asks for nothing on the node itself, or where nothing matches', () => {
        expect(bundleLines(model(patch), 'keys', ['row1'], 'keys')).toBeNull();
        expect(bundleLines(model(patch), 'keys', ['row1'], 'mix')).toBeNull();
    });

    it('moving a cable lets go of its wires and wires them on the other node, as one edit', () => {
        const wired = [...patch, 'wire keys.row1 -> g.row1', 'wire keys.row2 -> g.row2', 'wire keys.row3 -> g.row3', 'node h group.1'];
        expect(moveRopeLines(model(wired), ['g.row1', 'g.row2', 'g.row3'], 'h')).toEqual([
            'unwire g.row1',
            'unwire g.row2',
            'unwire g.row3',
            'wire keys.row1 -> h.row1',
            'wire keys.row2 -> h.row2',
            'wire keys.row3 -> h.row3',
        ]);
        // Onto the node it is on, or one with nothing it fits: nothing.
        expect(moveRopeLines(model(wired), ['g.row1', 'g.row2'], 'g')).toBeNull();
        expect(moveRopeLines(model(wired), ['g.row1', 'g.row2'], 'mix')).toBeNull();
    });

    it('moves one of two cables that add up in an input, and a sound with its track\'s mix', () => {
        const wired = ['node saw audio.saw', 'node osc audio.sine', 'node mix audio.mix', 'node out audio.out', 'node verb audio.reverb', 'wire saw.audio -> mix.a', 'wire osc.audio -> mix.b', 'wire mix.audio -> out.audio'];
        expect(moveRopeLines(model(wired), ['mix.b'], 'verb', undefined, ['osc.audio'])).toEqual(['unwire mix.b', 'wire osc.audio -> verb.audio']);
        expect(moveRopeLines(model(wired), ['mix.b'], 'out', undefined, ['osc.audio'])).toBeNull();
        const mixed = ['node saw audio.saw', 'node t1 timeline.track', 'node p audio.pan', 'node out audio.out', 'node verb audio.reverb', 'wire t1.pan -> p.pan', 'wire saw.audio -> p.audio', 'wire p.audio -> out.audio'];
        expect(moveRopeLines(model(mixed), ['out.audio'], 'verb', undefined, ['saw.audio'])).toEqual(['unwire out.audio', 'wire p.audio -> verb.audio']);
    });

    it('a cable whose wires changed since it was picked up is not moved', () => {
        const picked = ['keys.row1', 'keys.row2'];
        const wired = [...patch, 'wire keys.row1 -> g.row1', 'wire keys.row2 -> g.row2', 'node h group.1'];
        expect(moveRopeLines(model(wired), ['g.row1', 'g.row2'], 'h', undefined, picked)).toEqual([
            'unwire g.row1', 'unwire g.row2', 'wire keys.row1 -> h.row1', 'wire keys.row2 -> h.row2',
        ]);
        // Both rewired from another keyboard meanwhile: the move would carry that one's wires.
        const swapped = [...patch, 'node k2 keys.in', 'wire k2.row1 -> g.row1', 'wire k2.row2 -> g.row2', 'node h group.1'];
        expect(moveRopeLines(model(swapped), ['g.row1', 'g.row2'], 'h', undefined, picked)).toBeNull();
        // One of them let go meanwhile: not half of it.
        const half = [...patch, 'wire keys.row1 -> g.row1', 'node h group.1'];
        expect(moveRopeLines(model(half), ['g.row1', 'g.row2'], 'h', undefined, picked)).toBeNull();
        // Another row of the same keyboard in its place: not that one either.
        const other = [...patch, 'wire keys.row1 -> g.row1', 'wire keys.row3 -> g.row2', 'node h group.1'];
        expect(moveRopeLines(model(other), ['g.row1', 'g.row2'], 'h', undefined, picked)).toBeNull();
    });

    it('moving rows from a group onto an instrument: the rows count as free again', () => {
        const wired = [...patch, 'wire keys.row1 -> g.row1', 'wire keys.row2 -> g.row2'];
        expect(moveRopeLines(model(wired), ['g.row1', 'g.row2'], 'lead')).toEqual(['unwire g.row1', 'unwire g.row2', 'wire keys.row1 -> lead.notes']);
    });
});

describe('two cards joined without saying which socket', () => {
    const kind = (id: string) => KINDS.get(id);
    const any = () => true;

    it('joins sound to sound, and notes with the bend and the pedal that are played along', () => {
        expect(joinOf(kind('audio.poly'), kind('audio.out'), any)).toEqual([['audio', 'audio']]);
        expect(joinOf(kind('keys.in'), kind('audio.poly'), any)).toEqual([['notes', 'notes'], ['bend', 'bend'], ['sustain', 'sustain']]);
        expect(joinOf(kind('picture.plasma'), kind('picture.out'), any)).toEqual([['picture', 'picture']]);
    });

    it('puts the pedal of a keyboard into the pedal, never into the sustain of an envelope', () => {
        for (const id of ['audio.voice', 'audio.sampler', 'audio.string', 'audio.soundfont']) {
            const pairs = joinOf(kind('keys.in'), kind(id), any);
            expect(pairs, id).toContainEqual(['sustain', 'pedal']);
            expect(pairs.map(([, input]) => input), id).not.toContain('sustain');
        }
        const voice = kind('audio.voice')!;
        const written: Kind = { ...voice, id: 'my.voice', in: voice.in.filter((port) => port.name !== 'pedal') };
        expect(joinOf(kind('keys.in'), written, any).map(([output]) => output)).not.toContain('sustain');
        const taken = joinOf(kind('keys.in'), kind('audio.voice'), (input) => input !== 'pedal');
        expect(taken.map(([output]) => output)).not.toContain('sustain');
        const keys = kind('keys.in')!;
        expect(matchBundle(keys.out.filter((o) => o.name === 'sustain'), kind('audio.voice')!.in, any)).toEqual([['sustain', 'pedal']]);
    });

    it('takes the next free input, and only what is free', () => {
        expect(joinOf(kind('audio.sine'), kind('audio.mix'), any)).toEqual([['audio', 'a']]);
        expect(joinOf(kind('audio.sine'), kind('audio.mix'), (input) => input !== 'a')).toEqual([['audio', 'b']]);
        expect(joinOf(kind('audio.sine'), kind('audio.out'), (input) => input !== 'audio')).toEqual([]);
        expect(joinOf(kind('keys.in'), kind('audio.poly'), (input) => input !== 'bend')).toEqual([['notes', 'notes'], ['sustain', 'sustain']]);
    });

    it('never guesses which dial a number is for, and joins a trigger only when that is all there is', () => {
        expect(joinOf(kind('ctl.lfo'), kind('audio.gain'), any)).toEqual([]);
        expect(joinOf(kind('audio.out'), kind('audio.gain'), any)).toEqual([]);
        expect(joinOf(kind('ctl.pulse'), kind('audio.sample'), any)).toEqual([['tick', 'play']]);
        expect(joinOf(undefined, kind('audio.out'), any)).toEqual([]);
    });
});
