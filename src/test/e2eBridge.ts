import { buildDenseEdit, buildFirstLight, buildHundredTracks, buildPathological } from '../song/fixtures';
import { buildPaperSketchForCore } from '../song/songs/paperSketch';
import type { Arrangement } from '../song/types';
import { useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore, type EditVerb } from '../store/historyStore';
import { useGraphStore } from '../store/graphStore';
import { useEditingContextStore } from '../store/editingContextStore';
import type { AgentEvent, AgentTask } from '../ai';
import { reportPluginFault, type PluginFaultKind } from '../store/pluginFaultStore';
import type { AgentToolCall } from '../ai/types';

type FixtureName = 'denseEdit' | 'firstLight' | 'hundredTracks' | 'paperSketch' | 'pathological';

interface E2EBridge {
    setFixture(name: FixtureName): void;
    snapshot(): Arrangement | null;
    verbLog(): EditVerb[];
    history(): { cursor: number; entries: number; scopes: string[] };
    selection(): unknown;
    graphSnapshot(): { nodes: unknown[]; connections: unknown[] };
    addGraphNode(label: string): string;
    pluginFault(pluginName: string, kind: PluginFaultKind, repeats?: number): void;
    setAgentScript(script: AgentEvent[] | ((task: AgentTask) => AgentEvent[])): Promise<void>;
    sendAgent(prompt: string): Promise<void>;
    agentSession(): Promise<{ messages: unknown[]; phase: string }>;
    /** On the core: what the agent hears back for a streamed tool call, as the host bridge asks for it (`bridgeListener.ts`). */
    agentToolAnswer(name: string, args: unknown, id: string): Promise<{ ok: boolean; summary: string; data?: unknown }>;
}

const clone = <T>(value: T): T => structuredClone(value);

export function installE2EBridge(): void {
    if (typeof window === 'undefined' || !navigator.webdriver) return;
    const fixtures = { denseEdit: buildDenseEdit, firstLight: buildFirstLight, hundredTracks: buildHundredTracks, paperSketch: buildPaperSketchForCore, pathological: buildPathological };
    const bridge: E2EBridge = {
        setFixture(name) {
            useArrangementStore.getState().setArrangement(fixtures[name]());
        },
        snapshot: () => clone(useArrangementStore.getState().arrangement),
        verbLog: () => {
            const history = useHistoryStore.getState();
            return clone(history.entries.slice(0, history.cursor).flatMap((entry) => entry.verbs));
        },
        history: () => {
            const history = useHistoryStore.getState();
            return { cursor: history.cursor, entries: history.entries.length, scopes: history.entries.map((entry) => entry.scope) };
        },
        selection: () => clone(useEditingContextStore.getState().viewports.arrangement.selection),
        graphSnapshot: () => {
            const graph = useGraphStore.getState();
            return clone({ nodes: [...graph.nodes.values()], connections: [...graph.connections.values()] });
        },
        addGraphNode: (label) => useGraphStore.getState().addNode('effect', { x: 120, y: 120 }, null, { name: label }),
        pluginFault: (pluginName, kind, repeats = 1) => {
            for (let index = 0; index < repeats; index += 1) {
                reportPluginFault({ nodeId: `e2e-${pluginName}`, pluginName, kind, corr: 4242 });
            }
        },
        // The agent's code loads on demand, as it does for a player: not with the first paint.
        setAgentScript: async (script) => {
            const { MockAgentBackend, setAgentBackend } = await import('../ai');
            setAgentBackend(new MockAgentBackend({ script }));
        },
        sendAgent: async (prompt) => {
            const [{ getAgentBackend }, { useAgentSessionStore }] = await Promise.all([import('../ai'), import('../store/agentSessionStore')]);
            return useAgentSessionStore.getState().send(getAgentBackend(), { prompt });
        },
        agentSession: async () => {
            const { useAgentSessionStore } = await import('../store/agentSessionStore');
            const session = useAgentSessionStore.getState();
            return clone({ messages: session.messages, phase: session.phase });
        },
        agentToolAnswer: async (name, args, id) => {
            const { coreBinding, runCoreTool } = await import('../ai/coreTools');
            const binding = coreBinding();
            if (!binding) throw new Error('no core in this page');
            const result = await runCoreTool({ name, args } as AgentToolCall, 'bridge', binding, Date.now(), id);
            return clone({ ok: result.ok, summary: result.summary, data: result.data });
        },
    };
    (window as unknown as { __openjammerE2E: E2EBridge }).__openjammerE2E = bridge;
}
