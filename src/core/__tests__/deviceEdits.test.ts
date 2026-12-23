import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds.json';
import type { Control } from '../../midi/devices';
import { arriveLines, controlWire, joinLines, takeDials, type Known } from '../deviceEdits';
import { patchAfter, wiresInto } from '../joins';
import { emptyOverlay, type CoreModel } from '../projection';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((shipped as unknown as Kind[]).map((kind) => [kind.id, kind]));
const model = (patch: string[], layout: string[] = []): CoreModel => ({ kinds: KINDS, patch: docFromLines(patch), layout: docFromLines(layout) });
const controls: Control[] = [['knob', '1', '74'], ['knob', '2', '71'], ['fader', '1', '82'], ['keys', '', 'keys48-72']];
const FACE = { name: 'Box', height: 50, controls };
const START = ['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio'];
const PLACES = ['node keys place x=0 y=0', 'node synth place x=400 y=0', 'node out place x=800 y=0'];
const arrive = (at: CoreModel, chosen: string[] = [], face: typeof FACE | null = FACE) => arriveLines(at, emptyOverlay(), 'Box MIDI', face, new Set(chosen), new Set());

describe('a device that is plugged in', () => {
    it('takes the seat of the computer\'s keys, with loudness on a fader and every dial where it was', () => {
        const { node, lines } = arrive(model(START, PLACES))!;
        expect(node).toBe('keys');
        expect(lines.slice(0, 2)).toEqual(['kind keys midi.in', 'set keys.name "Box MIDI"']);
        expect(lines).toContain('wire keys.f1 -> synth.level');
        expect(lines).toContain('wire keys.k1 -> synth.attack');
        expect(lines.find((line) => line.startsWith('set keys.map'))).toMatch(/k1=74:0\.001\.\.5x~0\.005 .*f1=82~/);
    });

    it('is there already when a node hears it, and gives a midi.in that hears anything its name', () => {
        expect(arrive(model(['node m midi.in name="Box"']))).toBeNull();
        expect(arrive(model(['node m midi.in']))).toMatchObject({ node: 'm', lines: ['set m.name "Box MIDI"'] });
    });

    it('gets a card of its own beside an instrument nothing plays, and wires what is not wired', () => {
        const patch = [...START, 'node lead audio.poly', 'node m midi.in name="Other"', 'wire m.notes -> synth.sustain'].filter((line) => !line.includes('synth.sustain'));
        const { node, lines } = arrive(model(patch, [...PLACES, 'node lead place x=400 y=500', 'node m place x=0 y=900']))!;
        expect(lines.some((line) => line.startsWith(`node ${node} midi.in name="Box MIDI"`))).toBe(true);
        expect(lines).toContain(`wire ${node}.notes -> lead.notes`);
        expect(lines.some((line) => line.includes('-> synth.'))).toBe(false);
    });

    it('comes with its pitch wheel and pedal alone when nobody knows it yet', () => {
        const bends = ['wire keys.bend -> synth.bend', 'wire keys.sustain -> synth.sustain'];
        expect(arrive(model(START, PLACES), [], null)!.lines).toEqual(['kind keys midi.in', 'set keys.name "Box MIDI"', ...bends]);
        expect(arrive(model([...START, 'wire keys.bend -> synth.bend'], PLACES), [], null)!.lines.slice(2)).toEqual(bends.slice(1));
    });

    it.each([['audio.voice', 'pedal'], ['audio.sampler', 'pedal'], ['audio.soundfont', 'pedal'], ['audio.string', 'pedal'], ['audio.poly', 'sustain'], ['audio.pluck', null]])('sends its pedal to what holds notes on %s, never to the level of an envelope', (kind, input) => {
        const pedals = (lines: string[]) => lines.filter((line) => /^wire \S+\.sustain /.test(line)).map((line) => line.replace(/.*\./, ''));
        const seat = START.map((line) => line.replace('audio.poly', kind));
        expect(pedals(arrive(model(seat, PLACES))!.lines)).toEqual(input ? [input] : []);
        const beside = [...START, `node lead ${kind}`, 'node m midi.in name="Other"'];
        expect(pedals(arrive(model(beside, PLACES))!.lines)).toEqual(input ? [input] : []);
    });

    it('takes the place of a device that is gone, and its controls turn what that one\'s turned', () => {
        const old: Control[] = [['knob', '1', '20'], ['knob', '2', '21'], ['fader', '1', '22']];
        const patch = ['node m midi.in name="Old" map="k1=20:0.001..5x~0.01 k2=21:0.001..10x~0.3 f1=22~0.6"', 'node synth audio.poly', 'node out audio.out',
            'wire m.notes -> synth.notes', 'wire m.k1 -> synth.attack', 'wire m.k2 -> synth.release', 'wire m.f1 -> synth.level', 'wire synth.audio -> out.audio'];
        const swap = (face: typeof FACE, known: Known = new Map([['m', { face: { ...FACE, controls: old }, gone: true }]])) => arriveLines(model(patch), emptyOverlay(), 'Box MIDI', face, new Set(), new Set(), known)!;
        const { node, lines } = swap(FACE);
        expect(node).toBe('m');
        expect(lines.slice(0, 2)).toEqual(['set m.name "Box MIDI"', 'set m.map "k1=74:0.001..5x~0.01 k2=71:0.001..10x~0.3 f1=82~0.6"']);
        expect(lines.some((line) => line.startsWith('unwire') || line.startsWith('node '))).toBe(false);
        // A knob does for the fader it does not have; with nothing left, a dial stays where it is.
        expect(swap({ ...FACE, controls: [controls[0]!, controls[1]!, ['knob', '3', '75']] }).lines).toContain('set m.map "k1=74:0.001..5x~0.01 k2=71:0.001..10x~0.3 f1=75~0.6"');
        expect(swap({ ...FACE, controls: [controls[0]!] }).lines.slice(1, 6)).toEqual(['unwire synth.release', 'set synth.release 0.3', 'unwire synth.level', 'set synth.level 0.6', 'set m.map "k1=74:0.001..5x~0.01"']);
        // One that is only another device beside a free instrument leaves the place alone.
        expect(arriveLines(model([...patch, 'node lead audio.poly']), emptyOverlay(), 'Box MIDI', FACE, new Set(), new Set(), new Map([['m', { face: null, gone: true }]]))!.node).not.toBe('m');
        expect(swap(FACE, new Map()).node).not.toBe('m');
    });

    it('plays the instrument together with the device that plays it, and takes the dials still free', () => {
        const patch = ['node m midi.in name="Other" map="k1=20:0.001..5x~0.005"', 'node synth audio.poly', 'node out audio.out', 'wire m.notes -> synth.notes', 'wire m.bend -> synth.bend', 'wire m.k1 -> synth.attack', 'wire synth.audio -> out.audio'];
        const { node, lines } = arrive(model(patch, ['node m place x=0 y=0', 'node synth place x=400 y=0', 'node out place x=800 y=0']))!;
        expect(node).not.toBe('m');
        expect(lines).toEqual(expect.arrayContaining(['unwire synth.notes', 'node mix note.mix', 'wire m.notes -> mix.a', `wire ${node}.notes -> mix.b`, 'wire mix.notes -> synth.notes', `wire ${node}.f1 -> synth.level`]));
        expect(lines.some((line) => / -> synth\.(attack|bend)$/.test(line))).toBe(false);
        // Its card stands right under the other one, as tall as that is drawn.
        const under = arriveLines(model(patch, ['node m place x=0 y=0', 'node synth place x=400 y=0']), emptyOverlay(), 'Box MIDI', FACE, new Set(), new Set(), new Map([['m', { face: FACE, gone: false }]]))!;
        expect(under.node).toBe(node);
        const y = Number(/ y=(\d+)/.exec(under.lines.find((line) => line.startsWith(`layout node ${node} place`))!)![1]);
        expect(y).toBeGreaterThan(100);
        expect(y).toBeLessThan(400);
        // Once it is there, both are known to play the synth, and a third joins them.
        const both = patchAfter(docFromLines(patch), lines);
        const third = arriveLines({ ...model([]), patch: both }, emptyOverlay(), 'Third', null, new Set(), new Set())!;
        expect(wiresInto(patchAfter(both, third.lines), 'synth.notes').map(({ from }) => from)).toEqual(['m.notes', `${node}.notes`, `${third.node}.notes`]);
        // One of the two gone, the next takes its place and its cable.
        expect(arriveLines({ ...model([]), patch: both }, emptyOverlay(), 'Third', null, new Set(), new Set(), new Map([[node, { face: null, gone: true }]]))!.node).toBe(node);
    });

    it('is moved left when it is wider than the keys it takes over from', () => {
        const wide = { ...FACE, controls: [...controls.slice(0, 3), ['keys', '', 'keys21-108'] as Control] };
        expect(arrive(model(START, PLACES), [], wide)!.lines[0]).toMatch(/^layout set keys\.x -\d+$/);
    });
});

describe('a cable from a control', () => {
    it('writes the range of the input, and as far as the dial of a face goes', () => {
        const at = model(['node m midi.in name="Box"', 'node f audio.filter', 'node out audio.out']);
        expect(controlWire(at, controls, -1, 'm.k1', 'f.cutoff')).toEqual({ from: 'm.k1', lines: ['set m.map "k1=74:20..20000x~1000"'] });
        expect(controlWire(at, controls, -1, 'm.k1', 'out.volume').lines).toEqual(['set m.map "k1=74~1"']);
        // What is made for the input needs no map.
        expect(controlWire(at, controls, -1, 'm.notes', 'f.cutoff')).toEqual({ from: 'm.notes', lines: [] });
    });
});

describe('a control found on a device nobody drew', () => {
    it('takes a dial that is still free, and leaves what turns something alone', () => {
        const patch = ['node m midi.in name="Box" map="k1=20:0.001..5x~0.005"', 'node synth audio.poly', 'wire m.notes -> synth.notes', 'wire m.k1 -> synth.attack'];
        const lines = takeDials(model(patch), 'm', { controls: [['knob', '', '20'], ['knob', '', '21']] });
        expect(lines).toEqual([expect.stringMatching(/^set m\.map "k1=20:0\.001\.\.5x~0\.005 k2=21~/), 'wire m.k2 -> synth.level']);
        expect(takeDials(model(patch), 'm', { controls: [['knob', '', '20']] })).toEqual([]);
        // One only an agent spoke of may not be there: it waits until a hand has found it.
        expect(takeDials(model(patch), 'm', { controls: [['knob', '', '20'], ['knob', '', '21']], guessed: new Set(['21']) })).toEqual([]);
    });
});

describe('controls an agent joins', () => {
    const patch = ['node m midi.in name="Box"', 'node f audio.filter', 'node out audio.out', 'node lfo ctl.lfo', 'wire lfo.value -> f.cutoff'];
    it('are called by name or by what they send, and take the place of what was there', () => {
        const lines = joinLines(model(patch), 'm', controls, [{ control: 'knob 1', to: 'f.cutoff' }, { control: controls[1]![2], to: 'out.volume' }]);
        expect(lines).toEqual(['unwire f.cutoff', 'set m.map "k1=74:20..20000x~1000"', 'wire m.k1 -> f.cutoff', expect.stringMatching(/^set m\.map "k1=74:20\.\.20000x~1000 \w\d=\S+"$/), expect.stringMatching(/ -> out\.volume$/)]);
    });
    it('are refused where there is no such control or input', () => {
        expect(joinLines(model(patch), 'm', controls, [{ control: 'Knob 99', to: 'f.cutoff' }])).toEqual({ refused: 'm has no control Knob 99 to join' });
        expect(joinLines(model(patch), 'm', controls, [{ control: 'Knob 1', to: 'f.nothing' }])).toEqual({ refused: 'there is no input f.nothing' });
    });
});
