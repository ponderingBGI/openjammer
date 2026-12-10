/**
 * How a tool call reaches the core: the streamed call (the transcript) and the
 * host bridge (the agent's answer) share ONE run, so an edit is applied once
 * and both hear what the engine said; the chat's chip waits for that answer.
 * A fake binding stands in for the engine here; `coreTools.integration.test.ts`
 * runs the same tools on a real one.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import shipped from '../../core/__tests__/fixtures/kinds.json';
import { docFromLines, type Kind } from '../../core/protocol';
import type { CoreGraphBinding } from '../../core/coreGraph';
import type { CoreEditResult } from '../../core/CoreSession';
import { useArrangementStore } from '../../store/arrangementStore';
import { useHistoryStore } from '../../store/historyStore';
import { useLogStore } from '../../store/logStore';
import { useCoreRuntime } from '../../core/coreRuntime';
import { songFromArrangement } from '../../core/coreSong';
import { _resetCoreToolRuns, runCoreTool } from '../coreTools';
import { BRIDGE_CALL_ID, bridgeAnswer, splitCallId } from '../bridgeListener';
import { MockAgentBackend } from '../MockAgentBackend';
import { useAgentSessionStore, _resetAgentSessionForTests, type AssistantEntry } from '../../store/agentSessionStore';
import { useGraphStore } from '../../store/graphStore';
import type { AgentToolCall } from '../types';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

/** A binding whose engine takes every edit (or answers `answer`) and keeps the lines it was asked for. */
function fakeBinding(answer?: (lines: string[]) => CoreEditResult) {
    const patch = docFromLines(['node out audio.out']);
    const asked: string[][] = [];
    const binding = {
        model: () => ({ kinds: KINDS, patch, layout: docFromLines([]) }),
        session: { patch },
        applyEdit: async (build: (model: unknown, claimed: ReadonlySet<string>) => string[] | null) => {
            const lines = build(binding.model(), new Set()) ?? [];
            asked.push(lines);
            return { ...(answer ? answer(lines) : { ok: true, undo: lines.map(() => 'del x'), reasons: [] }), lines };
        },
    };
    return { binding: binding as unknown as CoreGraphBinding, asked };
}

const ADD: AgentToolCall = { name: 'add_node', args: { type: 'audio.lowpass' } as never };

describe('one run for the two ways a call arrives', () => {
    beforeEach(() => _resetCoreToolRuns());

    it('applies a call once whichever way comes first, and answers both with it', async () => {
        const { binding, asked } = fakeBinding();
        const bridge = runCoreTool(ADD, 'bridge', binding);
        const stream = runCoreTool({ name: 'add_node', args: { type: 'audio.lowpass' } as never }, 'stream', binding);
        expect(stream).toBe(bridge);
        expect((await bridge).ok).toBe(true);
        expect(asked).toHaveLength(1);
    });

    it('pairs the same call made twice in order, one run each', async () => {
        const { binding, asked } = fakeBinding();
        const s1 = runCoreTool(ADD, 'stream', binding);
        const s2 = runCoreTool(ADD, 'stream', binding);
        expect(s2).not.toBe(s1);
        expect(runCoreTool(ADD, 'bridge', binding)).toBe(s1);
        expect(runCoreTool(ADD, 'bridge', binding)).toBe(s2);
        await Promise.all([s1, s2]);
        expect(asked).toHaveLength(2);
    });

    it('matches by the call\'s content, whatever order its keys come in', () => {
        const { binding } = fakeBinding();
        const a = runCoreTool({ name: 'add_connection', args: { sourceNodeId: 'a', sourcePortId: 'audio', targetNodeId: 'b', targetPortId: 'audio' } }, 'stream', binding);
        const b = runCoreTool({ name: 'add_connection', args: { targetPortId: 'audio', targetNodeId: 'b', sourcePortId: 'audio', sourceNodeId: 'a' } }, 'bridge', binding);
        expect(b).toBe(a);
    });

    it('answers a bridge request only with the run of its own call id', async () => {
        const { binding, asked } = fakeBinding();
        // Streamed, then aborted by Pi: no bridge request ever comes for c1.
        const aborted = runCoreTool(ADD, 'stream', binding, Date.now(), 'c1');
        // The same call again, a new id: its bridge request is not c1's answer.
        const bridge = runCoreTool(ADD, 'bridge', binding, Date.now(), 'c2');
        expect(bridge).not.toBe(aborted);
        expect(runCoreTool(ADD, 'stream', binding, Date.now(), 'c2')).toBe(bridge);
        await Promise.all([aborted, bridge]);
        expect(asked).toHaveLength(2);
        // Without an id on one side, the call's content pairs them as before.
        _resetCoreToolRuns();
        const streamed = runCoreTool(ADD, 'stream', binding, Date.now(), 'c3');
        expect(runCoreTool(ADD, 'bridge', binding)).toBe(streamed);
    });

    it('lets go of a run the other way never took', async () => {
        const { binding, asked } = fakeBinding();
        const early = runCoreTool(ADD, 'stream', binding, 0);
        // Ten minutes on, the bridge's call is a call of its own, not the old one's answer.
        const late = runCoreTool(ADD, 'bridge', binding, 10 * 60_000);
        expect(late).not.toBe(early);
        await Promise.all([early, late]);
        expect(asked).toHaveLength(2);
    });
});

describe('an edit lost on its way', () => {
    beforeEach(() => _resetCoreToolRuns());

    it('does not say nothing was applied when the connection went part way', async () => {
        const { binding } = fakeBinding(() => ({ ok: false, undo: ['del lowpass'], reasons: ['the connection to the engine went away while the edit was being asked for'], gone: true, unknown: true }));
        const result = await runCoreTool(ADD, 'bridge', binding);
        expect(result.ok).toBe(false);
        expect(result.summary).not.toContain('nothing was applied');
        expect(result.summary).toContain('some or all of it may have been applied');
        expect(result.data).toMatchObject({ unknown: true, undo: ['del lowpass'] });
    });
});

describe('a node\'s engine lines on the core', () => {
    beforeEach(() => {
        _resetCoreToolRuns();
        useLogStore.getState().clear();
    });

    it('are the lines that name the node as a whole word, not those that hold its id inside another', async () => {
        const { binding } = fakeBinding();
        const log = useLogStore.getState();
        log.append({ level: 'Warn', source: 'Engine', scope: 'core', message: 'the plugin host hit a timeout: no output, without sound' });
        log.append({ level: 'Warn', source: 'Engine', scope: 'core', message: 'problem out.audio stopped' });
        const result = await runCoreTool({ name: 'get_diagnostics', args: { nodeId: 'out' } }, 'stream', binding);
        expect((result.data as { recentLogs: Array<{ message: string }> }).recentLogs.map((l) => l.message)).toEqual(['problem out.audio stopped']);
        log.clear();
        _resetCoreToolRuns();
        log.append({ level: 'Warn', source: 'Engine', scope: 'core', message: 'the plugin host hit a timeout: no output, without sound' });
        const quiet = await runCoreTool({ name: 'get_diagnostics', args: { nodeId: 'out' } }, 'bridge', binding);
        expect(quiet.data).toMatchObject({ failed: false, recentLogs: [] });
    });

    it('go by the node a line says it is about, before its words', async () => {
        const { binding } = fakeBinding();
        const log = useLogStore.getState();
        log.append({ level: 'Error', source: 'Engine', scope: 'core', message: 'stopped: timed out', fields: { node: 'synth' } });
        const other = await runCoreTool({ name: 'get_diagnostics', args: { nodeId: 'out' } }, 'stream', binding);
        expect((other.data as { recentLogs: unknown[] }).recentLogs).toEqual([]);
        _resetCoreToolRuns();
        const own = await runCoreTool({ name: 'get_diagnostics', args: { nodeId: 'synth' } }, 'stream', binding);
        expect((own.data as { recentLogs: Array<{ message: string }> }).recentLogs.map((l) => l.message)).toEqual(['stopped: timed out']);
    });
});

describe('the bridge request\'s call id', () => {
    it('is taken out of the args before the tool sees them', () => {
        expect(splitCallId({ type: 'audio.lowpass', [BRIDGE_CALL_ID]: 'c1' })).toEqual({ args: { type: 'audio.lowpass' }, id: 'c1' });
        expect(splitCallId({ type: 'audio.lowpass' })).toEqual({ args: { type: 'audio.lowpass' } });
        expect(splitCallId(undefined)).toEqual({ args: {} });
    });
});

describe('the timeline on the core', () => {
    beforeEach(() => {
        _resetCoreToolRuns();
        useArrangementStore.getState().setArrangement(null);
        useHistoryStore.getState().clear();
        useHistoryStore.getState().record([{ domain: 'core', verb: { lines: ['set out.gain 0.5'] } }], [{ domain: 'core', verb: { lines: ['unset out.gain'] } }], 'Set value', 'graph');
    });
    afterEach(() => useArrangementStore.getState().setArrangement(null));

    it('starts the first song without clearing the person\'s history, as one step with the edit', async () => {
        const { binding } = fakeBinding();
        const result = await runCoreTool({ name: 'edit_timeline', args: { verbs: [{ kind: 'addTrack', index: 0, track: { name: 'Bass', clips: [] } }] } } as never, 'stream', binding);
        expect(result.ok).toBe(true);
        expect(useArrangementStore.getState().arrangement?.tracks.map((t) => t.name)).toEqual(['Bass']);
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set value', 'Agent: edit timeline']);
        useHistoryStore.getState().undo();
        expect(useArrangementStore.getState().arrangement).toBeNull();
        expect(useHistoryStore.getState().cursor).toBe(1);
    });

    it('takes the new song away again when the edit fails, and keeps the history', async () => {
        const { binding } = fakeBinding();
        const result = await runCoreTool({ name: 'edit_timeline', args: { verbs: [{ kind: 'removeTrack', trackId: 'nope' }] } } as never, 'stream', binding);
        expect(result.ok).toBe(false);
        expect(useArrangementStore.getState().arrangement).toBeNull();
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set value']);
        expect(useHistoryStore.getState().open).toBeNull();
    });

    it('refuses what the core\'s song cannot hold (a clip envelope), inside a compound too, before anything changes', async () => {
        const { binding } = fakeBinding();
        const envelope = await runCoreTool({ name: 'edit_timeline', args: { verbs: [{ kind: 'addTrack', index: 0, track: { name: 'A', clips: [] } }, { kind: 'compound', verbs: [{ kind: 'setClipEnvelope', clipId: 'c', envelope: [] }] }] } } as never, 'stream', binding);
        expect(envelope).toMatchObject({ ok: false });
        expect(envelope.summary).toContain('setClipEnvelope');
        expect(envelope.summary).toContain('nothing was applied');
        expect(useArrangementStore.getState().arrangement).toBeNull();
        expect(useHistoryStore.getState().entries).toHaveLength(1);
    });

    it('takes an automation lane and its points, and writes them into the song as an automation node', async () => {
        const { binding, asked } = fakeBinding();
        const lane = { id: 'l1', ref: 't1:output:gain', param: 0, state: 'Play', interp: 'Linear', points: [{ tick: 0, value: -12 }, { tick: 960, value: 0 }] };
        const result = await runCoreTool({ name: 'edit_timeline', args: { verbs: [
            { kind: 'addTrack', index: 0, track: { id: 't1', name: 'Bass', clips: [] } },
            { kind: 'addAutomationLane', trackId: 't1', index: 0, lane },
        ] } } as never, 'stream', binding);
        expect(result.summary).not.toContain('not on the core');
        expect(result.ok).toBe(true);
        expect(useArrangementStore.getState().arrangement?.tracks[0]?.automation?.map((l) => l.points.length)).toEqual([2]);
        const song = () => [...songFromArrangement(useArrangementStore.getState().arrangement!).nodes.values()].filter((n) => n.kind === 'automation');
        expect(song().map((n) => [n.sets.get('target'), n.sets.get('interp'), n.sets.get('points')])).toEqual([['"gain"', '"Linear"', '"0:-12 960:0"']]);
        _resetCoreToolRuns();
        const points = await runCoreTool({ name: 'edit_timeline', args: { ops: [{ op: 'setAutomationPoints', laneId: 'l1', points: [{ tick: 480, value: -6 }] }] } } as never, 'stream', binding);
        expect(points.ok).toBe(true);
        expect(song().map((n) => n.sets.get('points'))).toEqual(['"0:-12 480:-6 960:0"']);
        expect(asked).toHaveLength(0);
        expect(useHistoryStore.getState().entries.map((e) => e.label)).toEqual(['Set value', 'Agent: edit timeline', 'setAutomationPoint']);
    });
});

describe('what the agent hears from the bridge on the core', () => {
    it('gets the data with a line of what happened, a list as a list, and a refusal as an error', () => {
        expect(bridgeAnswer({ ok: true, summary: 'Added lp.', undo: () => {}, data: { ops: ['node lp audio.lowpass'] } })).toEqual({ ok: true, data: { summary: 'Added lp.', ops: ['node lp audio.lowpass'] } });
        expect(bridgeAnswer({ ok: true, summary: 'Listed 2.', undo: () => {}, data: [1, 2] })).toEqual({ ok: true, data: [1, 2] });
        expect(bridgeAnswer({ ok: true, summary: 'Done.', undo: () => {} })).toEqual({ ok: true, data: { summary: 'Done.' } });
        const refused = bridgeAnswer({ ok: false, summary: 'batch_apply: the engine refused it', undo: () => {}, data: { status: [] } });
        expect(refused).toEqual({ ok: false, error: 'batch_apply: the engine refused it\n{"status":[]}' });
    });
});

describe('the chat on the core', () => {
    let fake: ReturnType<typeof fakeBinding>;
    beforeEach(() => {
        _resetCoreToolRuns();
        _resetAgentSessionForTests();
        fake = fakeBinding();
        useCoreRuntime.setState({ binding: fake.binding });
    });
    afterEach(() => useCoreRuntime.setState({ binding: null }));

    it('applies a streamed call through the engine, not the old store, and the chip says what the engine said', async () => {
        const before = useGraphStore.getState().nodes.size;
        const backend = new MockAgentBackend({ script: [{ kind: 'tool-call', id: 't1', call: ADD }, { kind: 'result', summary: 'done' }] });
        await useAgentSessionStore.getState().send(backend, { prompt: 'a lowpass' });
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(fake.asked).toEqual([['node lowpass audio.lowpass']]);
        expect(useGraphStore.getState().nodes.size).toBe(before);
        const assistant = useAgentSessionStore.getState().messages.find((m) => m.role === 'assistant') as AssistantEntry;
        expect(assistant.actions).toEqual([{ name: 'add_node', summary: 'Added lowpass (audio.lowpass).', ok: true }]);
    });
});
