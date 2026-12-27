import { generatorOf, JOB_OUTPUTS } from '../corePictures';
import { describe, expect, it } from 'vitest';
import { OLD_NODE_TYPES, type OldNodeType } from '../../engine/oldNodeTypes';
import { FACE_TABLE, OLD_TYPES_AS_LIVE_KIND, OLD_TYPES_AS_PANEL, OLD_TYPES_WITHOUT_KIND, faceForKind, facesForType } from '../faces';
import { hiddenOutputCount, isAsideOutput, outputShownAtRest } from '../shownOutputs';
import { LIVE_FACES } from '../liveFaces';
import { lastPerInput } from '../coreGraph';
import {
    CORE_DRIVEN_KEY,
    addNodeLines,
    againLines,
    connectLines,
    CORE_KIND_KEY,
    dataLines,
    deleteLines,
    emptyOverlay,
    genericDefinition,
    keepUnchanged,
    kindParams,
    paramsHeight,
    moveLines,
    projectGraph,
    triggerInputs,
    swapLines,
    takeCopy,
    typeSwapLines,
    type CoreModel,
    restingSize,
} from '../projection';
import { corePortName } from '../nodeKeys';
import { docFromLines, emptyDoc, type Kind } from '../protocol';
import shipped from './fixtures/kinds';

// What `oj kinds --json` printed for the shipped kinds, folders shortened
// (`OJ_HOME=core oj kinds --json`, `dir` made relative to the repository, two-space JSON).
const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

const WOBBLE = [
    'node lfo    ctl.lfo        rate=0.5',
    'node sweep  ctl.scale      low=200 high=2400',
    'node osc    audio.saw      freq=110 level=0.4',
    'node lp     audio.lowpass',
    'node out    audio.out',
    'wire lfo.value   -> sweep.value',
    'wire sweep.value -> lp.cutoff',
    'wire osc.audio   -> lp.audio',
    'wire lp.audio    -> out.audio',
];

function model(patch: string[], layout: string[] = []): CoreModel {
    return { kinds: KINDS, patch: docFromLines(patch), layout: docFromLines(layout) };
}

describe('the face table', () => {
    it('names only kinds the core ships, each once', () => {
        const kinds = FACE_TABLE.map((entry) => entry.kind);
        expect(new Set(kinds).size).toBe(kinds.length);
        for (const kind of kinds) expect(KINDS.has(kind), kind).toBe(true);
        for (const entry of FACE_TABLE) {
            for (const binding of entry.bind) {
                const port = KINDS.get(entry.kind)!.in.find((p) => p.name === binding.port);
                expect(port, `${entry.kind}.${binding.port}`).toMatchObject({ flow: 'value', type: 'number' });
            }
        }
    });

    it('accounts for every old node type: drawn for a kind, standing for a live kind, or listed with what is missing', () => {
        for (const type of Object.keys(OLD_NODE_TYPES) as OldNodeType[]) {
            const faced = FACE_TABLE.some((entry) => entry.type === type);
            const live = type in OLD_TYPES_AS_LIVE_KIND;
            const listed = type in OLD_TYPES_WITHOUT_KIND;
            const panel = type in OLD_TYPES_AS_PANEL;
            expect([faced, live, listed, panel].filter(Boolean), `${type}: faced=${faced} live=${live} listed=${listed} panel=${panel}`).toHaveLength(1);
        }
        for (const entry of Object.values(OLD_TYPES_AS_LIVE_KIND)) {
            for (const port of Object.keys(entry!.texts ?? {})) {
                expect(KINDS.get(entry!.kind)!.in.find((p) => p.name === port), `${entry!.kind}.${port}`).toMatchObject({ flow: 'value', type: 'text' });
            }
        }
        // A MiniLab 3 is a midi.in that hears it by its name, and the library draws it.
        expect(OLD_TYPES_AS_LIVE_KIND['minilab-3']).toMatchObject({ kind: 'midi.in', texts: { name: 'Minilab3' } });
        for (const entry of Object.values(OLD_TYPES_AS_LIVE_KIND)) {
            expect(KINDS.has(entry!.kind), entry!.kind).toBe(true);
            for (const [port, value] of Object.entries(entry!.sets ?? {})) {
                const spec = KINDS.get(entry!.kind)!.in.find((p) => p.name === port);
                expect(spec, `${entry!.kind}.${port}`).toMatchObject({ flow: 'value', type: 'number' });
                expect(value).toBeGreaterThanOrEqual(spec!.min ?? -Infinity);
                expect(value).toBeLessThanOrEqual(spec!.max ?? Infinity);
            }
        }
        const live = (type: OldNodeType) => OLD_TYPES_AS_LIVE_KIND[type];
        expect(live('keyboard')).toMatchObject({ kind: 'keys.in' });
        expect(live('sampler')).toMatchObject({ kind: 'audio.sampler' });
        expect(live('strings')).toMatchObject({ kind: 'instrument.strings', sets: { transpose: -12 } });
        expect(live('microphone')).toMatchObject({ kind: 'audio.in' });
        expect(live('recorder')).toMatchObject({ kind: 'audio.recorder' });
        expect(live('looper')).toMatchObject({ kind: 'audio.looper' });
        expect(facesForType('width')[0]).toMatchObject({ kind: 'audio.width' });
        expect(facesForType('subtract')[0]).toMatchObject({ kind: 'audio.subtract' });
        expect(facesForType('pan')[0]).toMatchObject({ kind: 'audio.pan' });
    });

    it('the notes of a plugin that is an instrument wait on its open card, those of any other are what it is for', () => {
        const gives = (instrument: boolean) => ({ id: 'clap.zed', out: [{ name: 'audio' }, { name: 'notes' }], plugin: { format: 'clap', id: 'zed', name: 'Zed', vendor: 'Acme', instrument, installed: true } });
        expect([true, false].map((is) => ['audio', 'notes'].map((name) => isAsideOutput(gives(is), name)))).toEqual([[false, true], [false, false]]);
        expect([true, false].map((is) => hiddenOutputCount(gives(is)))).toEqual([1, 0]);
    });

    it('a plugin\'s dial has the plugin\'s name for it with spaces, and none of our own words', () => {
        const dials = (plugin?: Kind['plugin']) => kindParams({ id: 'x.y', dir: null, in: ['step_length', 'w'].map((name) => ({ name, flow: 'value', type: 'number', min: 0, max: 1 })), out: [], plugin } as unknown as Kind).map((dial) => dial.shownAs);
        expect(dials({ format: 'clap', id: 'zed', name: 'Zed', vendor: 'Acme', instrument: false, installed: true })).toEqual(['Step length', 'W']);
        expect(dials()).toEqual(['Step length', 'Width']);
    });

    it('a keys.in\'s rows are on its card as sockets, Row 1 to Row 3, and its card is sized without them', () => {
        const slice = projectGraph(model(['node k keys.in', 'node v audio.voice', 'wire k.row3 -> v.notes']), emptyOverlay());
        const outputs = slice.nodes.get('k')!.ports.filter((p) => p.direction === 'output');
        expect(outputs.map((p) => p.name)).toEqual(['Notes', 'Bend', 'Wheel', 'Sustain', 'Control', 'Row 1', 'Row 2', 'Row 3']);
        // The card shows a row only once wired, or while a wire from an input is in hand (`NodeWrapper.tsx`).
        expect(['notes', 'sustain', 'row1', 'row2', 'row3'].map((name) => outputShownAtRest('keys.in', name))).toEqual([true, true, false, false, false]);
        expect(outputShownAtRest('midi.in', 'row1')).toBe(true);
        const keys = (shipped as unknown as Kind[]).find((kind) => kind.id === 'keys.in')!;
        expect(hiddenOutputCount(keys)).toBe(3);
        // A kind named like a member of every object hides nothing, and is not refused.
        for (const id of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
            expect(outputShownAtRest(id, 'out')).toBe(true);
            expect(hiddenOutputCount({ id, out: [{ name: 'out' }] })).toBe(0);
        }
    });

    it('draws every kind the engine has as a usable node: a face of its own or the generic face from its manifest', () => {
        const ids = [...KINDS.keys()];
        // The new instruments, sound in, recording and looping are among them.
        for (const id of ['audio.sampler', 'audio.soundfont', 'audio.voice', 'audio.string', 'audio.in', 'audio.out', 'audio.recorder', 'audio.looper', 'audio.convolution', 'keys.in', 'midi.in', 'ctl.transport', 'audio.click']) expect(ids).toContain(id);
        const patch = ids.map((id, n) => `node n${n} ${id}`);
        const slice = projectGraph(model(patch), emptyOverlay());
        ids.forEach((id, n) => {
            const node = slice.nodes.get(`n${n}`)!;
            const kind = KINDS.get(id)!;
            expect(node.data.pluginLoadError, id).toBeUndefined();
            // Every port, in order, under a socket id unique on the node that names its core port.
            // A Picture card's busy and progress only once wired (its wash and pill show them).
            const shown = (p: { name: string }) => !(generatorOf(kind) && JOB_OUTPUTS.has(p.name));
            expect(node.ports.map((p) => corePortName(p.id)), id).toEqual([...kind.in, ...kind.out.filter(shown)].map((p) => p.name));
            expect(new Set(node.ports.map((p) => p.id)).size, id).toBe(node.ports.length);
            if (faceForKind(id)) expect(node.pluginId, id).toBeUndefined();
            else expect(node.pluginId, id).toBe(`core:${id}`);
        });
        for (const id of Object.keys(LIVE_FACES)) expect(KINDS.has(id), id).toBe(true);
        expect(slice.nodes.get(`n${ids.indexOf('audio.in')}`)!.category).toBe('input');
        // The transport and the click that follows it are drawn by the generic
        // face: a clock among the utilities, the click an instrument that sounds.
        const transport = slice.nodes.get(`n${ids.indexOf('ctl.transport')}`)!;
        expect(transport).toMatchObject({ pluginId: 'core:ctl.transport', category: 'utility' });
        expect(transport.data).toMatchObject({ bpm: 120, per_bar: 4, unit: 4, autoplay: 1, map: '' });
        const click = slice.nodes.get(`n${ids.indexOf('audio.click')}`)!;
        expect(click).toMatchObject({ pluginId: 'core:audio.click', category: 'instruments' });
        expect(click.data).toMatchObject({ level: 0.5, pitch: 1000 });
        // Its click follows the transport without a wire, so nothing drives it on the canvas.
        expect(KINDS.get('audio.click')!.in[0]).toMatchObject({ name: 'click', flow: 'event', from: 'ctl.transport.click' });
        expect(click.data[CORE_DRIVEN_KEY]).toEqual({});
        // A sampler's zones and a SoundFont are bytes the generic face loads.
        expect(slice.nodes.get(`n${ids.indexOf('audio.soundfont')}`)!.data).toMatchObject({ font: '' });
    });

    it('marks an input that follows the transport with no wire, until a wire, a set value or a second transport says otherwise', () => {
        const follows = (lines: string[], id: string, port: string) =>
            projectGraph(model(lines), emptyOverlay()).nodes.get(id)!.ports.find((p) => p.id === port)!.follows;
        const base = ['node clock ctl.transport', 'node click audio.click', 'node loop audio.looper'];
        expect(follows(base, 'click', 'click')).toBe('clock.click');
        expect(follows(base, 'loop', 'beat')).toBe('clock.beat');
        // Only inputs whose kind says `from` follow anything.
        expect(follows(base, 'loop', 'record')).toBeUndefined();
        // No transport: as an unwired input. Two: it must be wired to one.
        expect(follows(['node click audio.click'], 'click', 'click')).toBeUndefined();
        expect(follows([...base, 'node other ctl.transport'], 'click', 'click')).toBeUndefined();
        // A wire of the player's own wins.
        expect(follows([...base, 'node p ctl.pulse', 'wire p.tick -> loop.beat'], 'loop', 'beat')).toBeUndefined();
    });

    it('calls a node what somebody named it, and by its kind, or what it plays, when the name says no more', () => {
        const nodes = ['bass audio.voice', 'bell-2 audio.voice', 'voice2 audio.voice', 'poly audio.voice', 'lp audio.lowpass', 'gen_ref picture.file', 'track-1-voice audio.voice', 'slow-wobble ctl.lfo', 'out audio.out', `player audio.player song=blob:${'a'.repeat(64)}:Long_Way_Home.wav`, 'player2 audio.player'];
        const { nodes: cards } = projectGraph(model(nodes.map((node) => `node ${node}`)), emptyOverlay());
        expect(Object.fromEntries([...cards].map(([id, card]) => [id, card.name]))).toEqual({
            bass: 'Bass', 'bell-2': 'Bell 2', voice2: 'Synth keys', poly: 'Synth keys', lp: 'Lowpass', gen_ref: 'Photo', 'track-1-voice': 'Synth keys', 'slow-wobble': 'Slow wobble', out: undefined, player: 'Long Way Home', player2: 'Player',
        });
        const zed: Kind = { id: 'clap.zed', dir: null, in: [], out: [], plugin: { format: 'clap', id: 'zed', name: 'Zed', vendor: 'Acme', instrument: true, installed: true } };
        const hosted = projectGraph({ ...model(['node bass clap.zed']), kinds: new Map([[zed.id, zed]]) }, emptyOverlay());
        expect(hosted.nodes.get('bass')!.name).toBe('Zed');
        // And one that is not installed by what is known of it.
        const missing = projectGraph(model(['node bass clap.zed']), emptyOverlay());
        expect(missing.nodes.get('bass')!.name).toBe('Zed');
    });

    it('offers a button for each trigger input that follows nothing', () => {
        // A looper's card draws its own; the same kind under an id with no panel has a button for each.
        const looper = { ...KINDS.get('audio.looper')!, id: 'test.triggers' };
        expect(triggerInputs(looper).map((p) => p.name)).toEqual(['press', 'record', 'play', 'stop', 'pause', 'clear', 'undo', 'drop', 'back']);
        expect(triggerInputs(KINDS.get('ctl.transport')!).map((p) => p.name)).toEqual(['play', 'pause', 'stop', 'seek']);
        expect(triggerInputs(KINDS.get('audio.click')!)).toEqual([]);
        // The card makes room for them.
        const without = { ...looper, in: looper.in.filter((p) => p.flow !== 'event') };
        expect(genericDefinition(looper).dimensions!.height).toBeGreaterThan(genericDefinition(without).dimensions!.height);
    });

    it('makes room for every parameter as the panel lays it out: dials, three to a row', () => {
        expect(paramsHeight(0)).toBe(0);
        expect(paramsHeight(3)).toBe(paramsHeight(1));
        expect(paramsHeight(9)).toBe(3 * paramsHeight(3));
        expect(paramsHeight(10)).toBe(4 * paramsHeight(3));
        // The card holds all of them.
        const numbers = 10;
        const steps: Kind = { id: 'made.ten', dir: null, in: [{ name: 'step', flow: 'event', type: 'trigger' }, ...Array.from({ length: numbers }, (_, i) => ({ name: `v${i}`, flow: 'value' as const, type: 'number', default: 0, min: 0, max: 1 }))], out: [] };
        expect(genericDefinition(steps).dimensions!.height).toBeGreaterThanOrEqual(40 + 32 * (steps.in.length - numbers) + paramsHeight(numbers));
    });

    it('names followed outputs and trigger inputs by the core\'s port names when an output shares an input\'s name', () => {
        // A transport hears `bpm` and says `bpm`; a looper hears `audio` and makes `audio`.
        const tempo: Kind = { id: 'ctl.tempo_follower', dir: null, in: [{ name: 'bpm', flow: 'event', type: 'trigger', from: 'ctl.transport.bpm' }], out: [] };
        const kinds = new Map([...KINDS, [tempo.id, tempo]]);
        const patch = ['node clock ctl.transport', 'node loop audio.looper', 'node t ctl.tempo_follower', 'node out audio.out', 'wire loop.audio -> out.audio'];
        const slice = projectGraph({ kinds, patch: docFromLines(patch), layout: docFromLines([]) }, emptyOverlay());
        const clock = slice.nodes.get('clock')!.ports;
        expect(clock.find((p) => p.direction === 'output' && corePortName(p.id) === 'bpm')!.id).toBe('bpm:out');
        // The input it follows is said as the engine names it, not as the canvas's socket.
        expect(slice.nodes.get('t')!.ports.find((p) => p.id === 'bpm')!.follows).toBe('clock.bpm');
        expect(slice.nodes.get('loop')!.ports.find((p) => p.id === 'beat')!.follows).toBe('clock.beat');
        // An outgoing cable from the looper's `audio` leaves its `audio` input free.
        expect(slice.connections.get('out.audio')).toMatchObject({ sourceNodeId: 'loop', sourcePortId: 'audio:out' });
        expect([...slice.connections.values()].some((c) => c.targetNodeId === 'loop')).toBe(false);
        // The trigger buttons fire the inputs, by the kind's own names, whatever the outputs are called.
        const inputs = new Set(clock.filter((p) => p.direction === 'input').map((p) => p.id));
        for (const port of triggerInputs(KINDS.get('ctl.transport')!)) expect(inputs.has(port.name), port.name).toBe(true);
    });

    it('draws a plugin kind by the plugin\'s own name, with its parameters as dials', () => {
        const verb: Kind = {
            id: 'clap.com.acme.verb', dir: null,
            in: [
                { name: 'audio', flow: 'stream', type: 'audio', formats: ['2'] },
                { name: 'state', flow: 'value', type: 'bytes', default: null },
                { name: 'ramp', flow: 'value', type: 'number', default: 0, min: 0, max: 1 },
                { name: 'mix', flow: 'value', type: 'number', default: 0.3, min: 0, max: 1 },
            ],
            out: [{ name: 'audio', flow: 'stream', type: 'audio', formats: ['2'], fail: 'bypass' }],
            plugin: { format: 'clap', id: 'com.acme.verb', name: 'Acme Verb', vendor: 'Acme', instrument: false, installed: true },
        };
        expect(genericDefinition(verb)).toMatchObject({ name: 'Acme Verb', category: 'effects' });
        expect(kindParams(verb).map((p) => p.name)).toEqual(['ramp', 'mix']);
    });
});

describe('projecting a patch onto the graph store', () => {
    it('gives each node its face, ports by kind port name, and wires keyed by their input', () => {
        const slice = projectGraph(model(WOBBLE), emptyOverlay());
        expect(slice.rootNodeIds).toEqual(['lfo', 'sweep', 'osc', 'lp', 'out']);

        const out = slice.nodes.get('out')!;
        expect(out.type).toBe('speaker');
        expect(out.pluginId).toBeUndefined();
        expect(out.ports.filter((p) => p.direction === 'input').map((p) => p.id)).toEqual(['audio', 'volume', 'mute', 'keep', 'bars']);
        expect(out.ports[0]).toEqual({ id: 'audio', name: 'Audio', type: 'audio', direction: 'input' });
        // The speaker's volume and mute are the audio.out inputs.
        expect(out.data).toMatchObject({ volume: 1, isMuted: false });

        // No face fits audio.lowpass, so the generic face draws it from the manifest.
        const lp = slice.nodes.get('lp')!;
        expect(lp.pluginId).toBe('core:audio.lowpass');
        expect(lp.data).toMatchObject({ [CORE_KIND_KEY]: 'audio.lowpass', cutoff: 1000 });
        expect(slice.nodes.get('osc')!.data).toMatchObject({ freq: 110, level: 0.4 });

        expect(slice.connections.get('lp.cutoff')).toEqual({
            // ctl.scale hears `value` and makes `value`: its output's socket says so.
            id: 'lp.cutoff', sourceNodeId: 'sweep', sourcePortId: 'value:out', targetNodeId: 'lp', targetPortId: 'cutoff', type: 'control',
        });
        expect(slice.connections.get('out.audio')!.type).toBe('audio');
        for (const node of slice.nodes.values()) expect(node.parentId).toBeNull();
    });

    it('gives an input and an output of the same name two sockets, and a wire its output socket', () => {
        // audio.lowpass hears `audio` and makes `audio`: the canvas finds a socket by id alone.
        const slice = projectGraph(model(WOBBLE), emptyOverlay());
        const lp = slice.nodes.get('lp')!;
        const ids = lp.ports.map((p) => p.id);
        expect(new Set(ids).size).toBe(ids.length);
        const input = lp.ports.find((p) => p.id === 'audio')!;
        expect(input.direction).toBe('input');
        const output = lp.ports.find((p) => p.direction === 'output')!;
        expect(output).toMatchObject({ name: 'Audio', type: 'audio' });
        expect(corePortName(output.id)).toBe('audio');

        // The wire out of the filter starts at its output socket; the one into it ends at its input.
        const out = slice.connections.get('out.audio')!;
        expect(out).toMatchObject({ sourceNodeId: 'lp', sourcePortId: output.id, targetPortId: 'audio' });
        expect(slice.connections.get('lp.audio')).toMatchObject({ sourceNodeId: 'osc', sourcePortId: 'audio', targetNodeId: 'lp', targetPortId: 'audio' });
        // An output with no input of its name keeps the core's name.
        expect(slice.nodes.get('osc')!.ports.find((p) => p.direction === 'output')!.id).toBe('audio');

        // A kind the engine does not know gets the same treatment from its wires.
        const unknown = projectGraph(model(['node a audio.saw', 'node fx my.fx', 'node out audio.out', 'wire a.audio -> fx.audio', 'wire fx.audio -> out.audio']), emptyOverlay());
        const fxIds = unknown.nodes.get('fx')!.ports.map((p) => p.id);
        expect(new Set(fxIds).size).toBe(2);
        expect(corePortName(unknown.connections.get('out.audio')!.sourcePortId)).toBe('audio');
        expect(unknown.connections.get('out.audio')!.sourcePortId).not.toBe('audio');
    });

    it('binds an existing face to the kind: the multiplier reads its number', () => {
        const slice = projectGraph(model(['node g ctl.multiply b=0.8']), emptyOverlay());
        const g = slice.nodes.get('g')!;
        expect(g.type).toBe('multiplier');
        expect(g.data).toMatchObject({ factor: 0.8 });
    });

    it('marks a node whose kind the engine does not know, with the ports its wires name', () => {
        const slice = projectGraph(model(['node a ctl.lfo', 'node r my.reverb', 'wire a.value -> r.depth']), emptyOverlay());
        const r = slice.nodes.get('r')!;
        expect(r.data.pluginLoadError).toBe(true);
        expect(r.ports).toEqual([{ id: 'depth', name: 'Depth', type: 'universal', direction: 'input' }]);
    });

    it('lays out nodes with no place in columns along the wires, and keeps those places', () => {
        const overlay = emptyOverlay();
        const m = model(WOBBLE, ['node osc place x=900 y=500']);
        const slice = projectGraph(m, overlay);
        expect(slice.nodes.get('osc')!.position).toEqual({ x: 900, y: 500 });
        // With one node placed, the rest go under it, one after another.
        const lfo = slice.nodes.get('lfo')!.position;
        expect(lfo.x).toBe(900);
        expect(lfo.y).toBeGreaterThan(500);

        const fresh = emptyOverlay();
        const columns = projectGraph(model(WOBBLE), fresh);
        const x = (id: string) => columns.nodes.get(id)!.position.x;
        expect(x('lfo')).toBe(40);
        expect(x('osc')).toBe(40);
        expect(x('sweep')).toBeGreaterThan(x('lfo'));
        expect(x('lp')).toBeGreaterThan(x('sweep'));
        expect(x('out')).toBeGreaterThan(x('lp'));
        // The same places next time: nothing moves by itself.
        expect(projectGraph(model(WOBBLE), fresh).nodes.get('out')!.position).toEqual(columns.nodes.get('out')!.position);
    });

    it('lays a new song out as it was once it has its track: what a track adds is not shown and takes no column', () => {
        const cards = ['node keys keys.in', 'node synth instrument.synth', 'node out audio.out'];
        const places = (patch: string[]) => {
            const { nodes } = projectGraph(model(patch), emptyOverlay());
            return ['keys', 'synth', 'out'].map((id) => nodes.get(id)!.position);
        };
        const untouched = places([...cards, 'wire keys.notes -> synth.notes', 'wire synth.audio -> out.audio']);
        expect(new Set(untouched.map(({ y }) => y)).size).toBe(1);
        expect(places([
            ...cards,
            'node transport ctl.transport autoplay=0 bpm=120',
            'node track-1 timeline.track',
            'node track-1-pan audio.pan',
            'node track-1-gain audio.gain glide=0.01',
            'wire transport.beat -> track-1.clock',
            'wire keys.notes -> track-1.input',
            'wire track-1.notes -> synth.notes',
            'wire synth.audio -> track-1-pan.audio',
            'wire track-1-pan.audio -> track-1-gain.audio',
            'wire track-1.pan -> track-1-pan.pan',
            'wire track-1.level -> track-1-gain.gain',
            'wire track-1-gain.audio -> out.audio',
        ])).toEqual(untouched);
    });

    it('shows what is under the hand before the engine echoes it', () => {
        const overlay = emptyOverlay();
        overlay.positions.set('lp', { x: 7, y: 8 });
        overlay.sets.set('lp.cutoff', '440');
        overlay.ui.set('out', { volume: 0.5 });
        const slice = projectGraph(model(WOBBLE, ['node lp place x=1 y=2']), overlay);
        expect(slice.nodes.get('lp')!.position).toEqual({ x: 7, y: 8 });
        expect(slice.nodes.get('lp')!.data.cutoff).toBe(440);
        expect(slice.nodes.get('out')!.data.volume).toBe(0.5);
    });

    it('builds the generic face from the manifest: number inputs only, a range for each', () => {
        const scale = kindParams(KINDS.get('ctl.scale')!);
        expect(scale.map((p) => p.name)).toEqual(['value', 'low', 'high']);
        expect(scale[0]).toMatchObject({ min: 0, max: 1, default: 0 });
        // `low` has no range in its manifest: it still gets one a knob can turn.
        expect(scale[1]!.min).toBeLessThan(0);
        expect(scale[1]!.max).toBeGreaterThan(2400);
        expect(kindParams(KINDS.get('text.join')!)).toEqual([]);
        expect(genericDefinition(KINDS.get('audio.saw')!)).toMatchObject({ ui: 'auto', category: 'instruments', name: 'Saw' });
    });
});

describe('intents become ops', () => {
    it('adds a node with a free id and a place', () => {
        const m = model(WOBBLE, ['node filter draw.text x=0 y=0']);
        expect(addNodeLines(m, 'audio.filter', { x: 10.4, y: 20.6 }, new Map([['cutoff', 99999]]))).toEqual({
            id: 'filter2',
            lines: ['node filter2 audio.filter cutoff=20000', 'layout node filter2 place x=10 y=21'],
        });
        expect(addNodeLines(m, 'audio.filter', { x: 0, y: 0 }, new Map(), new Set(['filter2'])).id).toBe('filter3');
        // A distortion is no shock in the middle of a song, unless a level is asked for.
        expect(addNodeLines(m, 'audio.distortion', undefined).lines).toEqual(['node distortion audio.distortion level=0.3']);
        expect(addNodeLines(m, 'audio.distortion', undefined, new Map([['level', 1]])).lines).toEqual(['node distortion audio.distortion level=1']);
    });

    it('connects into an input, replacing its wire', () => {
        const m = model(WOBBLE);
        expect(connectLines(m, 'lfo.value', 'lp.cutoff')).toEqual(['node lfo-sway ctl.sway rest=0.5 depth=0.3', 'wire lfo.value -> lfo-sway.by', 'unwire lp.cutoff', 'wire lfo-sway.move -> lp.cutoff']);
        expect(connectLines(m, 'sweep.value', 'osc.freq')).toEqual(['wire sweep.value -> osc.freq']);
    });

    it('deletes nodes with their places, and only the wires that are not going anyway', () => {
        const m = model(WOBBLE, ['node lp place x=0 y=0']);
        expect(deleteLines(m, ['lp', 'nope'], ['lp.cutoff', 'out.audio', 'osc.freq'])).toEqual(['del lp', 'layout del lp']);
        expect(deleteLines(m, [], ['lp.cutoff'])).toEqual(['unwire lp.cutoff']);
    });

    it('writes every place the page chose the first time a node moves', () => {
        const m = model(['node a ctl.lfo', 'node b ctl.lfo'], ['node b place x=5 y=5']);
        const overlay = emptyOverlay();
        projectGraph(m, overlay);
        const auto = overlay.auto.get('a')!;
        expect(moveLines(m, overlay, new Map([['b', { x: 50.2, y: 60 }]]))).toEqual([
            `layout node a place x=${auto.x} y=${auto.y}`,
            'layout set b.x 50',
            'layout set b.y 60',
        ]);
    });

    it('gives a transport that is not shown no place when another card moves: it stays out of sight', () => {
        const patch = ['node a ctl.lfo', 'node b ctl.lfo', 'node transport ctl.transport autoplay=0'];
        const lines = moveLines(model(patch), emptyOverlay(), new Map([['b', { x: 50, y: 60 }]]));
        expect(lines.map((line) => line.split(' ')[2])).toEqual(['a', 'b']);
    });

    it('puts every node back where it was when its first move is undone, whatever has been unwired since', () => {
        const nodes = ['node a audio.sine', 'node b audio.out'];
        const overlay = emptyOverlay();
        const first = projectGraph(model([...nodes, 'wire a.audio -> b.audio']), overlay).nodes;
        projectGraph(model(nodes, ['node a place x=0 y=300', 'node b place x=500 y=0']), overlay);
        const undone = projectGraph(model(nodes), overlay).nodes;
        for (const id of ['a', 'b']) expect(undone.get(id)!.position).toEqual(first.get(id)!.position);
    });

    it('gives a keys.in added or pasted the next free number key, and writes a number shown but not kept when its place is', () => {
        const m = model(['node keys keys.in', 'node lead keys.in', 'node o audio.out'], ['node keys place x=0 y=0 key=2']);
        // `lead` has no number kept: it is shown under 3, so a new one takes 4.
        expect(addNodeLines(m, 'keys.in', { x: 1, y: 2 }).lines).toEqual(['node in keys.in', 'layout node in place x=1 y=2 key=4']);
        expect(addNodeLines(m, 'audio.out', { x: 1, y: 2 }).lines[1]).toBe('layout node out place x=1 y=2');
        const clip = takeCopy(m, emptyOverlay(), ['keys', 'lead'])!;
        const pasted = againLines(m, clip, 10, 10).lines.filter((line) => line.startsWith('layout'));
        expect(pasted).toEqual(['layout node keys2 place x=10 y=10 key=4', expect.stringMatching(/^layout node lead2 place .* key=5$/)]);
        const overlay = emptyOverlay();
        projectGraph(m, overlay);
        const lines = moveLines(m, overlay, new Map([['keys', { x: 5, y: 5 }]]));
        expect(lines).toContain('layout set keys.x 5');
        expect(lines.find((line) => line.startsWith('layout node lead place'))).toMatch(/ key=3$/);
        expect(lines.find((line) => line.startsWith('layout node o place'))).not.toMatch(/key=/);
    });

    it('sets what a face turns, clamped to the input, and keeps the face fields with no input on screen', () => {
        const m = model(['node f ctl.multiply', 'node o audio.out', 'node g audio.saw']);
        const overlay = emptyOverlay();
        expect(dataLines(m, overlay, 'f', { factor: 0.5 })).toEqual({ lines: ['set f.b 0.5'], ui: {} });
        expect(dataLines(m, overlay, 'o', { volume: 0.4 })).toEqual({ lines: ['set o.volume 0.4'], ui: {} });
        expect(dataLines(m, overlay, 'o', { isMuted: true, deviceId: 'usb' })).toEqual({ lines: ['set o.mute 1'], ui: { deviceId: 'usb' } });
        expect(dataLines(m, overlay, 'g', { freq: 50000, touchedParams: [0] })).toEqual({ lines: ['set g.freq 20000'], ui: { touchedParams: [0] } });
        expect(dataLines(m, overlay, 'nope', {})).toMatchObject({ refused: expect.any(String) });
    });

    it('swaps a kind only where the ports carry the same thing', () => {
        const m = model(['node a ctl.add b=2', 'node m audio.mix', 'node l ctl.lfo', 'wire l.value -> a.a']);
        expect(typeSwapLines(m, 'a', 'subtract')).toEqual(['kind a ctl.subtract']);
        // A sound mix flips to a sound subtraction; an LFO has no Subtract.
        expect(typeSwapLines(m, 'm', 'subtract')).toEqual(['kind m audio.subtract']);
        expect(typeSwapLines(m, 'l', 'subtract')).toMatchObject({ refused: expect.stringContaining('ctl.lfo') });
        expect(swapLines(m, 'a', 'no.such')).toMatchObject({ refused: expect.any(String) });
        expect(swapLines(m, 'a', 'ctl.add')).toEqual([]);
    });

    it('folds a gesture to one line per input', () => {
        expect(lastPerInput(['set a.x 1', 'set a.x 2', 'layout set a.x 3', 'set a.x 4'])).toEqual(['layout set a.x 3', 'set a.x 4']);
        expect(lastPerInput(['node a ctl.lfo', 'set a.rate 2', 'set a.rate 3'])).toEqual(['node a ctl.lfo', 'set a.rate 2', 'set a.rate 3']);
    });

    it('gives the generic face to kinds with no face of their own', () => {
        expect(faceForKind('audio.lowpass')).toBeUndefined();
        expect(faceForKind('audio.filter')).toBeUndefined();
        expect(faceForKind('audio.pan')?.type).toBe('pan');
        expect(projectGraph({ kinds: KINDS, patch: emptyDoc(), layout: emptyDoc() }, emptyOverlay()).nodes.size).toBe(0);
    });

    it('keeps every node and wire that did not change, so only the changed card renders again', () => {
        const before = projectGraph(model(WOBBLE), emptyOverlay());
        const same = keepUnchanged(before, projectGraph(model(WOBBLE), emptyOverlay()));
        expect(same.nodes).toBe(before.nodes);
        expect(same.connections).toBe(before.connections);
        expect(same.rootNodeIds).toBe(before.rootNodeIds);
        const turned = keepUnchanged(before, projectGraph(model([...WOBBLE, 'set osc.level 0.9']), emptyOverlay()));
        expect(turned.nodes).not.toBe(before.nodes);
        expect(turned.nodes.get('osc')).not.toBe(before.nodes.get('osc'));
        expect(turned.nodes.get('lp')).toBe(before.nodes.get('lp'));
        expect(turned.connections).toBe(before.connections);
    });

    it('copies nodes with their constants, places and the wires into them, and makes them again under fresh names', () => {
        const m = model([...WOBBLE, 'node osc2 audio.saw'], ['node osc place x=10 y=20', 'node lp place x=300 y=40']);
        const clip = takeCopy(m, emptyOverlay(), ['osc', 'lp', 'nobody'])!;
        expect(clip.nodes.map((n) => n.id)).toEqual(['osc', 'lp']);
        expect(clip.corner).toEqual({ x: 10, y: 20 });
        expect(clip.wires).toEqual([{ from: 'sweep.value', to: 'lp.cutoff' }, { from: 'osc.audio', to: 'lp.audio' }]);
        const { lines, names } = againLines(m, clip, 24, 24, new Set(['lp2']));
        expect(Object.fromEntries(names)).toEqual({ osc: 'osc3', lp: 'lp3' });
        expect(lines).toEqual([
            'node osc3 audio.saw freq=110 level=0.4',
            'layout node osc3 place x=34 y=44',
            'node lp3 audio.lowpass',
            'layout node lp3 place x=324 y=64',
            // From outside: the same source. Between copies: the copies.
            'wire sweep.value -> lp3.cutoff',
            'wire osc3.audio -> lp3.audio',
        ]);
        expect(takeCopy(m, emptyOverlay(), ['nobody'])).toBeNull();
    });

    it('pastes into another level without wires from nodes left behind, which are not there', () => {
        const m = model([...WOBBLE], ['node osc place x=10 y=20', 'node lp place x=300 y=40']);
        const clip = takeCopy(m, emptyOverlay(), ['lp'])!;
        // Another level that has a node named like the one that drove the copy: not that node.
        const inside = model(['node sweep ctl.lfo']);
        const { lines } = againLines(inside, clip, 0, 0, new Set(), false);
        expect(lines.filter((line) => line.startsWith('wire '))).toEqual([]);
        expect(againLines(m, clip, 0, 0).lines).toContain('wire sweep.value -> lp2.cutoff');
    });

    it('a recorded instrument is as big at rest as the other instruments, though it is made of a patch', () => {
        const m = model([]);
        expect(restingSize(m, 'instrument.piano')).toEqual(restingSize(m, 'audio.voice'));
        expect(restingSize(m, 'instrument.drums')).toEqual({ width: 298, height: restingSize(m, 'audio.drums').height });
    });

    it('keeps room for every dial a card shows, and none for those it folds', () => {
        const wide = (kind: string) => restingSize(model([]), kind).width;
        expect(wide('colour.mix')).toBeLessThan(300);
        expect(wide('picture.plasma')).toBeGreaterThanOrEqual(340);
        expect(wide('note.arp')).toBeLessThan(300);
        // A plugin shows its first six, however many it has.
        const m = model([]);
        const cut = m.kinds.get('audio.lowpass')!.in.find((port) => port.name === 'cutoff')!;
        const kinds = new Map(m.kinds).set('clap.hall', { id: 'clap.hall', in: Array.from({ length: 40 }, (_, n) => ({ ...cut, name: `p${n}` })), out: [], plugin: { format: 'clap' } } as unknown as Kind);
        expect(restingSize({ ...m, kinds }, 'clap.hall').width).toBe(500);
    });

    it('keeps the room a card with more numbers than fit one row really takes', () => {
        const names = Array.from({ length: 20 }, (_, i) => `n${i}`);
        const kinds = new Map(KINDS).set('audio.many', { ...KINDS.get('audio.gain')!, id: 'audio.many', in: names.map((name) => ({ name, flow: 'value' as const, type: 'number', range: [0, 1] as [number, number] })) } as Kind);
        expect(restingSize({ ...model([]), kinds }, 'audio.many').height).toBeGreaterThan(700);
    });

    it('keeps room for the dials under a picture, in height and not in width', () => {
        const size = (kind: string) => restingSize(model([]), kind);
        // As drawn: 262 by 288 with dials under the picture, 262 by 205 without.
        for (const kind of ['audio.chorus', 'audio.flanger', 'audio.phaser', 'audio.tremolo']) expect(size(kind), kind).toEqual({ width: 258, height: 288 });
        for (const kind of ['audio.compressor', 'audio.duck', 'audio.reverb']) expect(size(kind), kind).toEqual({ width: 258, height: 205 });
    });

    it('says which inputs a wire drives, and gives text and colour inputs to the generic face', () => {
        const m = model([...WOBBLE, 'node join text.join a="hi there"', 'node plasma picture.plasma low=1,0,0']);
        const slice = projectGraph(m, emptyOverlay());
        expect(slice.nodes.get('lp')!.data[CORE_DRIVEN_KEY]).toEqual({ audio: 'osc.audio', cutoff: 'sweep.value' });
        expect(slice.nodes.get('osc')!.data[CORE_DRIVEN_KEY]).toEqual({});
        expect(slice.nodes.get('join')!.data).toMatchObject({ a: 'hi there', b: '', between: ' ' });
        expect(slice.nodes.get('plasma')!.data).toMatchObject({ low: [1, 0, 0, 1], high: [1, 0.6, 0.1, 1] });
        expect(dataLines(m, emptyOverlay(), 'join', { b: 'you "two"' })).toEqual({ lines: ['set join.b "you \\"two\\""'], ui: {} });
        expect(dataLines(m, emptyOverlay(), 'plasma', { high: [0, 0.5, 2, 1] })).toEqual({ lines: ['set plasma.high 0,0.5,1'], ui: {} });
        expect(dataLines(m, emptyOverlay(), 'plasma', { high: [0, 0.5, 1, 0.5] })).toEqual({ lines: ['set plasma.high 0,0.5,1,0.5'], ui: {} });
        expect(dataLines(m, emptyOverlay(), 'plasma', { low: [1, 0, 0, 1] })).toEqual({ lines: [], ui: {} });
    });
});

it('goes inside a kind made of a patch, but not inside a shipped one', () => {
    const piano = KINDS.get('instrument.piano')!;
    expect(piano.patch && piano.shipped).toBeTruthy();
    expect(genericDefinition(piano).canEnter).toBe(false);
    expect(genericDefinition({ ...piano, shipped: undefined }).canEnter).toBe(true);
});

describe('indexed projection equivalence', () => {
    it('follows a unique node of a kind, and stops following when two exist', () => {
        const one = projectGraph(model([
            'node clock ctl.transport',
            'node click audio.click',
        ]), emptyOverlay());
        expect(one.nodes.get('click')?.ports.find((p) => p.id === 'click')?.follows).toBe('clock.click');

        const two = projectGraph(model([
            'node clock ctl.transport',
            'node clock2 ctl.transport',
            'node click audio.click',
        ]), emptyOverlay());
        expect(two.nodes.get('click')?.ports.find((p) => p.id === 'click')?.follows).toBeUndefined();

        const none = projectGraph(model(['node click audio.click']), emptyOverlay());
        expect(none.nodes.get('click')?.ports.find((p) => p.id === 'click')?.follows).toBeUndefined();
    });

    it('projects sound tracks and unknown kinds with indexed wire lookups', () => {
        const m = model([
            'node t1 timeline.track',
            'node out audio.out',
            'node mystery unknown.kind',
            'wire t1.audio -> out.audio',
            'wire t1.start -> mystery.go',
            'wire mystery.out -> out.mute',
        ]);
        const slice = projectGraph(m, emptyOverlay());
        expect(slice.nodes.get('t1')?.ports.map((p) => p.id)).toEqual(['start', 'audio']);
        expect(slice.nodes.get('mystery')?.ports).toEqual([
            { id: 'go', name: 'Go', type: 'universal', direction: 'input' },
            { id: 'out', name: 'Out', type: 'universal', direction: 'output' },
        ]);
        expect(slice.nodes.get('mystery')?.data.pluginLoadError).toBe(true);
    });

    it('preserves object identity for unchanged nodes and wires while updating changed ones', () => {
        const lines: string[] = ['node out audio.out'];
        const layoutLines: string[] = ['node out place x=1000 y=0'];
        for (let i = 0; i < 40; i++) {
            lines.push(`node s${i} audio.sine freq=${220 + i}`);
            layoutLines.push(`node s${i} place x=${i * 100} y=0`);
        }
        lines.push('wire s0.audio -> out.audio');
        const m = model(lines, layoutLines);
        const overlay = emptyOverlay();
        const first = projectGraph(m, overlay);
        overlay.sets.set('s5.freq', '880');
        const second = keepUnchanged(first, projectGraph(m, overlay));

        expect(second.nodes).not.toBe(first.nodes);
        expect(second.connections).toBe(first.connections);
        expect(second.rootNodeIds).toBe(first.rootNodeIds);
        expect(second.nodes.get('s5')).not.toBe(first.nodes.get('s5'));
        expect(second.nodes.get('s5')?.data.frequency ?? second.nodes.get('s5')?.data.freq).toBe(880);
        for (let i = 0; i < 40; i++) {
            if (i === 5) continue;
            expect(second.nodes.get(`s${i}`)).toBe(first.nodes.get(`s${i}`));
        }
    });
});

