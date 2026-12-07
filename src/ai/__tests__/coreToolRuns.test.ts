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
import { useCoreRuntime } from '../../core/coreRuntime';
import { _resetCoreToolRuns, runCoreTool } from '../coreTools';
import { bridgeAnswer } from '../bridgeListener';
import { MockAgentBackend } from '../MockAgentBackend';
import { useAgentSessionStore, _resetAgentSessionForTests, type AssistantEntry } from '../../store/agentSessionStore';
import { useGraphStore } from '../../store/graphStore';
import type { AgentToolCall } from '../types';

const KINDS = new Map((shipped as Kind[]).map((kind) => [kind.id, kind]));

/** A binding whose engine takes every edit and keeps the lines it was asked for. */
function fakeBinding() {
    const patch = docFromLines(['node out audio.out']);
    const asked: string[][] = [];
    const binding = {
        model: () => ({ kinds: KINDS, patch, layout: docFromLines([]) }),
        applyEdit: async (build: (model: unknown, claimed: ReadonlySet<string>) => string[] | null) => {
            const lines = build(binding.model(), new Set()) ?? [];
            asked.push(lines);
            return { ok: true, undo: lines.map(() => 'del x'), reasons: [], lines };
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
