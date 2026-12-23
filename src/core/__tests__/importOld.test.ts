/**
 * Old projects onto the core: the workflow files and `project.openjammer`
 * folders the old app wrote, read into the ops of a patch and its layout.
 *
 * The fixtures in `fixtures/old/` were written by the old app's own code (its
 * graph store, `installRig`, `exportWorkflow` and `collectSaveData`), not by
 * hand: the three starter rigs, and one patch with every kind of node the old
 * app had, wired as its store allowed.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import kindsJson from './fixtures/kinds.json';
import { importOldProject, readOldProject } from '../importOld';
import { docFromLines, type Kind } from '../protocol';

const KINDS = new Map((kindsJson as unknown as Kind[]).map((kind) => [kind.id, kind]));
const fixture = (name: string) => readFileSync(join(__dirname, 'fixtures/old', name), 'utf8');

describe('reading an old project', () => {
    it('reads both formats and refuses what is neither', () => {
        expect(readOldProject(fixture('jam-pro.workflow.json')).format).toBe('workflow');
        expect(readOldProject(fixture('sound-some.project.openjammer')).format).toBe('project');
        expect(() => readOldProject('{')).toThrow(/not JSON/);
        expect(() => readOldProject({ version: '2.0.0', nodes: [], connections: [] })).toThrow(/version 2\.0\.0/);
        expect(() => readOldProject({ hello: 1 })).toThrow(/no nodes and connections/);
    });

    it('a node of a type nobody knows is said, and the rest comes', async () => {
        const made = await importOldProject({
            version: '1.0.0', name: 'Newer', connections: [],
            nodes: [
                { id: 'x', type: 'future-node', position: { x: 0, y: 0 }, data: { keep: 'this' } },
                { id: 's', type: 'speaker', position: { x: 300, y: 0 }, data: {} },
            ],
        }, KINDS);
        expect(made.report.carried.map((c) => c.kind)).toEqual(['audio.out']);
        expect(made.report.dropped).toEqual([expect.objectContaining({ type: 'future-node', why: expect.stringMatching(/future-node/) })]);
    });
});

describe('the starter rigs', () => {
    it('the jam rig the old app wrote is a playable patch', async () => {
        const made = await importOldProject(fixture('jam-pro.workflow.json'), KINDS);
        const patch = docFromLines(made.patch);
        expect([...patch.nodes.values()].map((n) => n.kind).sort()).toEqual(['audio.delay', 'audio.out', 'audio.voice', 'audio.width', 'keys.in']);
        expect(patch.nodes.get('epiano')?.sets.get('family')).toBe('2');
        expect(patch.nodes.get('delay')?.sets.get('feedback')).toBe('0.34');
        expect(patch.nodes.get('width')?.sets.get('width')).toBe('1.4');
        expect(patch.wires.get('epiano.notes')).toBe('keys.notes');
        expect(patch.wires.get('delay.audio')).toBe('epiano.audio');
        expect(patch.wires.get('width.audio')).toBe('delay.audio');
        expect(patch.wires.get('out.audio')).toBe('width.audio');
        // The three rows of the keyboard are one wire of notes.
        expect(made.report.merged).toBe(2);
        expect(made.report.dropped).toEqual([]);
        expect(made.report.folded).toBeGreaterThan(0);
        expect(docFromLines(made.layout).nodes.get('keys')?.kind).toBe('place');
    });

    it('the beat rig\'s song comes into the song beside the patch, and its Song node is that song', async () => {
        const made = await importOldProject(fixture('beat-some.workflow.json'), KINDS);
        // The Song node is not dropped: on the core it is the song beside the patch.
        expect(made.report.dropped).toEqual([]);
        expect(made.report.lost.some((l) => l.where === 'the song')).toBe(false);
        const patch = docFromLines(made.patch);
        expect(patch.nodes.get('percussion')?.sets.get('family')).toBe('14');
        // Its track plays the song's own kit, on a transport at the song's tempo, through its strip.
        expect(made.report.song).toMatchObject({ name: 'Beat rig', tracks: [{ id: 'kit', name: 'Kit', plays: 'percussion2' }], clips: 1, notes: 12, locations: 1, tempo: '96 BPM in 4/4', transportMade: true });
        expect(patch.nodes.get('kit')?.kind).toBe('timeline.track');
        expect(patch.nodes.get('transport')?.sets.get('bpm')).toBe('96');
        expect(patch.wires.get('percussion2.notes')).toBe('kit.notes');
        expect(patch.wires.get('kit-out.volume')).toBe('kit.gain');
        const song = docFromLines(made.song);
        expect([...song.nodes.values()].filter((n) => n.kind === 'note')).toHaveLength(12);
        expect(song.nodes.get('beat-rig-loop')?.sets.get('type')).toBe('"loop"');
    });

    it('a project folder of the sound rig carries its filter settings', async () => {
        const made = await importOldProject(fixture('sound-some.project.openjammer'), KINDS);
        const patch = docFromLines(made.patch);
        expect(patch.nodes.get('filter')?.kind).toBe('audio.filter');
        expect(patch.nodes.get('filter')?.sets.get('cutoff')).toBe('900');
        expect(patch.nodes.get('filter')?.sets.get('resonance')).toBe('2.4');
        expect(patch.nodes.get('pan')?.sets.get('pan')).toBe('-0.25');
        expect(made.report.dropped).toEqual([]);
    });
});

describe('everything the old app had', () => {
    it.each(['everything.workflow.json', 'everything.project.openjammer'])('%s: every node is a kind or is said', async (name) => {
        const made = await importOldProject(fixture(name), KINDS);
        const types = made.report.carried.map((c) => `${c.type} ${c.kind}`);
        expect(types).toEqual(expect.arrayContaining([
            'keyboard keys.in', 'midi midi.in', 'keys audio.voice', 'strings audio.voice', 'instrument audio.string', 'sampler audio.sampler',
            'effect audio.filter', 'effect audio.distortion', 'multiplier audio.gain', 'multiplier audio.multiply', 'add audio.mix',
            'looper audio.looper', 'microphone audio.in', 'recorder audio.recorder', 'speaker audio.out',
        ]));
        expect(made.report.dropped.map((d) => d.type)).toEqual(['library', 'song']);
        // The container is a group: a kind made of a patch, made by a request after the ops.
        expect(made.report.groups).toEqual([expect.objectContaining({ kind: 'group.1', name: 'Untitled' })]);
        expect(made.groups[0]).toMatch(/^group group\.1 group\b/);
        for (const dropped of made.report.dropped) expect(dropped.why.length).toBeGreaterThan(10);
        // The old app's own panels and drawn keys go with their parents, said as a count.
        expect(made.report.folded).toBeGreaterThan(30);
        const patch = docFromLines(made.patch);
        // Settings that have an input come along; what has none is said.
        expect(patch.nodes.get('midi')?.sets.get('channel')).toBe('2');
        expect(patch.nodes.get('strings')?.sets.get('family')).toBe('8');
        expect(patch.nodes.get('filter')?.sets.get('mode')).toBe('1');
        expect(patch.nodes.get('distortion')?.sets.get('drive')).toBe('0.8');
        expect(patch.nodes.get('out')?.sets.get('volume')).toBe('0.7');
        expect(patch.nodes.get('sampler')?.sets.get('root1')).toBe('48');
        expect(patch.wires.get('multiply.b')).toBe('mic.audio');
        expect(patch.wires.get('voice.pedal')).toBe('keys.sustain');
        const lost = made.report.lost.map((l) => `${l.where}: ${l.what}`);
        expect(lost).toEqual(expect.arrayContaining([
            expect.stringMatching(/^gain: the factor was 9; audio.gain takes 0 to 4/),
            expect.stringMatching(/^sampler: the sample kick\.wav: the file holds its name, not its sound/),
            expect.stringMatching(/^Library → recorder: the wire from Library/),
        ]));
        // A Speaker's own output device that this computer's engine does not list is left out, and not said.
        expect(lost.filter((l) => /output device/.test(l))).toEqual([]);
    });

    it('a container in a project folder is a group with what was inside it', async () => {
        const made = await importOldProject(fixture('everything.project.openjammer'), KINDS);
        const pan = made.report.carried.find((c) => c.type === 'pan')!;
        expect(pan).toMatchObject({ kind: 'audio.pan', group: 'group' });
        expect(made.report.groups).toEqual([{ old: '1796584134065-71k7qqo5y', id: 'group', kind: 'group.1', name: 'Untitled', members: 1 }]);
        // The pan comes into the patch, then goes inside the group, which goes where the container stood.
        expect(docFromLines(made.patch).nodes.get(pan.id)?.kind).toBe('audio.pan');
        expect(made.groups).toEqual([`group group.1 group ${pan.id}`, expect.stringMatching(/^layout set group\.x \d+$/), expect.stringMatching(/^layout set group\.y \d+$/)]);
        expect(made.report.dropped.some((d) => d.type === 'container')).toBe(false);
    });

    it('a workflow file\'s container is an empty group, and says why', async () => {
        const made = await importOldProject(fixture('everything.workflow.json'), KINDS);
        expect(made.report.groups).toEqual([expect.objectContaining({ members: 0 })]);
        expect(made.groups[0]).toBe('group group.1 group');
        expect(made.report.lost.some((l) => l.where === 'group' && /keeps no record of what was inside/.test(l.what))).toBe(true);
    });

    it('wires through a container\'s panels, and containers in containers, become groups with ports', async () => {
        const node = (id: string, type: string, x: number, parentId?: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x, y: 0 }, data: {}, ports: [], ...(parentId ? { parentId } : {}), ...extra });
        const box = (id: string, name: string, x: number, parentId?: string) => node(id, 'container', x, parentId, {
            data: { displayName: name },
            ports: [
                { id: `${id}-in:port-1`, name: 'Sound in', type: 'universal', direction: 'input' },
                { id: `${id}-in:port-2`, name: 'Spare', type: 'universal', direction: 'input' },
                { id: `${id}-in:empty-1`, name: '', type: 'control', direction: 'input' },
                { id: `${id}-out:port-1`, name: 'Out', type: 'universal', direction: 'output' },
            ],
        });
        const wire = (sourceNodeId: string, sourcePortId: string, targetNodeId: string, targetPortId: string) => ({ sourceNodeId, sourcePortId, targetNodeId, targetPortId, type: 'audio' });
        const made = await importOldProject({
            name: 'Boxes', graph: {
                nodes: [
                    node('mic', 'microphone', 0),
                    box('outer', 'Effects', 300),
                    node('outer-in', 'input-panel', 0, 'outer'), node('outer-out', 'output-panel', 900, 'outer'),
                    box('inner', 'Tone', 300, 'outer'),
                    node('inner-in', 'input-panel', 0, 'inner'), node('inner-out', 'output-panel', 900, 'inner'),
                    node('fx', 'effect', 300, 'inner', { data: { effectType: 'distortion', params: { amount: 0.8 } } }),
                    node('gain', 'effect', 600, 'inner', { data: { effectType: 'filter' } }),
                    node('speaker', 'speaker', 1200),
                ],
                edges: [
                    wire('mic', 'audio-out', 'outer', 'outer-in:port-1'),
                    wire('outer-in', 'port-1', 'inner', 'inner-in:port-1'),
                    wire('inner-in', 'port-1', 'fx', 'audio-in'),
                    wire('inner-in', 'port-2', 'gain', 'audio-in'),
                    wire('fx', 'audio-out', 'inner-out', 'port-1'),
                    wire('inner', 'inner-out:port-1', 'outer-out', 'port-1'),
                    wire('outer', 'outer-out:port-1', 'speaker', 'audio-in'),
                ],
            },
        }, KINDS);
        const patch = docFromLines(made.patch);
        // Flat, the wires go straight through: the same sound with nothing grouped.
        expect(patch.wires.get('distortion.audio')).toBe('mic.audio');
        expect(patch.wires.get('out.audio')).toBe('distortion.audio');
        expect(made.report.groups.map((g) => [g.id, g.kind, g.name, g.members])).toEqual([['group2', 'group.2', 'Tone', 2], ['group', 'group.1', 'Effects', 1]]);
        // The inner one first, then the outer one holding it; a port nothing outside used is made by its label.
        expect(made.groups).toEqual([
            'group group.2 group2 distortion filter',
            expect.stringMatching(/^layout set group2\.x /), expect.stringMatching(/^layout set group2\.y /), 'layout set group2.text "Tone"',
            'inside group.2 in Spare stream audio -> filter.audio',
            'group group.1 group group2',
            expect.stringMatching(/^layout set group\.x /), expect.stringMatching(/^layout set group\.y /), 'layout set group.text "Effects"',
        ]);
    });

    it('ports nothing outside used are made through containers in containers too', async () => {
        const node = (id: string, type: string, x: number, parentId?: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x, y: 0 }, data: {}, ports: [], ...(parentId ? { parentId } : {}), ...extra });
        const box = (id: string, name: string, x: number, parentId?: string) => node(id, 'container', x, parentId, {
            data: { displayName: name },
            ports: [
                { id: `${id}-in:port-1`, name: 'Sound in', type: 'universal', direction: 'input' },
                { id: `${id}-in:port-2`, name: 'Spare', type: 'universal', direction: 'input' },
                { id: `${id}-out:port-1`, name: 'Out', type: 'universal', direction: 'output' },
            ],
        });
        const wire = (sourceNodeId: string, sourcePortId: string, targetNodeId: string, targetPortId: string) => ({ sourceNodeId, sourcePortId, targetNodeId, targetPortId, type: 'audio' });
        // The nested boxes, with nothing plugged in outside: no microphone, no speaker.
        const made = await importOldProject({
            name: 'Boxes', graph: {
                nodes: [
                    box('outer', 'Effects', 300),
                    node('outer-in', 'input-panel', 0, 'outer'), node('outer-out', 'output-panel', 900, 'outer'),
                    box('inner', 'Tone', 300, 'outer'),
                    node('inner-in', 'input-panel', 0, 'inner'), node('inner-out', 'output-panel', 900, 'inner'),
                    node('fx', 'effect', 300, 'inner', { data: { effectType: 'distortion', params: { amount: 0.8 } } }),
                    node('gain', 'effect', 600, 'inner', { data: { effectType: 'filter' } }),
                ],
                edges: [
                    wire('outer-in', 'port-1', 'inner', 'inner-in:port-1'),
                    wire('inner-in', 'port-1', 'fx', 'audio-in'),
                    wire('inner-in', 'port-2', 'gain', 'audio-in'),
                    wire('fx', 'audio-out', 'inner-out', 'port-1'),
                    wire('inner', 'inner-out:port-1', 'outer-out', 'port-1'),
                ],
            },
        }, KINDS);
        expect(made.groups.filter((line) => line.startsWith('inside') || line.startsWith('group '))).toEqual([
            'group group.2 group2 distortion filter',
            'inside group.2 in Sound_in stream audio -> distortion.audio',
            'inside group.2 in Spare stream audio -> filter.audio',
            'inside group.2 out Out stream audio <- distortion.audio',
            'group group.1 group group2',
            'inside group.1 in Sound_in stream audio -> group2.Sound_in',
            'inside group.1 out Out stream audio <- group2.Out',
        ]);
    });

    it('a saved value keeps through a port nothing outside used, in containers in containers', async () => {
        const plugin: Kind = { id: 'clap.com.acme.verb', dir: null, in: [{ name: 'audio', flow: 'stream', type: 'audio' }, { name: 'mix', flow: 'value', type: 'number', min: 0, max: 1, default: 0.5 }, { name: 'state', flow: 'value', type: 'bytes' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }], plugin: { format: 'clap', id: 'com.acme.verb', name: 'Verb', vendor: 'Acme', instrument: false, installed: true } };
        const kinds = new Map([...KINDS, [plugin.id, plugin]]);
        const node = (id: string, type: string, x: number, parentId?: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x, y: 0 }, data: {}, ports: [], ...(parentId ? { parentId } : {}), ...extra });
        const box = (id: string, x: number, parentId?: string) => node(id, 'container', x, parentId, { data: { displayName: id }, ports: [{ id: `${id}-in:port-1`, name: 'Mix', type: 'universal', direction: 'input' }] });
        const wire = (sourceNodeId: string, sourcePortId: string, targetNodeId: string, targetPortId: string) => ({ sourceNodeId, sourcePortId, targetNodeId, targetPortId, type: 'control' });
        const made = await importOldProject({
            name: 'Boxes', graph: {
                nodes: [
                    box('outer', 300), node('outer-in', 'input-panel', 0, 'outer'),
                    box('inner', 300, 'outer'), node('inner-in', 'input-panel', 0, 'inner'),
                    node('verb', 'effect', 300, 'inner', { category: 'effects', pluginId: 'host.plugin.verb', data: { hostedPluginDescriptor: { uid: 'com.acme.verb', format: 'clap', name: 'Verb', vendor: 'Acme' }, Mix: 0.9 } }),
                ],
                edges: [wire('outer-in', 'port-1', 'inner', 'inner-in:port-1'), wire('inner-in', 'port-1', 'verb', 'mix')],
            },
        }, kinds);
        const ports = made.groups.filter((line) => line.startsWith('inside'));
        expect(ports).toHaveLength(2);
        // The outer port's default is what the plugin had, not its kind's 0.5,
        // which the engine would give the plugin through both ports.
        for (const line of ports) expect(line).toMatch(/ default=0\.9 /);
    });

    it('a port nothing outside used is not named like one the group makes from a wire', async () => {
        const node = (id: string, type: string, x: number, parentId?: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x, y: 0 }, data: {}, ports: [], ...(parentId ? { parentId } : {}), ...extra });
        const wire = (sourceNodeId: string, sourcePortId: string, targetNodeId: string, targetPortId: string) => ({ sourceNodeId, sourcePortId, targetNodeId, targetPortId, type: 'audio' });
        const made = await importOldProject({
            name: 'Box', graph: {
                nodes: [
                    node('mic', 'microphone', 0),
                    node('box', 'container', 300, undefined, {
                        data: { displayName: 'Box' },
                        ports: [
                            { id: 'box-in:port-1', name: 'Mic', type: 'universal', direction: 'input' },
                            { id: 'box-in:port-2', name: 'audio', type: 'universal', direction: 'input' },
                        ],
                    }),
                    node('box-in', 'input-panel', 0, 'box'),
                    node('fx', 'effect', 300, 'box', { data: { effectType: 'distortion' } }),
                    node('gain', 'effect', 600, 'box', { data: { effectType: 'filter' } }),
                ],
                edges: [
                    wire('mic', 'audio-out', 'box', 'box-in:port-1'),
                    wire('box-in', 'port-1', 'fx', 'audio-in'),
                    wire('box-in', 'port-2', 'gain', 'audio-in'),
                ],
            },
        }, KINDS);
        // The wire from the microphone makes the port `audio` (after distortion.audio); the spare one is another.
        expect(docFromLines(made.patch).wires.get('distortion.audio')).toBe('mic.audio');
        const spare = made.groups.find((line) => line.startsWith('inside group.1 in '));
        expect(spare).toBe('inside group.1 in audio2 stream audio -> filter.audio');
    });

    it('a port nothing outside used is not named like one the group makes, whatever its case', async () => {
        const node = (id: string, type: string, x: number, parentId?: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x, y: 0 }, data: {}, ports: [], ...(parentId ? { parentId } : {}), ...extra });
        const wire = (sourceNodeId: string, sourcePortId: string, targetNodeId: string, targetPortId: string) => ({ sourceNodeId, sourcePortId, targetNodeId, targetPortId, type: 'audio' });
        const made = await importOldProject({
            name: 'Box', graph: {
                nodes: [
                    node('mic', 'microphone', 0),
                    node('box', 'container', 300, undefined, {
                        data: { displayName: 'Box' },
                        ports: [
                            { id: 'box-in:port-1', name: 'Mic', type: 'universal', direction: 'input' },
                            { id: 'box-in:port-2', name: 'Audio', type: 'universal', direction: 'input' },
                        ],
                    }),
                    node('box-in', 'input-panel', 0, 'box'),
                    node('fx', 'effect', 300, 'box', { data: { effectType: 'distortion' } }),
                    node('gain', 'effect', 600, 'box', { data: { effectType: 'filter' } }),
                ],
                edges: [
                    wire('mic', 'audio-out', 'box', 'box-in:port-1'),
                    wire('box-in', 'port-1', 'fx', 'audio-in'),
                    wire('box-in', 'port-2', 'gain', 'audio-in'),
                ],
            },
        }, KINDS);
        // The engine takes `Audio` for the `audio` the wire from the microphone makes.
        expect(made.groups.find((line) => line.startsWith('inside group.1 in '))).toBe('inside group.1 in Audio2 stream audio -> filter.audio');
    });

    it('a port nothing outside used leads to the socket its wire went to', async () => {
        const node = (id: string, type: string, x: number, parentId?: string, extra: Record<string, unknown> = {}) => ({ id, type, position: { x, y: 0 }, data: {}, ports: [], ...(parentId ? { parentId } : {}), ...extra });
        const wire = (sourceNodeId: string, sourcePortId: string, targetNodeId: string, targetPortId: string) => ({ sourceNodeId, sourcePortId, targetNodeId, targetPortId, type: 'audio' });
        const made = await importOldProject({
            name: 'Box', graph: {
                nodes: [
                    node('box', 'container', 300, undefined, { data: { displayName: 'Box' }, ports: [{ id: 'box-in:port-1', name: 'Minus', type: 'universal', direction: 'input' }] }),
                    node('box-in', 'input-panel', 0, 'box'),
                    node('sub', 'subtract', 300, 'box'),
                ],
                edges: [wire('box-in', 'port-1', 'sub', 'in-2')],
            },
        }, KINDS);
        expect(made.groups.find((line) => line.startsWith('inside group.1 in '))).toMatch(/-> subtract\.b$/);
    });

    it('a sample this computer still has comes as a blob the sampler names', async () => {
        const bytes = new Uint8Array([82, 73, 70, 70]);
        const made = await importOldProject(fixture('everything.workflow.json'), KINDS, { sample: async (id) => (id === 'lib-item-kick' ? { name: 'kick.wav', bytes } : null) });
        expect(made.blobs).toHaveLength(1);
        expect(docFromLines(made.patch).nodes.get('sampler')?.sets.get('zone1')).toBe(`blob:${made.blobs[0]!.hash}:kick.wav`);
        expect(made.report.lost.some((l) => /kick\.wav/.test(l.what))).toBe(false);
    });

    it('a plugin found here keeps its state; one that is not, and a Faust node, are said', async () => {
        const plugin: Kind = { id: 'clap.com.acme.verb', dir: null, in: [{ name: 'audio', flow: 'stream', type: 'audio' }, { name: 'state', flow: 'value', type: 'bytes' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }], plugin: { format: 'clap', id: 'com.acme.verb', name: 'Verb', vendor: 'Acme', instrument: false, installed: true } };
        const kinds = new Map([...KINDS, [plugin.id, plugin]]);
        const node = (id: string, pluginId: string, data: Record<string, unknown>) => ({ id, type: 'effect', category: 'effects', position: { x: 0, y: 0 }, pluginId, data, ports: [] });
        const made = await importOldProject({
            version: '1.1.0', name: 'Plugins', nodes: [
                node('a', 'host.plugin.verb', { hostedPluginDescriptor: { uid: 'com.acme.verb', format: 'clap', name: 'Verb', vendor: 'Acme' }, hostedPluginState: [1, 2, 3] }),
                node('b', 'host.plugin.other', { hostedPluginDescriptor: { uid: 'com.other.synth', format: 'clap', name: 'Synth', vendor: 'Other' } }),
                node('c', 'ai.dsp.1234', { faustSource: 'process = _;' }),
            ], connections: [],
        }, kinds);
        expect(made.report.carried.map((c) => c.kind)).toEqual(['clap.com.acme.verb']);
        expect(docFromLines(made.patch).nodes.get('plugin')?.sets.get('state')).toBe(`blob:${made.blobs[0]!.hash}:plugin-state.bin`);
        expect(made.report.dropped.map((d) => d.why)).toEqual([expect.stringMatching(/Synth by Other is not among the plugins/), expect.stringMatching(/Faust/)]);
    });

    /**
     * `agent-effect.workflow.json` was written by the old app's own agent, store and `exportWorkflow` at
     * 76cf4013 (16 June 2026), the first that let the agent write an effect: a piano, the effect, a speaker.
     * An effect had no plugin id then, and beside its Faust it kept the settings of a new Effect node: a distortion.
     */
    it('an effect the agent wrote before plugin ids is said, never a distortion in its place', async () => {
        const made = await importOldProject(fixture('agent-effect.workflow.json'), KINDS);
        expect(made.report.carried.map((c) => c.kind)).toEqual(['audio.voice', 'audio.out']);
        expect(made.report.dropped).toEqual([expect.objectContaining({ type: 'effect', name: 'Tape Echo', why: expect.stringMatching(/Faust/) })]);
        expect(made.report.lost.map((l) => `${l.where}: ${l.what}`)).toEqual([
            'piano → Tape Echo: the wire to Tape Echo that was not carried over',
            'Tape Echo → out: the wire from Tape Echo that was not carried over',
        ]);
    });

    it('a plugin whose id an undo took away is still that plugin, never a distortion', async () => {
        // The old store added a plugin's node, then gave it its id, as two steps of undo: one undo
        // left the node like this (the store of 99620cd3, run), and the canvas was saved as it stood.
        const node = (id: string, uid: string) => ({
            id, type: 'effect', category: 'effects', position: { x: 80, y: 80 }, ports: [],
            data: { effectType: 'distortion', params: { amount: 0.5 }, Mix: 0.5, hostedPluginDescriptor: { uid, name: 'Verb', vendor: 'Acme', path: '/p/Verb.clap', format: 'clap', is_instrument: false, ports: { audio_in: 2, audio_out: 2 }, param_count: 1, latency_samples: 0 } },
        });
        const plugin: Kind = { id: 'clap.com.acme.verb', dir: null, in: [{ name: 'audio', flow: 'stream', type: 'audio' }, { name: 'mix', flow: 'value', type: 'number', min: 0, max: 1, default: 1 }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }], plugin: { format: 'clap', id: 'com.acme.verb', name: 'Verb', vendor: 'Acme', instrument: false, installed: true } };
        const made = await importOldProject({ version: '1.1.0', name: 'P', connections: [], nodes: [node('here', 'com.acme.verb'), node('gone', 'com.acme.gone')] }, new Map([...KINDS, [plugin.id, plugin]]));
        expect(made.patch).toEqual(['node plugin clap.com.acme.verb mix=0.5']);
        expect(made.report.dropped).toEqual([expect.objectContaining({ old: 'gone', why: expect.stringMatching(/Verb by Acme is not among the plugins/) })]);
    });

    it('a plugin without saved state keeps the parameter values that have an input', async () => {
        const plugin: Kind = { id: 'clap.com.acme.verb', dir: null, in: [{ name: 'audio', flow: 'stream', type: 'audio' }, { name: 'mix', flow: 'value', type: 'number', min: 0, max: 1, default: 0.5 }, { name: 'state', flow: 'value', type: 'bytes' }], out: [{ name: 'audio', flow: 'stream', type: 'audio' }], plugin: { format: 'clap', id: 'com.acme.verb', name: 'Verb', vendor: 'Acme', instrument: false, installed: true } };
        const kinds = new Map([...KINDS, [plugin.id, plugin]]);
        const made = await importOldProject({
            version: '1.1.0', name: 'P', connections: [],
            nodes: [{ id: 'a', type: 'effect', category: 'effects', position: { x: 0, y: 0 }, pluginId: 'host.plugin.verb', ports: [], data: { hostedPluginDescriptor: { uid: 'com.acme.verb', format: 'clap', name: 'Verb', vendor: 'Acme' }, Mix: 0.9, 'Room Size': 0.3, pinnedParams: [1] } }],
        }, kinds);
        expect(docFromLines(made.patch).nodes.get('plugin')?.sets.get('mix')).toBe('0.9');
        expect(made.report.lost.map((l) => l.what)).toEqual([expect.stringMatching(/no input of that name: Room Size=0\.3$/)]);
    });

    it('a node the core projection wrote keeps its kind and inputs, never another', async () => {
        const n = (id: string, pluginId: string, data: Record<string, unknown>) => ({ id, type: 'effect', category: 'effects', position: { x: 0, y: 0 }, pluginId, data, ports: [] });
        const made = await importOldProject({
            version: '1.1.0', name: 'C', connections: [],
            nodes: [n('t', 'core:ctl.pulse', { coreKind: 'ctl.pulse', coreDriven: {}, rate: 4 }), n('u', 'core:no.such.kind', {})],
        }, KINDS);
        expect(made.report.carried.map((c) => c.kind)).toEqual(['ctl.pulse']);
        expect([...docFromLines(made.patch).nodes.values()][0]?.sets.get('rate')).toBe('4');
        expect(made.report.dropped.map((d) => d.why)).toEqual([expect.stringMatching(/no kind no\.such\.kind/)]);
    });

    it('a panel id with random letters does not make notes into a control', async () => {
        const made = await importOldProject({
            version: '1.1.0', name: 'K',
            nodes: [
                { id: 'k', type: 'keyboard', category: 'input', position: { x: 0, y: 0 }, data: {}, ports: [{ id: 'output-panel-1796584134031-73-abccdefgh:bundle-keys', name: 'Keys', type: 'control', direction: 'output' }] },
                { id: 'v', type: 'keys', category: 'instruments', position: { x: 300, y: 0 }, data: {}, ports: [{ id: 'notes-in', name: 'Notes', type: 'control', direction: 'input' }] },
            ],
            connections: [{ id: 'w', sourceNodeId: 'k', sourcePortId: 'output-panel-1796584134031-73-abccdefgh:bundle-keys', targetNodeId: 'v', targetPortId: 'notes-in', type: 'control' }],
        }, KINDS);
        const voice = made.report.carried.find((c) => c.type === 'keys')!.id;
        expect(docFromLines(made.patch).wires.get(`${voice}.notes`)).toBe('keys.notes');
    });

    it('an old keyboard\'s rows and pedal land on the row outputs and sustain, each row at its old octave', async () => {
        const out = (n: number, name: string) => ({ id: `output-panel-1796584134031-73-abccdefgh:port-${n}`, name, type: 'control', direction: 'output' });
        const notesIn = (pedal = false) => [{ id: 'notes-in', name: 'Notes', type: 'control', direction: 'input' }, ...(pedal ? [{ id: 'pedal', name: 'Pedal', type: 'control', direction: 'input' }] : [])];
        const wire = (id: string, from: string, port: string, to: string, into = 'notes-in') => ({ id, sourceNodeId: from, sourcePortId: port, targetNodeId: to, targetPortId: into, type: 'control' });
        const made = await importOldProject({
            version: '1.1.0', name: 'Split',
            nodes: [
                { id: 'k', type: 'keyboard', category: 'input', position: { x: 0, y: 0 }, data: { rowOctaves: [4, 4, 3] }, ports: [out(1, 'Row 1'), out(2, 'Row 2'), out(3, 'Row 3'), out(4, 'Pedal')] },
                { id: 'lead', type: 'keys', category: 'instruments', position: { x: 300, y: 0 }, data: {}, ports: notesIn(true) },
                { id: 'mid', type: 'keys', category: 'instruments', position: { x: 300, y: 200 }, data: {}, ports: notesIn() },
                { id: 'low', type: 'keys', category: 'instruments', position: { x: 300, y: 400 }, data: {}, ports: notesIn() },
                // On-Screen Keys with two rows into one instrument.
                { id: 'v', type: 'keyboard-visual', category: 'input', position: { x: 0, y: 600 }, data: {}, ports: [{ id: 'row-1', name: 'Row 1', type: 'control', direction: 'output' }, { id: 'row-2', name: 'Row 2', type: 'control', direction: 'output' }] },
                { id: 'both', type: 'keys', category: 'instruments', position: { x: 300, y: 600 }, data: {}, ports: notesIn() },
            ],
            connections: [
                wire('w1', 'k', out(1, '').id, 'lead'),
                wire('w2', 'k', out(2, '').id, 'mid'),
                wire('w3', 'k', out(3, '').id, 'low'),
                wire('w4', 'k', out(4, '').id, 'lead', 'pedal'),
                wire('w5', 'v', 'row-1', 'both'),
                wire('w6', 'v', 'row-2', 'both'),
            ],
        }, KINDS);
        const patch = docFromLines(made.patch);
        const id = (old: string) => made.report.carried.find((c) => c.old === old)!.id;
        const [keys, lead, mid, low, both] = ['k', 'lead', 'mid', 'low', 'both'].map(id) as [string, string, string, string, string];
        expect(patch.wires.get(`${lead}.notes`)).toBe(`${keys}.row1`);
        expect(patch.wires.get(`${mid}.notes`)).toBe(`${keys}.row2`);
        expect(patch.wires.get(`${low}.notes`)).toBe(`${keys}.row3`);
        expect(patch.wires.get(`${lead}.pedal`)).toBe(`${keys}.sustain`);
        // The page plays row 1 from C5, row 2 from C4 and row 3 from C3: row 1 started on C4 here, an octave down.
        expect(patch.nodes.get(lead)?.sets.get('transpose')).toBe('-12');
        expect(patch.nodes.get(mid)?.sets.get('transpose') ?? '0').toBe('0');
        expect(patch.nodes.get(low)?.sets.get('transpose') ?? '0').toBe('0');
        // Two rows into one input are the keyboard's notes, and the report says it hears the third too.
        const visual = id('v');
        expect(patch.wires.get(`${both}.notes`)).toBe(`${visual}.notes`);
        expect(made.report.merged).toBe(1);
        expect(made.report.lost).toContainEqual({ where: `${both}.notes`, what: expect.stringMatching(/rows 1 and 2 met in one input/) });
        expect(made.report.lost.some((l) => /three rows|from C3/.test(l.what))).toBe(false);
    });

    it('an old keyboard\'s rows keep their octave within the transpose an instrument has, and say what they could not keep', async () => {
        const out = (n: number) => ({ id: `row-${n}`, name: `Row ${n}`, type: 'control', direction: 'output' });
        const notesIn = [{ id: 'notes-in', name: 'Notes', type: 'control', direction: 'input' }];
        const wire = (id: string, from: string, port: string, to: string) => ({ id, sourceNodeId: from, sourcePortId: port, targetNodeId: to, targetPortId: 'notes-in', type: 'control' });
        const instrument = (id: string, y: number, data: Record<string, unknown> = {}) => ({ id, type: 'keys', category: 'instruments', position: { x: 300, y }, data, ports: notesIn });
        const made = await importOldProject({
            version: '1.1.0', name: 'Octaves',
            nodes: [
                // Every row from octave 4: row 3 is an octave up on the core's C3, on a voice already 48 up.
                { id: 'k', type: 'keyboard', category: 'input', position: { x: 0, y: 0 }, data: { rowOctaves: [4, 4, 4] }, ports: [out(1), out(2), out(3)] },
                instrument('high', 0, { offsets: { a: 48 } }),
                instrument('all', 200),
                instrument('lead', 400),
                // On-Screen Keys saved with no octaves played its rows from 4, 3 and 2.
                { id: 'v', type: 'keyboard-visual', category: 'input', position: { x: 0, y: 600 }, data: {}, ports: [out(1)] },
                instrument('solo', 600),
            ],
            connections: [
                wire('w1', 'k', 'row-3', 'high'),
                wire('w2', 'k', 'row-1', 'all'), wire('w3', 'k', 'row-2', 'all'), wire('w4', 'k', 'row-3', 'all'),
                wire('w5', 'k', 'row-1', 'lead'),
                wire('w6', 'v', 'row-1', 'solo'),
            ],
        }, KINDS);
        const patch = docFromLines(made.patch);
        const id = (old: string) => made.report.carried.find((c) => c.old === old)!.id;
        const [high, all, solo] = ['high', 'all', 'solo'].map(id) as [string, string, string];
        // 48 and 12 more is past what a voice transposes: it stops at 48, and the report says so.
        expect(patch.nodes.get(high)?.sets.get('transpose')).toBe('48');
        expect(made.report.lost).toContainEqual({ where: `${high}.notes`, what: expect.stringMatching(/row 3 .*octave 4.*transpose/) });
        // The three rows met in one input while the keys play rows: they play from other octaves now.
        expect(patch.wires.get(`${all}.notes`)).toBe(`${id('k')}.notes`);
        expect(made.report.lost).toContainEqual({ where: `${all}.notes`, what: expect.stringMatching(/octaves 4, 4 and 4/) });
        // Row 1 of the On-Screen Keys with no octaves saved started on 4, not on the core's 5: an octave down.
        expect(patch.nodes.get(solo)?.sets.get('transpose')).toBe('-12');
    });

    it('an old keyboard keeps its number 2 to 9 as key in its place, unless an earlier one holds it', async () => {
        const k = (id: string, type: string, x: number, assignedKey?: unknown) => ({ id, type, category: 'input', position: { x, y: 0 }, data: assignedKey === undefined ? {} : { assignedKey }, ports: [] });
        const made = await importOldProject({
            version: '1.1.0', name: 'Keys',
            nodes: [
                k('a', 'keyboard', 0, 3), k('b', 'keyboard-visual', 300, 3), k('c', 'keyboard', 600, 1),
                k('d', 'keyboard', 900, 2.5), k('e', 'keyboard-visual', 1200, 9), k('f', 'keyboard', 1500), k('g', 'keyboard', 1800, 10),
                { id: 'm', type: 'microphone', category: 'input', position: { x: 0, y: 300 }, data: { assignedKey: 4 }, ports: [] },
            ],
            connections: [],
        }, KINDS);
        const patch = docFromLines(made.patch);
        const layout = docFromLines(made.layout);
        const keys = [...patch.nodes].filter(([, node]) => node.kind === 'keys.in').map(([id]) => layout.nodes.get(id)?.sets.get('key'));
        // a keeps 3; b's 3 is a's; 1, 2.5 and 10 are no number; e keeps 9; f had none.
        expect(keys).toEqual(['3', undefined, undefined, undefined, '9', undefined, undefined]);
        const others = [...patch.nodes].filter(([, node]) => node.kind !== 'keys.in').map(([id]) => layout.nodes.get(id)?.sets.has('key'));
        expect(others.length).toBeGreaterThan(0);
        expect(others.every((has) => has === false)).toBe(true);
    });

    it('an old keyboard does not take a number a keyboard of the patch is shown under', async () => {
        const k = (id: string, assignedKey: number, x: number) => ({ id, type: 'keyboard', category: 'input', position: { x, y: 0 }, data: { assignedKey }, ports: [] });
        const made = await importOldProject({ version: '1.1.0', name: 'Keys', nodes: [k('a', 2, 0), k('b', 5, 300)], connections: [] }, KINDS, { keysTaken: [2, 3] });
        const patch = docFromLines(made.patch);
        const layout = docFromLines(made.layout);
        const keys = [...patch.nodes].filter(([, node]) => node.kind === 'keys.in').map(([id]) => layout.nodes.get(id)?.sets.get('key'));
        // 2 is the patch's: the page gives a the lowest free one; b keeps 5.
        expect(keys).toEqual([undefined, '5']);
    });

    it('a workflow file says it cannot tell what was inside a container', async () => {
        const made = await importOldProject(fixture('everything.workflow.json'), KINDS);
        // The container comes as an empty group, and the report says what a workflow file cannot tell.
        expect(made.report.dropped.find((d) => d.type === 'container')).toBeUndefined();
        const group = made.report.groups.find((g) => g.members === 0)!;
        expect(made.report.lost.find((l) => l.where === group.id)!.what).toMatch(/keeps no record of what was inside a container/);
    });

    it('sounds that met at one input meet in a mixer', async () => {
        const n = (id: string, type: string, x: number) => ({ id, type, category: 'effects', position: { x, y: 0 }, data: {}, ports: [] });
        const w = (a: string, b: string) => ({ id: `${a}-${b}`, sourceNodeId: a, sourcePortId: 'audio-out', targetNodeId: b, targetPortId: 'audio-in', type: 'audio' });
        const made = await importOldProject({ version: '1.0.0', name: 'Two', nodes: [n('m1', 'microphone', 0), n('m2', 'microphone', 0), n('m3', 'microphone', 0), n('s', 'speaker', 300)], connections: [w('m1', 's'), w('m2', 's'), w('m3', 's')] }, KINDS);
        const patch = docFromLines(made.patch);
        expect(made.report.added.map((a) => a.id)).toEqual(['mix', 'mix2']);
        expect(patch.wires.get('out.audio')).toBe('mix2.audio');
        expect(patch.wires.get('mix2.a')).toBe('mix.audio');
        expect(patch.wires.get('mix2.b')).toBe('mic3.audio');
        expect(patch.wires.get('mix.a')).toBe('mic.audio');
        expect(patch.wires.get('mix.b')).toBe('mic2.audio');
    });

    it('lays the faces out in the old columns, none on another', async () => {
        const made = await importOldProject(fixture('everything.workflow.json'), KINDS);
        const places = [...docFromLines(made.layout).nodes.values()].map((p) => ({ x: Number(p.sets.get('x')), y: Number(p.sets.get('y')) }));
        const byColumn = new Map<number, number[]>();
        for (const place of places) byColumn.set(place.x, [...(byColumn.get(place.x) ?? []), place.y]);
        const xs = [...byColumn.keys()].sort((a, b) => a - b);
        for (let i = 1; i < xs.length; i++) expect(xs[i]! - xs[i - 1]!).toBeGreaterThanOrEqual(400);
        for (const ys of byColumn.values()) {
            ys.sort((a, b) => a - b);
            for (let i = 1; i < ys.length; i++) expect(ys[i]! - ys[i - 1]!).toBeGreaterThanOrEqual(393);
        }
    });

    it('lands beside what is there, under free ids', async () => {
        const made = await importOldProject(fixture('jam-pro.workflow.json'), KINDS, { taken: new Set(['keys', 'out']), at: { x: 1000, y: 50 } });
        const patch = docFromLines(made.patch);
        expect(patch.nodes.has('keys2')).toBe(true);
        expect(patch.nodes.has('out2')).toBe(true);
        const places = [...docFromLines(made.layout).nodes.values()].map((p) => ({ x: Number(p.sets.get('x')), y: Number(p.sets.get('y')) }));
        expect(Math.min(...places.map((p) => p.x))).toBe(1000);
        expect(Math.min(...places.map((p) => p.y))).toBe(50);
    });
});

describe('an old Speaker\'s own output device', () => {
    const project = (deviceId?: string) => ({
        version: '1.0.0', name: 'Cue',
        nodes: [
            { id: 's1', type: 'speaker', category: 'output', position: { x: 0, y: 0 }, data: deviceId === undefined ? {} : { deviceId }, ports: [] },
            { id: 's2', type: 'speaker', category: 'output', position: { x: 300, y: 0 }, data: { deviceId: 'default' }, ports: [] },
        ],
        connections: [],
    });

    it('comes over when this computer\'s engine lists the same device, as a route and not an edit', async () => {
        const made = await importOldProject(project('Headphones'), KINDS, { outputs: ['null', 'Speakers', 'Headphones'] });
        const id = made.report.carried.find((c) => c.old === 's1')!.id;
        expect(made.routes).toEqual([`audio route ${id} "Headphones"`]);
        expect(made.patch.join('\n')).not.toContain('Headphones');
        expect(made.report.lost).toEqual([]);
    });

    it('is not asked for a Speaker inside a container, which becomes a group the engine routes not: it is said', async () => {
        const made = await importOldProject({
            version: '1.0.0', name: 'Boxed',
            nodes: [
                { id: 'box', type: 'container', category: 'utility', position: { x: 0, y: 0 }, data: {}, ports: [] },
                { id: 's1', type: 'speaker', category: 'output', position: { x: 0, y: 0 }, parentId: 'box', data: { deviceId: 'Headphones' }, ports: [] },
            ],
            connections: [],
        }, KINDS, { outputs: ['null', 'Speakers', 'Headphones'] });
        const id = made.report.carried.find((c) => c.old === 's1')!.id;
        expect(made.report.carried.find((c) => c.old === 's1')?.group).toBeDefined();
        expect(made.routes).toEqual([]);
        expect(made.report.lost).toContainEqual({ where: id, what: expect.stringContaining('"Headphones"') });
    });

    it('is left out, and not said, when the device is not here or the engine lists none', async () => {
        for (const outputs of [['null', 'Speakers'], undefined]) {
            const made = await importOldProject(project('Headphones'), KINDS, outputs ? { outputs } : {});
            expect(made.routes).toEqual([]);
            expect(made.report.lost).toEqual([]);
            expect(made.report.carried.map((c) => c.kind)).toEqual(['audio.out', 'audio.out']);
        }
        // A browser's device id is no name the engine lists.
        const browser = await importOldProject(project('3f9a0c6e1b2d4a5f8e7c9b0a1d2e3f4a5b6c7d8e9f0a1b2c3d4e5f6a7b8c9d0e'), KINDS, { outputs: ['Headphones'] });
        expect(browser.routes).toEqual([]);
    });
});
