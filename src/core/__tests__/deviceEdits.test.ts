import { describe, expect, it } from 'vitest';
import shipped from './fixtures/kinds';
import type { Control } from '../../midi/devices';
import { arriveLines, controlWire, joinLines, takeDials, takeKeys, takenTo, type Known } from '../deviceEdits';
import { patchAfter, wiresInto } from '../joins';
import { emptyOverlay, type CoreModel } from '../projection';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';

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

    it('leaves an instrument as loud as it was made with the fader all the way up, unless it was louder', () => {
        const map = (synth: string) => arrive(model(START.map((line) => (line.startsWith('node synth') ? synth : line)), PLACES))!.lines.find((line) => line.startsWith('set keys.map'));
        expect(map('node synth instrument.synth')).toContain('f1=82~1');
        expect(map('node synth instrument.synth level=2')).toContain('f1=82:0..4~2');
    });

    it('pulls the drawbars of an organ with its faders, and goes on with its knobs', () => {
        const minilab = { ...FACE, controls: [...Array.from({ length: 8 }, (_, i): Control => ['knob', `${i + 1}`, `${70 + i}`]), ...Array.from({ length: 4 }, (_, i): Control => ['fader', `${i + 1}`, `${82 + i}`])] };
        for (const kind of ['audio.organ', 'instrument.organ']) {
            const { lines } = arrive(model(START.map((line) => line.replace('audio.poly', kind)), PLACES), [], minilab)!;
            expect(lines.filter((line) => / -> synth\.(d\d+|rotor|level)$/.test(line))).toEqual([
                'wire keys.f1 -> synth.d16', 'wire keys.f2 -> synth.d513', 'wire keys.f3 -> synth.d8', 'wire keys.f4 -> synth.d4',
                'wire keys.k1 -> synth.d223', 'wire keys.k2 -> synth.d2', 'wire keys.k3 -> synth.d135', 'wire keys.k4 -> synth.d113', 'wire keys.k5 -> synth.d1',
                'wire keys.k6 -> synth.rotor',
            ]);
            expect(lines.find((line) => line.startsWith('set keys.map'))).toMatch(/f1=82:0\.\.8~8 .*f4=85:0\.\.8~3/);
        }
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

    it('plays an instrument only a track plays through that track, the one of the chosen track first', () => {
        const track = (id: string) => [`node ${id} timeline.track`, `node ${id}-voice audio.poly`, `node ${id}-out audio.out`, `wire ${id}.notes -> ${id}-voice.notes`, `wire ${id}-voice.audio -> ${id}-out.audio`];
        const at = model([...track('one'), ...track('two')]);
        const first = arrive(at)!;
        expect(first.lines).toEqual(expect.arrayContaining([`wire ${first.node}.notes -> one.input`, `wire ${first.node}.f1 -> one-voice.level`, `wire ${first.node}.bend -> one-voice.bend`]));
        const { node, lines } = arrive(at, ['two'])!;
        expect(lines).toEqual(expect.arrayContaining([`wire ${node}.notes -> two.input`, `wire ${node}.f1 -> two-voice.level`]));
        expect(lines.some((line) => line.startsWith('wire') && line.includes('one'))).toBe(false);
        // Its dials are found behind the track too, by controls that come to be known later.
        expect(takeDials(model([...track('one'), 'node m midi.in name="Box"', 'wire m.notes -> one.input']), 'm', FACE)).toContain('wire m.f1 -> one-voice.level');
    });

    it('brings a synth and a speaker to an empty canvas, and nothing where nothing makes a sound', () => {
        const { node, lines } = arrive(model([]))!;
        const patch = patchAfter(model([]).patch, lines);
        const [synth, out] = ['instrument.synth', 'audio.out'].map((kind) => [...patch.nodes].find(([, one]) => one.kind === kind)?.[0]);
        expect([...patch.wires]).toEqual(expect.arrayContaining([[`${synth}.notes`, `${node}.notes`], [`${out}.audio`, `${synth}.audio`], [`${synth}.level`, `${node}.f1`], [`${synth}.bend`, `${node}.bend`]]));
        // Left to right, none on another.
        const x = [node, synth, out].map((id) => Number(new RegExp(`^layout node ${id} place x=(-?\\d+)`).exec(lines.find((line) => line.startsWith(`layout node ${id} `))!)![1]));
        expect(x[1]! - x[0]!).toBeGreaterThan(272);
        expect(x[2]! - x[1]!).toBeGreaterThan(200);
        // The speaker that is there is the one it plays on.
        const beside = arrive(model(['node out audio.out'], ['node out place x=800 y=0']))!;
        expect(beside.lines.filter((line) => line.startsWith('node '))).toHaveLength(2);
        expect(beside.lines.some((line) => line.endsWith('-> out.audio'))).toBe(true);
        // A box of knobs plays nothing, and pictures want no synth.
        const made = (at: CoreModel, face = FACE) => arrive(at, [], face)!.lines.filter((line) => line.startsWith('node '));
        expect(made(model([]), { ...FACE, controls: controls.slice(0, 3) })).toHaveLength(1);
        expect(made(model(['node f audio.filter']))).toHaveLength(1);
    });

    it('bends and holds beside a device that plays the same instrument, and leaves another hand on the wheel alone', () => {
        const patch = ['node m midi.in name="Other"', 'node synth instrument.synth', 'node out audio.out', 'wire m.notes -> synth.notes', 'wire m.bend -> synth.bend', 'wire m.sustain -> synth.pedal', 'wire m.wheel -> synth.wheel', 'wire synth.audio -> out.audio'];
        const at = model(patch, PLACES);
        const { node, lines } = arrive(at)!;
        const now = patchAfter(at.patch, lines);
        for (const [input, output] of [['notes', 'notes'], ['bend', 'bend'], ['pedal', 'sustain'], ['wheel', 'wheel']]) expect(wiresInto(now, `synth.${input}`).map(({ from }) => from).sort()).toEqual([`${node}.${output}`, `m.${output}`].sort());
        // A wheel of the second that is given to a dial, and then back, leaves the first one's as it is.
        const wheel: Control = ['wheel', 'Mod', '1'];
        const given = (patchNow: CoreDoc, to: string) => patchAfter(patchNow, takenTo({ ...at, patch: patchNow }, node, [wheel], wheel, to) as string[]);
        const moved = given(now, 'synth.tone');
        expect(moved.wires.get('synth.wheel')).toBe('m.wheel');
        expect(wiresInto(given(moved, 'synth.wheel'), 'synth.wheel').map(({ from }) => from)).toEqual(['m.wheel', `${node}.wheel`]);
        const wave = model([...patch.filter((line) => !line.includes('.bend')), 'node lfo ctl.lfo', 'wire lfo.value -> synth.bend'], PLACES);
        expect(arrive(wave)!.lines.some((line) => /\.bend ->/.test(line))).toBe(false);
    });

    it('brings a synth of its own where all there is has something else to play it', () => {
        const patch = ['node steps note.steps', 'node kit audio.drums', 'node out audio.out', 'wire steps.notes -> kit.notes', 'wire kit.audio -> out.audio'];
        const at = model(patch, ['node steps place x=0 y=0', 'node kit place x=400 y=0', 'node out place x=800 y=0']);
        const { node, lines } = arrive(at)!;
        const now = patchAfter(at.patch, lines);
        const synth = [...now.nodes].find(([, { kind }]) => kind === 'instrument.synth')![0];
        expect(now.wires.get(`${synth}.notes`)).toBe(`${node}.notes`);
        // Both are heard at the speaker that is there, and what plays the kit is left alone.
        expect(wiresInto(now, 'out.audio').map(({ from }) => from).sort()).toEqual(['kit.audio', `${synth}.audio`]);
        expect(now.wires.get('kit.notes')).toBe('steps.notes');
        // A keyboard card whose cable was taken out is left as it is.
        const loose = arrive(model(['node keys keys.in', 'node out audio.out']))!;
        expect(loose.node).not.toBe('keys');
        expect(loose.lines.some((line) => line.startsWith('node synth '))).toBe(true);
    });

    it('gives each card one place, also in a patch that has none', () => {
        const { lines } = arrive(model(['node clock ctl.transport', 'node out audio.out']))!;
        const placed = lines.flatMap((line) => /^layout node (\S+) /.exec(line)?.[1] ?? []);
        expect(new Set(placed).size).toBe(placed.length);
        expect(placed).toContain('out');
    });

    it('is a keyboard when a key brought it, though nobody knows it', () => {
        const kinds = (byKey: boolean) => arriveLines(model([]), emptyOverlay(), 'Box', null, new Set(), new Set(), new Map(), byKey)!.lines.filter((line) => line.startsWith('node ')).map((line) => line.split(' ')[2]);
        expect(kinds(true)).toContain('instrument.synth');
        expect(kinds(false)).toEqual(['midi.in']);
    });

    it('plays the drum kit nothing plays with its pads, and the instrument with its keys', () => {
        const pads = { ...FACE, controls: [...controls, ['pad', '1', 'n36@10'] as Control] };
        const kit = ['node kit audio.drums', 'node b audio.out', 'wire kit.audio -> b.audio'];
        const split = arrive(model([...START, ...kit], PLACES), [], pads)!;
        expect(split.lines).toContain(`wire ${split.node}.pads -> kit.notes`);
        expect(split.lines.some((line) => line.includes('.notes -> kit'))).toBe(false);
        // With no keyboard there either, its keys go to the synth, not to the drums that come first.
        const loose = arrive(model([...kit, 'node synth audio.poly', 'node out audio.out', 'wire synth.audio -> out.audio']), [], pads)!;
        expect(loose.lines).toEqual(expect.arrayContaining([`wire ${loose.node}.notes -> synth.notes`, `wire ${loose.node}.pads -> kit.notes`]));
        // One of two kits is played by steps: the other is for the pads.
        expect(arrive(model([...START, ...kit, 'node two audio.drums', 'node steps note.steps', 'wire steps.notes -> two.notes'], PLACES), [], pads)!.lines).toContain('wire keys.pads -> kit.notes');
        // Drums that something plays stay with it, and a device with no pads leaves them alone.
        expect(arrive(model([...START, ...kit, 'node steps note.steps', 'wire steps.notes -> kit.notes'], PLACES), [], pads)!.lines.join()).not.toContain('.pads');
        expect(arrive(model([...START, ...kit], PLACES))!.lines.join()).not.toContain('.pads');
    });

    it('plays drums where it is drums itself: the kit nobody plays, one that is played with it, or one it brings', () => {
        const drums = { ...FACE, controls: [['pad', '', 'n38@10'], ['wheel', 'Hi-hat', '4']] as Control[] };
        const wires = (at: CoreModel) => {
            const { node, lines } = arrive(at, [], drums)!;
            return { node, lines, patch: patchAfter(at.patch, lines, KINDS) };
        };
        // The keyboard keeps its seat and its synth, and the kit is heard at the speaker that is there.
        const alone = wires(model(START, PLACES));
        const brought = [...alone.patch.nodes].find(([, { kind }]) => kind === 'instrument.drums')![0];
        expect(alone.patch.nodes.get('keys')?.kind).toBe('keys.in');
        expect([...alone.patch.wires].filter(([, from]) => from.startsWith(`${alone.node}.`))).toEqual([[`${brought}.notes`, `${alone.node}.pads`]]);
        expect(wiresInto(alone.patch, 'out.audio').map(({ from }) => from).sort()).toEqual([`${brought}.audio`, 'synth.audio'].sort());
        const kit = ['node kit audio.drums', 'wire kit.audio -> out.audio'];
        const free = wires(model([...START.slice(0, -1), ...kit], PLACES));
        expect(free.patch.wires.get('kit.notes')).toBe(`${free.node}.pads`);
        // Somebody's pads play the kit already: both do. A sequencer's kit is left to it.
        const both = wires(model([...START.slice(0, -1), ...kit, 'node m midi.in name="Other"', 'wire m.pads -> kit.notes'], PLACES));
        expect(wiresInto(both.patch, 'kit.notes').map(({ from }) => from).sort()).toEqual(['m.pads', `${both.node}.pads`].sort());
        const steps = wires(model([...START.slice(0, -1), ...kit, 'node steps note.steps', 'wire steps.notes -> kit.notes'], PLACES));
        expect(steps.patch.wires.get('kit.notes')).toBe('steps.notes');
        expect([...steps.patch.nodes.values()].some(({ kind }) => kind === 'instrument.drums')).toBe(true);
    });

    it('gives the keys of a controller that a pad brought the instrument nothing plays, once they are found', () => {
        const at = model(['node m midi.in name="Box"', 'node kit audio.drums', 'node synth instrument.synth', 'wire m.pads -> kit.notes']);
        expect(takeKeys(at, 'm', new Set())).toEqual(expect.arrayContaining(['wire m.notes -> synth.notes', 'wire m.bend -> synth.bend']));
        // One whose cable was taken out plays nothing by itself.
        expect(takeKeys(model(['node m midi.in name="Box"', 'node synth instrument.synth']), 'm', new Set())).toEqual([]);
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
        // Also where a wave moves it around there: it is the dial that is set, not what moves it.
        patch.splice(patch.indexOf('wire m.k2 -> synth.release'), 1, 'node lfo ctl.lfo', 'node s ctl.sway', 'wire lfo.value -> s.by', 'wire m.k2 -> s.at', 'wire s.move -> synth.release');
        expect(swap({ ...FACE, controls: [controls[0]!] }).lines.slice(1, 3)).toEqual(['unwire s.at', 'set synth.release 0.3']);
        patch.splice(patch.indexOf('node lfo ctl.lfo'), 5, 'wire m.k2 -> synth.release');
        // One that is only another device beside a free instrument leaves the place alone.
        expect(arriveLines(model([...patch, 'node lead audio.poly']), emptyOverlay(), 'Box MIDI', FACE, new Set(), new Set(), new Map([['m', { face: null, gone: true }]]))!.node).not.toBe('m');
        expect(swap(FACE, new Map()).node).not.toBe('m');
    });

    it('presses what its own transport is for, and the pads of the one before it press what they pressed', () => {
        const pads = (n: number): Control[] => Array.from({ length: 4 }, (_, i): Control => ['pad', `${i + 1}`, `n${n + i}@10`]);
        const face = { ...FACE, controls: [...controls, ...pads(60)], does: 'play=20 stop=21' };
        const does = (lines: string[]) => lines.filter((line) => line.includes('.does'));
        expect(does(arrive(model(START, PLACES), [], face)!.lines)).toEqual(['set keys.does "play=20 stop=21"']);
        const patch = ['node m midi.in name="Old" does="play=107 loop=n38@10 record=64"', 'node synth audio.poly', 'wire m.notes -> synth.notes'];
        const was = { ...FACE, controls: pads(36), does: 'play=107' };
        expect(does(arriveLines(model(patch), emptyOverlay(), 'Box MIDI', face, new Set(), new Set(), new Map([['m', { face: was, gone: true }]]))!.lines)).toEqual(['set m.does "play=20 stop=21 loop=n62@10 record=64"']);
    });

    it('plays the instrument together with the device that plays it, and takes the dials still free', () => {
        const patch = ['node m midi.in name="Other" map="k1=20:0.001..5x~0.005"', 'node synth audio.poly', 'node out audio.out', 'wire m.notes -> synth.notes', 'wire m.bend -> synth.bend', 'wire m.k1 -> synth.attack', 'wire synth.audio -> out.audio'];
        const { node, lines } = arrive(model(patch, ['node m place x=0 y=0', 'node synth place x=400 y=0', 'node out place x=800 y=0']))!;
        expect(node).not.toBe('m');
        expect(lines).toEqual(expect.arrayContaining(['unwire synth.notes', 'node mix note.mix', 'wire m.notes -> mix.a', `wire ${node}.notes -> mix.b`, 'wire mix.notes -> synth.notes', `wire ${node}.f1 -> synth.level`]));
        expect(lines.some((line) => / -> synth\.attack$/.test(line))).toBe(false);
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
        expect(controlWire(at, controls, -1, 'm.k1', 'f.cutoff')).toEqual({ from: 'm.k1', lines: ['set m.map "k1=74:20..20000x~1000 k1!"'] });
        expect(controlWire(at, controls, -1, 'm.k1', 'out.volume').lines).toEqual(['set m.map "k1=74~1 k1!"']);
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

describe('a dial that something moves', () => {
    const at = model(['node m midi.in name="Box"', 'node synth audio.poly', 'node lfo ctl.lfo', 'node s ctl.sway', 'wire m.notes -> synth.notes', 'wire lfo.value -> s.by', 'wire s.move -> synth.level']);
    it('is one a device\'s control can take, and is moved around where that stands', () => {
        expect(takeDials(at, 'm', { controls: [['fader', '', '20']] })).toEqual([expect.stringContaining('set m.map'), 'wire m.f1 -> s.at']);
        const lines = joinLines(at, 'm', controls, [{ control: 'knob 1', to: 'synth.level' }, { control: 'fader 1', to: 'synth.level' }]) as string[];
        expect(lines.filter((line) => !line.startsWith('set'))).toEqual(['wire m.k1 -> s.at', 'unwire s.at', 'wire m.f1 -> s.at']);
    });
});

describe('controls an agent joins', () => {
    const patch = ['node m midi.in name="Box"', 'node f audio.filter', 'node out audio.out', 'node lfo ctl.lfo', 'wire lfo.value -> f.cutoff'];
    it('are called by name or by what they send, and take the place of what was there', () => {
        const lines = joinLines(model(patch), 'm', controls, [{ control: 'knob 1', to: 'f.cutoff' }, { control: controls[1]![2], to: 'out.volume' }]);
        expect(lines).toEqual(['unwire f.cutoff', 'set m.map "k1=74:20..20000x~1000 k1!"', 'wire m.k1 -> f.cutoff', expect.stringMatching(/^set m\.map "k1=74:20\.\.20000x~1000 k1! (\w\d)=\S+ \1!"$/), expect.stringMatching(/ -> out\.volume$/)]);
    });
    it('are refused where there is no such control or input', () => {
        expect(joinLines(model(patch), 'm', controls, [{ control: 'Knob 99', to: 'f.cutoff' }])).toEqual({ refused: 'm has no control Knob 99 to join' });
        expect(joinLines(model(patch), 'm', controls, [{ control: 'Knob 1', to: 'f.nothing' }])).toEqual({ refused: 'there is no input f.nothing' });
    });
});

describe('a control taken to another dial', () => {
    const patch = ['node m midi.in name="Box" map="k1=74:0.001..5x~0.005 k2=71:0..1~0.5 k3=74:0..1~0.3"', 'node synth audio.poly', 'node f audio.filter', 'wire m.k1 -> synth.attack', 'wire m.k2 -> synth.level', 'wire m.k3 -> f.resonance'];
    it('lets go of all it turned, each where it stood, and keeps its first output', () => {
        const after = patchAfter(model(patch).patch, takenTo(model(patch), 'm', controls, controls[0]!, 'f.cutoff') as string[]);
        expect([...after.wires]).toEqual([['synth.level', 'm.k2'], ['f.cutoff', 'm.k1']]);
        expect(after.nodes.get('synth')?.sets.get('attack')).toBe('0.005');
        expect(after.nodes.get('f')?.sets.get('resonance')).toBe('0.3');
        expect(after.nodes.get('m')?.sets.get('map')).toMatch(/^"k1=74:20\.\.20000x~\d+ k1! k2=71~0\.5"$/);
    });
    it('no longer moves what is played, when it is a wheel', () => {
        const wheels: Control[] = [['wheel', 'Pitch', 'bend'], ['wheel', 'Mod', '1']];
        const played = [...patch, 'wire m.bend -> synth.bend', 'node lead instrument.synth', 'wire m.wheel -> lead.wheel'];
        const given = (control: Control, to: string) => [...patchAfter(model(played).patch, takenTo(model(played), 'm', wheels, control, to) as string[]).wires];
        const before = [...model(played).patch.wires];
        expect(given(wheels[1]!, 'f.cutoff')).toEqual([...before.filter(([to]) => to !== 'lead.wheel'), ['f.cutoff', expect.stringMatching(/^m\.k\d$/)]]);
        expect(given(wheels[0]!, 'f.cutoff').map(([to]) => to)).not.toContain('synth.bend');
        // Given back to what it is made for, it is as it was.
        expect(given(wheels[1]!, 'lead.wheel')).toEqual(before);
    });
    it('takes out what stood between it and a button it pressed', () => {
        const pressing = [...patch.filter((line) => !line.includes('m.k3 ->')), 'node p audio.player', 'node t ctl.trigger', 'wire m.k3 -> t.value', 'wire t.trigger -> p.play'];
        const lines = takenTo(model(pressing), 'm', controls, controls[0]!, 'f.cutoff') as string[];
        expect(lines).toContain('del t');
        expect(lines.some((line) => line.startsWith('set t.'))).toBe(false);
        expect(patchAfter(model(pressing).patch, lines).nodes.has('t')).toBe(false);
    });
    it('lets go of an input that it turned with no place kept for it', () => {
        const old = patch.map((line) => line.replace(/k1=74\S*/, 'k1=74'));
        expect(old).not.toEqual(patch);
        const after = patchAfter(model(old).patch, takenTo(model(old), 'm', controls, controls[0]!, 'f.cutoff') as string[]);
        expect([...after.wires]).toEqual([['synth.level', 'm.k2'], ['f.cutoff', 'm.k1']]);
    });
    it('goes under what moves a dial, and gives a dial that something moves back its place', () => {
        const moved = [...patch, 'node lfo ctl.lfo', 'node s ctl.sway', 'wire lfo.value -> s.by', 'wire s.move -> f.cutoff'];
        const there = patchAfter(model(moved).patch, takenTo(model(moved), 'm', controls, controls[0]!, 'f.cutoff') as string[]);
        expect(there.wires.get('s.at')).toBe('m.k1');
        expect(there.wires.get('f.cutoff')).toBe('s.move');
        expect(there.nodes.get('synth')?.sets.get('attack')).toBe('0.005');
        const back = patchAfter(there, takenTo({ ...model(moved), patch: there }, 'm', controls, controls[0]!, 'f.resonance') as string[]);
        expect(back.wires.has('s.at')).toBe(false);
        expect(back.wires.get('f.cutoff')).toBe('s.move');
        expect(back.nodes.get('f')?.sets.has('cutoff')).toBe(true);
        expect(back.wires.get('f.resonance')).toBe('m.k1');
    });
    it('takes the place of the control that turned the dial until now', () => {
        const after = patchAfter(model(patch).patch, takenTo(model(patch), 'm', controls, controls[0]!, 'synth.level') as string[]);
        expect([...after.wires]).toEqual([['synth.level', 'm.k1']]);
    });
});
