import { buildDenseEdit, buildFirstLight, buildHundredTracks, buildPathological } from '../song/fixtures';
import type { Arrangement } from '../song/types';
import { useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore, type EditVerb } from '../store/historyStore';
import { useGraphStore } from '../store/graphStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { getAgentBackend, MockAgentBackend, setAgentBackend } from '../ai';
import type { AgentEvent, AgentTask } from '../ai';
import { useAgentSessionStore } from '../store/agentSessionStore';
import { useCollabStore } from '../store/collabStore';
import { reportPluginFault, type PluginFaultKind } from '../store/pluginFaultStore';
import { useAudioStore } from '../store/audioStore';
import { coreBinding, runCoreTool } from '../ai/coreTools';
import type { AgentToolCall } from '../ai/types';

type FixtureName = 'denseEdit' | 'firstLight' | 'hundredTracks' | 'pathological';

interface E2EBridge {
    setFixture(name: FixtureName): void;
    snapshot(): Arrangement | null;
    verbLog(): EditVerb[];
    history(): { cursor: number; entries: number; scopes: string[] };
    selection(): unknown;
    graphSnapshot(): { nodes: unknown[]; connections: unknown[] };
    hostCollab(name: string): Promise<string>;
    joinCollab(sessionCode: string, name: string): Promise<void>;
    hostCollabWebRTC(name: string): Promise<string>;
    joinCollabWebRTC(sessionCode: string, name: string): Promise<void>;
    createCollabOffer(): Promise<string>;
    acceptCollabOffer(offer: string): Promise<string>;
    acceptCollabAnswer(answer: string): Promise<void>;
    waitForCollabReady(): Promise<void>;
    addGraphNode(label: string): string;
    pluginFault(pluginName: string, kind: PluginFaultKind, repeats?: number): void;
    setAgentScript(script: AgentEvent[] | ((task: AgentTask) => AgentEvent[])): Promise<void>;
    sendAgent(prompt: string): Promise<void>;
    agentSession(): Promise<{ messages: unknown[]; phase: string }>;
    /** On the core: what the agent hears back for a streamed tool call, as the host bridge asks for it (`bridgeListener.ts`). */
    agentToolAnswer(name: string, args: unknown, id: string): Promise<{ ok: boolean; summary: string; data?: unknown }>;
    /** The page's side of the door for outside agents (`src/ai/door.ts`): start it, answer its question, read its state. */
    door(): Promise<typeof import('../ai/door')>;
    noteEvents(): Array<{ type: 'on' | 'off'; keyboardId: string; row: number; keyIndex: number }>;
    resetNoteEvents(): void;
}

const clone = <T>(value: T): T => structuredClone(value);
const e2eStunUrl = import.meta.env.VITE_OJ_E2E_STUN_URL as string | undefined;
const e2eIceServers: RTCIceServer[] = e2eStunUrl ? [{ urls: e2eStunUrl }] : [];

export function installE2EBridge(): void {
    if (typeof window === 'undefined' || !navigator.webdriver) return;
    const noteEvents: Array<{ type: 'on' | 'off'; keyboardId: string; row: number; keyIndex: number }> = [];
    const audio = useAudioStore.getState();
    const emitKeyboardSignal = audio.emitKeyboardSignal;
    const releaseKeyboardSignal = audio.releaseKeyboardSignal;
    useAudioStore.setState({
        emitKeyboardSignal: (keyboardId, row, keyIndex) => {
            noteEvents.push({ type: 'on', keyboardId, row, keyIndex });
            emitKeyboardSignal(keyboardId, row, keyIndex);
        },
        releaseKeyboardSignal: (keyboardId, row, keyIndex) => {
            noteEvents.push({ type: 'off', keyboardId, row, keyIndex });
            releaseKeyboardSignal(keyboardId, row, keyIndex);
        },
    });
    const fixtures = { denseEdit: buildDenseEdit, firstLight: buildFirstLight, hundredTracks: buildHundredTracks, pathological: buildPathological };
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
        hostCollab: (name) => useCollabStore.getState().hostSession({ name, transport: 'broadcast-channel' }),
        joinCollab: (sessionCode, name) => useCollabStore.getState().joinSession(sessionCode, { name, transport: 'broadcast-channel' }),
        // Use the preview process's loopback STUN responder. This preserves real
        // ICE/DataChannel behavior without depending on public UDP egress or on
        // browser-specific exposure/resolution of private host candidates.
        hostCollabWebRTC: (name) => useCollabStore.getState().hostSession({
            name,
            transport: 'webrtc-manual',
            webrtcOptions: { iceServers: e2eIceServers },
        }),
        joinCollabWebRTC: (sessionCode, name) => useCollabStore.getState().joinSession(sessionCode, {
            name,
            transport: 'webrtc-manual',
            webrtcOptions: { iceServers: e2eIceServers },
        }),
        createCollabOffer: async () => {
            const transport = useCollabStore.getState().webrtcTransport;
            if (!transport) throw new Error('WebRTC collaboration transport is not active');
            return transport.createOffer();
        },
        acceptCollabOffer: async (offer) => {
            const transport = useCollabStore.getState().webrtcTransport;
            if (!transport) throw new Error('WebRTC collaboration transport is not active');
            return transport.acceptOffer(offer);
        },
        acceptCollabAnswer: async (answer) => {
            const transport = useCollabStore.getState().webrtcTransport;
            if (!transport) throw new Error('WebRTC collaboration transport is not active');
            await transport.acceptAnswer(answer);
        },
        waitForCollabReady: async () => {
            const transport = useCollabStore.getState().webrtcTransport;
            if (!transport) throw new Error('WebRTC collaboration transport is not active');
            await transport.waitUntilReady();
        },
        addGraphNode: (label) => useGraphStore.getState().addNode('effect', { x: 120, y: 120 }, null, { name: label }),
        pluginFault: (pluginName, kind, repeats = 1) => {
            for (let index = 0; index < repeats; index += 1) {
                reportPluginFault({ nodeId: `e2e-${pluginName}`, pluginName, kind, corr: 4242 });
            }
        },
        setAgentScript: async (script) => setAgentBackend(new MockAgentBackend({ script })),
        sendAgent: async (prompt) => useAgentSessionStore.getState().send(getAgentBackend(), { prompt }),
        agentSession: async () => {
            const session = useAgentSessionStore.getState();
            return clone({ messages: session.messages, phase: session.phase });
        },
        agentToolAnswer: async (name, args, id) => {
            const binding = coreBinding();
            if (!binding) throw new Error('no core in this page');
            const result = await runCoreTool({ name, args } as AgentToolCall, 'bridge', binding, Date.now(), id);
            return clone({ ok: result.ok, summary: result.summary, data: result.data });
        },
        door: () => import('../ai/door'),
        noteEvents: () => clone(noteEvents),
        resetNoteEvents: () => { noteEvents.length = 0; },
    };
    (window as unknown as { __openjammerE2E: E2EBridge }).__openjammerE2E = bridge;
}
