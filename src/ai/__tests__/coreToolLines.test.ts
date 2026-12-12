/**
 * The agent's graph tools on the core as op lines: what each tool call asks
 * the engine for, and what it refuses before anything is asked.
 */

import { describe, expect, it } from 'vitest';
import shipped from '../../core/__tests__/fixtures/kinds.json';
import { docFromLines, type Kind } from '../../core/protocol';
import type { CoreModel } from '../../core/projection';
import {
    addConnection,
    addNode,
    buildBatch,
    constantFor,
    draftOf,
    findNodes,
    graphOf,
    listKinds,
    planCalls,
    removeConnection,
    removeNode,
    updateNode,
    validateCorePlan,
} from '../coreToolLines';
import type { AgentToolCall } from '../types';
import type { WorkflowPlan } from '../plan';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

const PATCH = ['node osc audio.sine freq=220', 'node out audio.out', 'wire osc.audio -> out.audio'];

function model(patch: string[] = PATCH, layout: string[] = []): CoreModel {
    return { kinds: KINDS, patch: docFromLines(patch), layout: docFromLines(layout) };
}

describe('the read tools on the core', () => {
    it('lists the kinds the engine knows, with their ports by the kind\'s own names', () => {
        const kinds = listKinds(KINDS);
        expect(kinds).toHaveLength(KINDS.size);
        const lowpass = kinds.find((k) => k.type === 'audio.lowpass')!;
        expect(lowpass.kind).toBe('audio.lowpass');
        expect(lowpass.dynamicPorts).toBe(false);
        expect(lowpass.ports).toContainEqual({ name: 'cutoff', direction: 'input', flow: 'value', type: 'number', default: expect.any(Number), min: 20, max: 20000, unit: expect.any(String) });
        expect(lowpass.ports).toContainEqual({ name: 'audio', direction: 'output', flow: 'stream', type: 'audio' });
        expect(kinds.find((k) => k.type === 'audio.widen')?.converter).toBe(true);
        expect(kinds.find((k) => k.type === 'picture.openai')?.worker).toEqual({ needs: expect.any(Array), allowed: false });
    });

    it('gives the patch as the core sees it: kinds, constants, wires by the input they lead to', () => {
        const graph = graphOf(model());
        expect(graph.engine).toBe('core');
        expect(graph.nodes.find((n) => n.id === 'osc')).toMatchObject({ kind: 'audio.sine', type: 'audio.sine', values: { freq: '220' } });
        expect(graph.connections).toEqual([{ id: 'out.audio', sourceNodeId: 'osc', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'audio' }]);
    });

    it('finds nodes by kind, or by the old type a kind stands for', () => {
        expect(findNodes(model(), 'audio.out').map((n) => n.id)).toEqual(['out']);
        expect(findNodes(model(), 'speaker').map((n) => n.id)).toEqual(['out']);
        expect(findNodes(model(), undefined)).toHaveLength(2);
        expect(findNodes(model(), 'audio.saw')).toEqual([]);
    });
});

describe('the edit tools as op lines', () => {
    it('adds a node of a kind, with the id and the values asked for, and a place', () => {
        const draft = draftOf(model());
        const built = addNode(draft, { type: 'audio.lowpass', id: 'lp', initialData: { cutoff: 800 }, position: { x: 10.4, y: 20 } });
        expect(built).toEqual({ summary: 'Added lp (audio.lowpass).', nodeId: 'lp' });
        expect(draft.lines).toEqual(['node lp audio.lowpass cutoff=800', 'layout node lp place x=10 y=20']);
        expect(draft.patch.nodes.has('lp')).toBe(true);
    });

    it('chooses a free id from the kind when none is asked for, past what edits on their way claimed', () => {
        const draft = draftOf(model(['node lowpass audio.lowpass']), new Set(['lowpass2']));
        expect(addNode(draft, { type: 'audio.lowpass' })).toMatchObject({ nodeId: 'lowpass3' });
    });

    it('still understands an old node type that has a face on the core', () => {
        const draft = draftOf(model([]));
        expect(addNode(draft, { type: 'speaker' })).toMatchObject({ nodeId: 'out' });
        expect(draft.lines[0]).toMatch(/^node out audio\.out/);
    });

    it('refuses what the engine would, before asking it', () => {
        const draft = draftOf(model());
        expect(addNode(draft, { type: 'audio.nothing' })).toEqual({ refused: expect.stringContaining("no kind 'audio.nothing'") });
        expect(addNode(draft, { type: 'audio.lowpass', id: 'osc' })).toEqual({ refused: expect.stringContaining("a node 'osc' already") });
        expect(addNode(draft, { type: 'audio.lowpass', id: 'bad id' })).toEqual({ refused: expect.stringContaining('an id is a letter') });
        expect(addNode(draft, { type: 'audio.lowpass', initialData: { frequency: 9 } })).toEqual({ refused: expect.stringContaining("no input 'frequency' (it has: audio, cutoff)") });
        expect(addNode(draft, { type: 'audio.lowpass', initialData: { cutoff: 5 } })).toEqual({ refused: expect.stringContaining('takes 20 to 20000') });
        expect(addNode(draft, { type: 'audio.lowpass', parentId: 'g' })).toEqual({ refused: expect.stringContaining('top of the patch') });
        expect(draft.lines).toEqual([]);
    });

    it('sets inputs by name, takes a constant away with null, and says when nothing changes', () => {
        const draft = draftOf(model());
        expect(updateNode(draft, { nodeId: 'osc', data: { freq: 330, level: null } })).toMatchObject({ summary: 'Set osc.freq, osc.level.' });
        expect(draft.lines).toEqual(['set osc.freq 330']);
        expect(updateNode(draft, { nodeId: 'osc', data: { freq: 330 } })).toEqual({ summary: 'osc holds those values already.' });
        expect(updateNode(draft, { nodeId: 'out', data: { audio: 1 } })).toEqual({ refused: expect.stringContaining('out.audio is a stream input') });
        expect(updateNode(draft, { nodeId: 'osc', data: { audio: 1 } })).toEqual({ refused: expect.stringContaining("no input 'audio' (it has: freq, level)") });
        expect(updateNode(draft, { nodeId: 'nope', data: { freq: 1 } })).toEqual({ refused: expect.stringContaining("no node 'nope'") });
    });

    it('writes texts, colours and stored bytes as a patch writes them, and never raw bytes', () => {
        const text = KINDS.get('text.join')!.in.find((p) => p.type === 'text')!;
        expect(constantFor(text, 'say "hi"', 'j')).toBe('"say \\"hi\\""');
        const colour = KINDS.get('picture.fill')!.in.find((p) => p.type === 'colour')!;
        expect(constantFor(colour, [1, 0.5, 0], 'f')).toBe('1,0.5,0');
        expect(constantFor(colour, [2, 0, 0], 'f')).toEqual({ refused: expect.stringContaining('each 0 to 1') });
        const bytes = KINDS.get('audio.sample')!.in.find((p) => p.type === 'bytes')!;
        expect(constantFor(bytes, `blob:${'a'.repeat(64)}:kick.wav`, 's')).toBe(`blob:${'a'.repeat(64)}:kick.wav`);
        expect(constantFor(bytes, 'AAAA', 's')).toEqual({ refused: expect.stringContaining('not written by hand') });
    });

    it('wires an output into an input by the kind\'s port names, in place of what was there', () => {
        const draft = draftOf(model([...PATCH, 'node saw audio.saw']));
        expect(addConnection(draft, { sourceNodeId: 'saw', sourcePortId: 'Audio', targetNodeId: 'out', targetPortId: 'audio' })).toEqual({ summary: 'Wired saw.audio -> out.audio (in place of osc.audio).' });
        expect(draft.lines).toEqual(['unwire out.audio', 'wire saw.audio -> out.audio']);
    });

    it('says which way a port goes, and refuses two flows on one wire', () => {
        const draft = draftOf(model([...PATCH, 'node lfo ctl.lfo']));
        expect(addConnection(draft, { sourceNodeId: 'out', sourcePortId: 'audio', targetNodeId: 'osc', targetPortId: 'freq' })).toEqual({ refused: expect.stringContaining("'audio' is an input") });
        expect(addConnection(draft, { sourceNodeId: 'osc', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'peak_left' })).toEqual({ refused: expect.stringContaining("'peak_left' is an output") });
        expect(addConnection(draft, { sourceNodeId: 'lfo', sourcePortId: 'value', targetNodeId: 'out', targetPortId: 'audio' })).toEqual({ refused: expect.stringContaining('put a converter kind between them') });
        expect(draft.lines).toEqual([]);
    });

    it('removes a node with its place, and a wire by the input it leads to', () => {
        const draft = draftOf(model(PATCH, ['node osc place x=1 y=2']));
        expect(removeConnection(draft, { connectionId: 'out.audio' })).toEqual({ summary: 'Unwired out.audio.' });
        expect(removeConnection(draft, { connectionId: 'out.audio' })).toEqual({ refused: expect.stringContaining("no wire leads into 'out.audio'") });
        expect(removeNode(draft, { nodeId: 'osc' })).toEqual({ summary: 'Removed osc.' });
        expect(draft.lines).toEqual(['unwire out.audio', 'del osc', 'layout del osc']);
    });
});

describe('a batch on the core', () => {
    const chain: AgentToolCall[] = [
        { name: 'add_node', args: { type: 'audio.saw', id: 'saw' } as never },
        { name: 'add_node', args: { type: 'audio.lowpass', id: 'lp', initialData: { cutoff: 900 } } as never },
        { name: 'add_connection', args: { sourceNodeId: 'saw', sourcePortId: 'audio', targetNodeId: 'lp', targetPortId: 'audio' } },
        { name: 'add_connection', args: { sourceNodeId: 'lp', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'audio' } },
    ];

    it('builds every call into one list of lines: later calls see the nodes earlier ones added', () => {
        const built = buildBatch(model(), new Set(), chain);
        expect(built.status.every((s) => s.ok)).toBe(true);
        expect(built.nodeIds).toEqual(['saw', 'lp']);
        expect(built.lines).toEqual([
            'node saw audio.saw',
            'node lp audio.lowpass cutoff=900',
            'wire saw.audio -> lp.audio',
            'unwire out.audio',
            'wire lp.audio -> out.audio',
        ]);
    });

    it('asks for nothing when one call cannot be built, and says which', () => {
        const built = buildBatch(model(), new Set(), [chain[0]!, { name: 'add_connection', args: { sourceNodeId: 'saw', sourcePortId: 'audio', targetNodeId: 'zzz', targetPortId: 'audio' } }]);
        expect(built.lines).toBeNull();
        expect(built.status).toEqual([
            { index: 0, name: 'add_node', ok: true, summary: 'Added saw (audio.saw).' },
            { index: 1, name: 'add_connection', ok: false, summary: "add_connection: there is no node 'zzz'" },
        ]);
    });

    it('holds only edits', () => {
        const built = buildBatch(model(), new Set(), [{ name: 'get_graph', args: {} }]);
        expect(built.lines).toBeNull();
        expect(built.status[0]!.summary).toContain('cannot be part of a batch');
    });
});

describe('plans on the core', () => {
    const plan: WorkflowPlan = {
        nodes: [
            { ref: 'lfo', type: 'ctl.lfo', params: { rate: 2 } },
            { ref: 'osc', type: 'audio.saw' },
            { ref: 'lp', type: 'audio.lowpass', params: { cutoff: 1200 } },
        ],
        wires: [
            { from: { ref: 'osc', port: 'audio' }, to: { ref: 'lp', port: 'audio' } },
            { from: { ref: 'lp', port: 'audio' }, to: { ref: 'out', port: 'audio' } },
        ],
    };

    it('lowers a plan to calls, each node under its ref where that id is free, wired to nodes of the patch by id', () => {
        const { calls, ids } = planCalls(model(), plan);
        // `osc` is taken in the patch: the plan's osc gets a free id.
        expect(ids).toEqual({ lfo: 'lfo', osc: 'saw', lp: 'lp' });
        expect(calls.map((c) => c.name)).toEqual(['add_node', 'add_node', 'add_node', 'add_connection', 'add_connection']);
        expect(calls[3]!.args).toEqual({ sourceNodeId: 'saw', sourcePortId: 'audio', targetNodeId: 'lp', targetPortId: 'audio' });
        expect(calls[4]!.args).toEqual({ sourceNodeId: 'lp', sourcePortId: 'audio', targetNodeId: 'out', targetPortId: 'audio' });
        const built = buildBatch(model(), new Set(), calls);
        expect(built.lines).not.toBeNull();
    });

    it('finds a sound plan sound, reaching the patch\'s own audio.out', () => {
        expect(validateCorePlan(model(), plan)).toEqual([]);
    });

    it('says every problem by the engine\'s rules', () => {
        const errors = validateCorePlan(model([]), {
            nodes: [
                { ref: 'a', type: 'audio.nothing' },
                { ref: 'b', type: 'audio.lowpass', params: { cutoff: 1, q: 2 } },
                { ref: 'c', type: 'audio.lowpass' },
                { ref: 'l', type: 'ctl.lfo' },
            ],
            wires: [
                { from: { ref: 'b', port: 'audio' }, to: { ref: 'c', port: 'audio' } },
                { from: { ref: 'c', port: 'audio' }, to: { ref: 'b', port: 'audio' } },
                { from: { ref: 'b', port: 'cutoff' }, to: { ref: 'c', port: 'cutoff' } },
                { from: { ref: 'l', port: 'value' }, to: { ref: 'c', port: 'audio' } },
                { from: { ref: 'l', port: 'value' }, to: { ref: 'c', port: 'tone' } },
                { from: { ref: 'x', port: 'audio' }, to: { ref: 'c', port: 'audio' } },
            ],
        });
        expect(errors.map((e) => e.code).sort()).toEqual(['BAD_DIRECTION', 'CANT_CONNECT', 'CYCLE', 'NO_SOUND', 'OUT_OF_RANGE', 'UNKNOWN_PORT', 'UNKNOWN_PORT', 'UNKNOWN_TYPE', 'WIRE_REF'].sort());
    });

    it('resolves an old type by its params, as add_node does, and does not take its own fields for inputs', () => {
        // An old type's own field is a text, which a plan's params type does not say.
        const fx = { nodes: [{ ref: 'fx', type: 'effect', params: { effectType: 'reverb' } }], wires: [{ from: { ref: 'fx', port: 'audio' }, to: { ref: 'out', port: 'audio' } }] } as unknown as WorkflowPlan;
        expect(validateCorePlan(model(), fx)).toEqual([]);
        const built = buildBatch(model(), new Set(), planCalls(model(), fx).calls);
        expect(built.lines?.[0]).toMatch(/^node fx audio\.reverb\b/);
    });

    it('wires a node of the patch whose id is an object\'s own word by that id', () => {
        const patch = model(['node constructor audio.sine', 'node out audio.out']);
        const { calls, ids } = planCalls(patch, { nodes: [{ ref: 'lp', type: 'audio.lowpass' }], wires: [{ from: { ref: 'constructor', port: 'audio' }, to: { ref: 'lp', port: 'audio' } }] });
        expect(calls[1]!.args).toMatchObject({ sourceNodeId: 'constructor', targetNodeId: 'lp' });
        expect(ids).toEqual({ lp: 'lp' });
    });

    it('keeps a node of the patch apart from a planned node of the same ref', () => {
        // The patch's osc reaches out; the plan's osc becomes another node that reaches nothing.
        const errors = validateCorePlan(model(), { nodes: [{ ref: 'osc', type: 'audio.sine' }], wires: [] });
        expect(errors.map((e) => e.code)).toEqual(['NO_SOUND']);
    });

    it('chooses plan ids past the names edits on their way claimed', () => {
        const { ids } = planCalls(model(), { nodes: [{ ref: 'saw', type: 'audio.saw' }], wires: [] }, new Set(['saw']));
        expect(ids.saw).not.toBe('saw');
    });

    it('refuses an input wired twice', () => {
        const errors = validateCorePlan(model(), {
            nodes: [{ ref: 'a', type: 'audio.saw' }, { ref: 'b', type: 'audio.saw' }],
            wires: [
                { from: { ref: 'a', port: 'audio' }, to: { ref: 'out', port: 'audio' } },
                { from: { ref: 'b', port: 'audio' }, to: { ref: 'out', port: 'audio' } },
            ],
        });
        expect(errors).toEqual([expect.objectContaining({ code: 'INPUT_TAKEN', ref: 'out' })]);
    });
});
