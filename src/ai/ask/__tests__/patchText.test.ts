/** The patch as an agent reads it, and what its lines ask the engine for. */

import { describe, expect, it } from 'vitest';
import shipped from '../../../core/__tests__/fixtures/kinds';
import workflows from '../../../core/__tests__/fixtures/comfyKinds.json';
import { docFromLines, type CoreDoc, type Kind } from '../../../core/protocol';
import type { CoreModel } from '../../../core/projection';
import { RECORDED } from '../../../core/recorded';
import { stepsBack } from '../../../utils/spawnPlacement';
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
const docLines = (doc: CoreDoc) => [...[...doc.nodes].map(([id, node]) => `node ${id} ${node.kind}`), ...[...doc.wires].map(([to, from]) => `wire ${from} -> ${to}`)];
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

    it('has the recorded instruments on one line, each with the keys it sounds on', () => {
        const lines = printKinds(KINDS).split('\n').filter((line) => line.startsWith('instrument.'));
        expect(lines).toHaveLength(1);
        for (const { kind } of RECORDED) expect(lines[0]).toContain(` ${kind.split('.')[1]} `);
        expect(lines[0]).toContain('piano A0..C8');
        expect(lines[0]).toContain('glockenspiel E3..D#6 with transpose=24');
    });

    it('is one line a kind, with what each port carries, and no converters', () => {
        const lines = printKinds(KINDS).split('\n');
        expect(lines.find((line) => line.startsWith('audio.lowpass '))).toMatch(/^audio\.lowpass \(audio~, cutoff=\d+\[20\.\.20000 Hz\], on=1\[0 off, 1 on\]\) -> audio~$/);
        expect(lines.some((line) => line.startsWith('audio.widen '))).toBe(false);
        expect(lines.find((line) => line.startsWith('picture.openai '))).toContain('# the person starts each run');
    });

    it('names the plugins of this computer without their hundreds of knobs, unless asked for', () => {
        const knobs = Array.from({ length: 300 }, (_, i) => ({ ...KINDS.get('audio.lowpass')!.in.find(({ name }) => name === 'cutoff')!, name: `knob_${i}` }));
        const plugin = (id: string, instrument: boolean) => [id, { ...KINDS.get('audio.lowpass')!, id, in: knobs, plugin: { format: 'clap', id, name: id, vendor: 'Acme', instrument, installed: true } } as Kind] as const;
        const kinds = new Map([...KINDS, plugin('clap.acme.hall', false), plugin('clap.acme.room', false), plugin('clap.acme.bell', true)]);
        const lines = printKinds(kinds).split('\n').filter((line) => line.startsWith('clap.'));
        expect(lines).toHaveLength(2);
        expect(lines.find((line) => line.includes('effects by Acme'))).toMatch(/: hall, room$/);
        expect(lines.join()).not.toContain('knob_0');
        expect(printKinds(kinds, true).split('\n').find((line) => line.startsWith('clap.acme.hall '))).toContain('knob_299');
    });

    it('says what the numbers of an input that chooses stand for', () => {
        const lines = printKinds(KINDS).split('\n');
        const choices = (kind: string, port: string) => lines.find((line) => line.startsWith(`${kind} `))!.match(new RegExp(`${port}=\\d+\\[([^\\]]*)\\]`))![1]!.split(', ');
        const span = (kind: string, port: string) => KINDS.get(kind)!.in.find(({ name }) => name === port)!.max! + 1;
        expect(choices('audio.voice', 'family')[0]).toBe('0 synth keys');
        // One name for each number the engine takes.
        expect(choices('audio.voice', 'family')).toHaveLength(span('audio.voice', 'family'));
        expect(choices('audio.voice', 'pedal')).toEqual(['0 off', '1 on']);
        expect(lines.find((line) => line.startsWith('note.arp '))).toContain('octaves=1[1..4 whole]');
        for (const [kind, port] of [['audio.filter', 'mode'], ['note.arp', 'order'], ['ctl.cycle', 'shape']] as const) expect(choices(kind, port), kind).toHaveLength(span(kind, port));
    });

    it('says whose a ComfyUI workflow is, what its choices are, and when it cannot run', () => {
        const lines = printKinds(new Map((workflows as unknown as Kind[]).map((kind) => [kind.id, kind]))).split('\n');
        const line = (id: string) => lines.find((one) => one.startsWith(`${id} `))!;
        expect(line('comfy.snow-fox')).toMatch(/"Snow fox", a workflow of their own in ComfyUI$/);
        expect(line('comfy.portrait')).toMatch(/cannot run, their ComfyUI lacks dreamshaper_8\.safetensors$/);
        expect(line('comfy.video-stitch')).toContain('direction:text[one of right, down, left, up]');
        expect(line('comfy.video-stitch')).toContain('a blueprint');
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
        expect(ops(made)).toEqual(['node osc3 audio.saw', 'node mix audio.mix', 'wire osc.audio -> mix.a', 'wire osc3.audio -> mix.b', 'unwire out.audio', 'wire mix.audio -> out.audio', 'set osc3.freq 110']);
        expect(made.renamed).toEqual(new Map([['osc', 'osc3']]));
    });

    it('adds a sound to those that are there, tells each wire of its own, and pulls out one of them or all', () => {
        const patch = docLines(planned('node saw audio.saw\nwire saw.audio -> out.audio\nnode bell audio.pluck\nwire bell.audio -> out.audio').after);
        const wires = (after: CoreDoc) => printPatch({ patch: after }).split('\n').filter((line) => line.startsWith('wire '));
        expect(wires(docFromLines(patch))).toEqual(['wire osc.audio -> out.audio', 'wire saw.audio -> out.audio', 'wire bell.audio -> out.audio']);
        expect(printPatch({ patch: docFromLines(patch) })).not.toContain('mix');

        const pulled = planned('unwire saw.audio -> out.audio', { patch });
        expect(wires(pulled.after)).toEqual(['wire osc.audio -> out.audio', 'wire bell.audio -> out.audio']);
        expect(pulled.touched).toEqual(['out']);
        const none = planned('unwire out.audio\nwire bell.audio -> out.audio', { patch }).after;
        expect([...none.wires]).toEqual([['out.audio', 'bell.audio']]);
        expect(none.nodes.size).toBe(4);
        expect(wires(planned('del osc', { patch }).after)).toHaveLength(2);
    });

    it('puts an effect in the place of the sound it hears, unless the edit keeps that sound too', () => {
        const echo = 'node echo audio.delay\nwire osc.audio -> echo.audio\nwire echo.audio -> out.audio';
        expect(printPatch({ patch: planned(echo).after })).not.toContain('wire osc.audio -> out.audio');
        for (const both of [`${echo}\nwire osc.audio -> out.audio`, `wire osc.audio -> out.audio\n${echo}`]) {
            const told = printPatch({ patch: planned(both).after });
            expect(told).toContain('wire osc.audio -> out.audio');
            expect(told).toContain('wire echo.audio -> out.audio');
        }
    });

    it('gives a mixer the agent wrote itself no place and no name: it is two wires', () => {
        const made = planned('node saw audio.saw\nnode m audio.mix\nunwire out.audio\nwire osc.audio -> m.a\nwire saw.audio -> m.b\nwire m.audio -> out.audio');
        expect(made.added).toEqual(['saw']);
        expect(made.lines.some((line) => line.startsWith('layout node m '))).toBe(false);
    });

    it('puts the quotes around a word that an agent forgot', () => {
        const patch = [...PATCH, 'node cut picture.openai'];
        expect(ops(planned('node oval picture.openai shape=wide\nset cut.shape tall', { patch }))).toEqual(['node oval picture.openai shape="wide"', 'set cut.shape "tall"']);
        expect(ops(planned('set cut.shape "very tall"', { patch }))).toEqual(['set cut.shape "very tall"']);
    });

    it('takes a colour as the web writes one, and leaves a comment and a text alone', () => {
        const patch = [...PATCH, 'node words picture.text'];
        expect(ops(planned('node sign picture.text colour=#fff back="#000000" text="#1 hit" # the sign\nset words.colour #FF0000\nset words.text #ff0000', { patch }))).toEqual([
            'node sign picture.text colour=1,1,1 back=0,0,0 text="#1 hit"',
            'set words.colour 1,0,0',
            'set words.text "#ff0000"',
        ]);
        expect(ops(planned('set words.text "a =#fff b"', { patch }))).toEqual(['set words.text "a =#fff b"']);
    });

    it('passes over what is said behind any line', () => {
        expect(ops(planned('unwire osc.audio -> out.audio # not yet'))).toEqual(['unwire out.audio']);
        expect(planned('tidy # so it can be read').lines.length).toBeGreaterThan(0);
        expect(planned('name osc Low hum # the drone').lines.join()).toContain('"Low hum"');
    });

    it('names a stored file whole again', () => {
        const patch = [...PATCH, `node pad audio.sampler sample=blob:${HASH}:kick.wav`];
        expect(ops(planned(`node two audio.sampler sample=blob:${HASH.slice(0, 12)}:kick.wav`, { patch }))).toEqual([`node two audio.sampler sample=blob:${HASH}:kick.wav`]);
    });

    it('wires a node again after its kind changed, whether or not the old wire would have held', () => {
        const patch = ['node osc audio.sine', 'node lp audio.lowpass', 'node out audio.out', 'wire osc.audio -> lp.audio', 'wire lp.audio -> out.audio'];
        const made = planned('kind lp ctl.lfo\nkind lp audio.lowpass\nwire osc.audio -> lp.audio', { patch });
        expect(ops(made)).toEqual(['unwire lp.audio', 'kind lp ctl.lfo', 'kind lp audio.lowpass', 'wire osc.audio -> lp.audio']);
        // What no later line is about is left to the engine.
        expect(ops(planned('kind lp audio.filter', { patch }))).toEqual(['kind lp audio.filter']);
        // What moved a dial that the new kind does not have goes with it.
        const swayed = [...PATCH, 'node by ctl.lfo', 'node s ctl.sway', 'wire by.value -> s.by', 'wire s.move -> osc.freq'];
        expect(ops(planned('kind osc audio.drums', { patch: swayed }))).toEqual(['kind osc audio.drums', 'del s']);
        // Written out by hand, it is one movement and not one on another.
        const byHand = ['node s ctl.sway depth=0.4', 'wire by.value -> s.by', 'wire s.move -> osc.freq'];
        expect(ops(planned(byHand.join('\n'), { patch: [...PATCH, 'node by ctl.lfo'] }))).toEqual(byHand);
    });

    it('names a node by the words a person says, which it then reads back', () => {
        const made = planned('name osc Moon light');
        expect(ops(made)).toEqual([]);
        expect(made.lines).toEqual(['layout node osc place x=0 y=0', 'layout node out place x=600 y=0', 'layout set osc.text "Moon light"']);
        expect(made.touched).toEqual(['osc']);
        expect(printPatch({ ...model(), layout: docFromLines(['node osc place x=0 y=0 text="Moon light"']) })).toContain('node osc audio.sine freq=220 # called Moon light');
        expect(plan('name ghost Boo')).toEqual({ refused: 'there is no node ghost' });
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

describe('what the timeline keeps backstage', () => {
    const PLAYED = [
        'node keys keys.in', 'node synth audio.voice', 'node out audio.out', 'node clock ctl.transport', 'node t1 timeline.track', 'node p audio.pan', 'node g audio.gain',
        'wire keys.notes -> t1.input', 'wire clock.beat -> t1.clock', 'wire t1.notes -> synth.notes',
        'wire synth.audio -> p.audio', 'wire t1.pan -> p.pan', 'wire p.audio -> g.audio', 'wire t1.gain -> g.gain', 'wire g.audio -> out.audio',
    ];

    it('is not told, only the wires the person sees', () => {
        expect(printPatch(model(PLAYED)).split('\n')).toEqual([
            'node keys keys.in', 'node synth audio.voice', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio',
        ]);
    });

    it('stays between what is wired: an effect goes after the track\'s mix, another keyboard before the track', () => {
        expect(ops(planned('node echo audio.delay\nwire synth.audio -> echo.audio\nwire echo.audio -> out.audio', { patch: PLAYED }))).toEqual([
            'node echo audio.delay', 'wire g.audio -> echo.audio', 'unwire out.audio', 'wire echo.audio -> out.audio',
        ]);
        expect(ops(planned('node pads midi.in\nwire pads.notes -> synth.notes', { patch: PLAYED }))).toEqual(['node pads midi.in', 'node mix note.mix', 'wire keys.notes -> mix.a', 'wire pads.notes -> mix.b', 'unwire t1.input', 'wire mix.notes -> t1.input']);
        expect(ops(planned('unwire synth.notes', { patch: PLAYED }))).toEqual(['unwire t1.input']);
    });
});

describe('where new nodes go', () => {
    it('a node that grew with its kind pushes away what it would lie on', () => {
        const places = { osc: { x: 0, y: 0 }, out: { x: 600, y: 0 }, under: { x: 0, y: 170 } } as Record<string, { x: number; y: number }>;
        const made = planEdit(model([...PATCH, 'node under audio.out']), new Set(), 'kind osc audio.drums', { placeOf: (id) => places[id], sizeOf: () => ({ width: 200, height: 150 }) });
        if ('refused' in made) throw new Error(made.refused);
        expect(placeOf(made, 'under').y).toBeGreaterThan(170);
        expect(placeOf(made, 'out')).toEqual({ x: 600, y: 0 });
    });

    it('a node that grew with a dial its new cable brings out does too', () => {
        const patch = ['node font audio.soundfont', 'node synth audio.filter', 'node lfo ctl.lfo', 'node lfo2 ctl.lfo', 'node lfo3 ctl.lfo', 'wire font.audio -> synth.audio'];
        const made = planEdit(model(patch), new Set(), 'wire lfo.value -> font.bend\nwire lfo2.value -> font.range\nwire lfo3.value -> font.transpose', { placeOf: (id) => ({ font: { x: 0, y: 0 }, synth: { x: 332, y: 0 }, lfo: { x: 0, y: 600 }, lfo2: { x: 0, y: 900 }, lfo3: { x: 0, y: 1200 } })[id], sizeOf: () => ({ width: 262, height: 172 }) });
        if ('refused' in made) throw new Error(made.refused);
        expect(placeOf(made, 'synth').x).toBeGreaterThanOrEqual(262 + 78);
        expect(made.lines.filter((line) => line.startsWith('layout') && line.includes('lfo.'))).toEqual([]);
    });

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

    it('left of what they feed also where there is no room for it in sight, so that no cable runs back', () => {
        const places: Record<string, { x: number; y: number }> = { osc: { x: 40, y: 40 }, out: { x: 300, y: 40 } };
        const made = planEdit(model(), new Set(), 'node keys keys.in\nnode bass audio.poly\nwire keys.notes -> bass.notes\nwire bass.audio -> out.audio', {
            placeOf: (id) => places[id], sizeOf: () => ({ width: 200, height: 160 }), view: { left: 0, top: 0, right: 1000, bottom: 500 },
        });
        if ('refused' in made) throw new Error(made.refused);
        expect(placeOf(made, 'keys').x).toBeLessThan(placeOf(made, 'bass').x);
        expect(placeOf(made, 'bass').x).toBeLessThan(places.out!.x);
    });

    it('says which sound gave its place to what it goes through now, unless it was asked for', () => {
        const echo = 'node send audio.gain\nnode echo audio.delay\nwire osc.audio -> send.audio\nwire send.audio -> echo.audio\nwire echo.audio -> out.audio';
        expect(planned(echo).gaveWay).toEqual([{ from: 'osc.audio', to: 'out.audio' }]);
        expect(planned(`${echo}\nwire osc.audio -> out.audio`).gaveWay).toEqual([]);
        expect(planned(`unwire out.audio\n${echo}`).gaveWay).toEqual([]);
        expect(planned('node two audio.sine\nwire two.audio -> out.audio').gaveWay).toEqual([]);
        expect(planned('del osc').gaveWay).toEqual([]);
        // What mixes several sounds is nobody's node: one more beside them moves none.
        const mixed = docLines(planned('node two audio.sine\nwire two.audio -> out.audio').after);
        expect(mixed.length).toBeGreaterThan(5);
        expect(planned('node three audio.sine\nwire three.audio -> out.audio', { patch: mixed }).gaveWay).toEqual([]);
    });

    describe('put in the middle of a wire', () => {
        const CARD = { width: 200, height: 160 };
        const into = (places: Record<string, { x: number; y: number }>, patch = PATCH) => {
            const lines = 'node echo audio.delay\nwire osc.audio -> echo.audio\nwire echo.audio -> out.audio';
            const made = planEdit(model(patch), new Set(), lines, { placeOf: (id) => places[id], sizeOf: () => CARD, view: { left: 0, top: 0, right: 600, bottom: 300 } });
            if ('refused' in made) throw new Error(made.refused);
            const pushed = new Map(Object.keys(places).flatMap((id) => (placeOf(made, id).x === places[id]!.x ? [] : [[id, placeOf(made, id).x] as const])));
            return { echo: placeOf(made, 'echo'), pushed };
        };

        it('goes right of what it hears where that lies past what it feeds, which moves on', () => {
            const { echo, pushed } = into({ osc: { x: 500, y: 400 }, out: { x: 420, y: 100 } });
            expect(echo.x).toBeGreaterThan(500 + CARD.width);
            expect(pushed.get('out')).toBeGreaterThan(echo.x + CARD.width);
        });

        it('stands in the gap when it fits, and nothing moves', () => {
            const { echo, pushed } = into({ osc: { x: 0, y: 0 }, out: { x: 900, y: 0 } });
            expect(echo).toEqual({ x: 270, y: 0 });
            expect(pushed.size).toBe(0);
        });

        it('else pushes what comes after it to the right, with what that would lie on', () => {
            const patch = [...PATCH, 'node next audio.out', 'node far audio.out', 'node under audio.out'];
            const { echo, pushed } = into({ osc: { x: 0, y: 0 }, out: { x: 260, y: 0 }, next: { x: 500, y: 40 }, far: { x: 3000, y: 0 }, under: { x: 260, y: 400 } }, patch);
            expect(echo).toEqual({ x: 270, y: 0 });
            expect(pushed.get('out')).toBeGreaterThan(echo.x + CARD.width);
            expect(pushed.get('next')! - pushed.get('out')!).toBe(240);
            expect([...pushed.keys()].sort()).toEqual(['next', 'out']);
        });
    });

    it('together when they are wired to each other, from left to right, clear of what is kept free', () => {
        const kept = { x: 0, y: 700, width: 240, height: 130 };
        const made = planEdit(
            model(),
            new Set(),
            'node speaker audio.out\nnode keys keys.in\nnode dirt audio.distortion\nnode bass audio.voice\nnode lp audio.filter\nwire keys.notes -> bass.notes\nwire bass.audio -> lp.audio\nwire lp.audio -> dirt.audio\nwire dirt.audio -> speaker.audio',
            { view: { left: 0, top: 0, right: 1440, bottom: 440 }, kept: [kept], placeOf: (id) => PLACES[id] },
        );
        if ('refused' in made) throw new Error(made.refused);
        const spots = ['keys', 'bass', 'lp', 'dirt', 'speaker'].map((id) => placeOf(made, id));
        for (const [i, spot] of spots.slice(1).entries()) expect(spot.x).toBeGreaterThan(spots[i]!.x);
        expect(new Set(spots.map(({ y }) => y)).size).toBe(1);
        for (const { x, y } of spots) expect(x > kept.x + kept.width || y > kept.y + kept.height || y + 60 < kept.y).toBe(true);
    });

    it('side by side in the order they were written: deck A over deck B', () => {
        const deck = (name: string) => [`node deck_${name} audio.sample`, `node eq_${name} audio.isolator`];
        const wires = (name: string) => [`wire deck_${name}.audio -> eq_${name}.audio`, `wire eq_${name}.audio -> fader.${name}`];
        const made = planEdit(model(), new Set(), [...deck('a'), ...deck('b'), 'node fader audio.crossfade', ...wires('b'), ...wires('a')].join('\n'), { placeOf: (id) => PLACES[id] });
        if ('refused' in made) throw new Error(made.refused);
        for (const part of ['deck', 'eq']) expect(placeOf(made, `${part}_a`).y).toBeLessThan(placeOf(made, `${part}_b`).y);
    });

    it('all of them anew when the canvas is tidied: each from left to right, apart, what hears nothing below', () => {
        const patch = ['node out audio.out', 'node low audio.lowpass', 'node osc audio.sine', 'node lone audio.sine', 'node b audio.sine', 'node b2 audio.lowpass', 'wire osc.audio -> low.audio', 'wire low.audio -> out.audio', 'wire b.audio -> b2.audio'];
        const messy: Record<string, { x: number; y: number }> = { out: { x: 10, y: 20 }, low: { x: 400, y: 30 }, osc: { x: 380, y: 60 }, lone: { x: 30, y: 25 }, b: { x: 500, y: 300 }, b2: { x: 480, y: 310 } };
        const size = { width: 200, height: 150 };
        const made = planEdit(model(patch), new Set(), 'tidy', { placeOf: (id) => messy[id], sizeOf: () => size });
        if ('refused' in made) throw new Error(made.refused);
        expect(ops(made)).toEqual([]);
        expect(made.lines).toHaveLength(6);
        const at = Object.fromEntries(Object.keys(messy).map((id) => [id, placeOf(made, id)]));
        expect([at.osc, at.low!.y, at.out!.y]).toEqual([{ x: 10, y: 20 }, 20, 20]);
        expect(at.low!.x).toBeGreaterThan(at.osc!.x + size.width);
        expect(at.out!.x).toBeGreaterThan(at.low!.x + size.width);
        expect(at.b!.y).toBeGreaterThan(at.osc!.y + size.height);
        expect(at.b2!.x).toBeGreaterThan(at.b!.x + size.width);
        expect(at.lone!.y).toBeGreaterThan(at.b!.y + size.height);
    });

    it('with room for the dials and sockets the edit\'s own cables bring out', () => {
        const patch = ['node font audio.soundfont', 'node synth audio.filter', 'wire font.audio -> synth.audio'];
        const size = { width: 262, height: 172 };
        const place = { placeOf: (id: string) => ({ font: { x: 0, y: 0 }, synth: { x: 332, y: 0 } })[id], sizeOf: () => size };
        const gap = (lines: string) => {
            const made = planEdit(model(patch), new Set(), `${lines}\ntidy`, place);
            if ('refused' in made) throw new Error(made.refused);
            return placeOf(made, 'synth').x - placeOf(made, 'font').x;
        };
        const lfos = 'node lfo ctl.lfo\nnode lfo2 ctl.lfo\nnode lfo3 ctl.lfo';
        // What is folded away comes out with a cable of its own: a fourth dial in the row.
        expect(gap(`${lfos}\nwire lfo.value -> font.bend\nwire lfo2.value -> font.range\nwire lfo3.value -> font.transpose`) - gap(lfos)).toBeGreaterThanOrEqual(78);
        // A keyboard with three places to go to shows three sockets, one under the other.
        const keys = planEdit(model(['node keys keys.in', 'node a audio.poly', 'node b audio.poly', 'node lone audio.sine']), new Set(), 'wire keys.notes -> a.notes\nwire keys.bend -> b.bend\ntidy', { placeOf: () => ({ x: 0, y: 0 }), sizeOf: () => ({ width: 300, height: 169 }), lifeSize: { width: 1500, height: 2000 } });
        if ('refused' in keys) throw new Error(keys.refused);
        expect(placeOf(keys, 'lone').y).toBeGreaterThanOrEqual(169 + 32 + 64);
    });

    it('where the person pointed, when it is wired to nothing there', () => {
        expect(placeOf(planned('node s audio.saw', { at: { x: 2000, y: 1500 } }), 's')).toEqual({ x: 2000, y: 1500 });
    });

    describe('with the canvas in sight known', () => {
        const view = { left: 0, top: 0, right: 1400, bottom: 800 };
        const CARD = { width: 300, height: 200 };
        const seen = (text: string, at?: { x: number; y: number }, inSight = view) => {
            const made = planEdit(model(), new Set(), text, { at, view: inSight, placeOf: (id) => PLACES[id], sizeOf: () => CARD });
            if ('refused' in made) throw new Error(made.refused);
            return made;
        };

        it('stay in it', () => {
            for (const at of [{ x: 1390, y: 790 }, { x: -500, y: -500 }]) {
                const { x, y } = placeOf(seen('node s audio.saw', at), 's');
                expect(x).toBeGreaterThanOrEqual(0);
                expect(y).toBeGreaterThanOrEqual(0);
                expect(x).toBeLessThan(1300);
                expect(y).toBeLessThan(760);
            }
        });

        it('stand beside each other and under each other, so that five instruments are seen from near', () => {
            const there: Record<string, { x: number; y: number; width: number; height: number }> = {
                keys: { x: 40, y: 40, width: 302, height: 209 }, synth: { x: 410, y: 40, width: 262, height: 205 }, out: { x: 746, y: 40, width: 232, height: 174 },
            };
            const lines = ['node keys keys.in', 'node synth audio.poly', 'node out audio.out', 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio'];
            // Under the top bar, over an open timeline.
            let from = 1;
            const inSight = () => ({ left: 0, top: 0, right: 1440 * from, bottom: 440 * from });
            for (const id of ['guitar', 'bass', 'trumpet', 'bells']) {
                const made = planEdit(model(lines), new Set(), `node ${id} audio.poly\nwire ${id}.audio -> out.audio`, { view: inSight(), placeOf: (id) => there[id], sizeOf: (id) => there[id] ?? { width: 262, height: 205 } });
                if ('refused' in made) throw new Error(made.refused);
                there[id] = { x: 0, y: 0, width: 262, height: 205 };
                // What it feeds may have moved on.
                for (const line of made.lines) {
                    const [, moved, x, y] = /^layout node (\w+) place x=(-?\d+) y=(-?\d+)/.exec(line) ?? [];
                    if (moved) Object.assign(there[moved]!, { x: Number(x), y: Number(y) });
                }
                lines.push(`node ${id} audio.poly`, `wire ${id}.audio -> out.audio`);
                from = Math.max(from, stepsBack({ left: 0, top: 0, right: 1440, bottom: 440 }, Object.values(there)));
            }
            expect(from).toBeLessThan(1.25);
            const cards = Object.values(there).slice(1).filter((card) => card !== there.out);
            expect(new Set(cards.map(({ y }) => y)).size, 'rows').toBe(2);
            for (const { x, width } of cards) expect(x + width).toBeLessThan(there.out!.x);
            expect(new Set(cards.map(({ x }) => x)).size, 'columns').toBe(3);
        });

        it('cover no card, at the size it is really drawn', () => {
            const { x, y } = placeOf(seen('node s audio.saw', { x: 100, y: 20 }), 's');
            expect(x >= CARD.width || y >= CARD.height).toBe(true);
        });

        it('go under everything when there is no room left in it', () => {
            const { y } = placeOf(seen('node s audio.saw', { x: 10, y: 10 }, { left: 0, top: 0, right: 330, bottom: 230 }), 's');
            expect(y).toBeGreaterThanOrEqual(CARD.height);
        });
    });
});
