import { buildDenseEdit, buildFirstLight, buildHundredTracks, buildPathological } from '../song/fixtures';
import type { Arrangement } from '../song/types';
import { useArrangementStore } from '../store/arrangementStore';
import { useHistoryStore, type EditVerb } from '../store/historyStore';
import { useGraphStore } from '../store/graphStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useAccount } from '../ai/ask/account';
import { runAskTool, type ToolAnswer } from '../ai/ask/runTool';
import type { Conversation } from '../ai/ask/talk';
import { _talkWith, useAskStore } from '../store/askStore';
import { useCollabStore } from '../store/collabStore';
import { reportPluginFault, type PluginFaultKind } from '../store/pluginFaultStore';
import { useAudioStore } from '../store/audioStore';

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
    /** Ask the assistant, with a model that makes these calls and then says this. Resolves once it is done, to what its slip says. */
    ask(asked: ScriptedAsk): Promise<string>;
    /** What an agent hears back for one call of a tool. */
    agentTool(name: string, args: unknown): Promise<ToolAnswer>;
    /** The page's side of the door for outside agents (`src/ai/door.ts`): start it, answer its question, read its state. */
    door(): Promise<typeof import('../ai/door')>;
    noteEvents(): Array<{ type: 'on' | 'off'; keyboardId: string; row: number; keyIndex: number }>;
    resetNoteEvents(): void;
}

export interface ScriptedAsk {
    words: string;
    calls: Array<{ name: string; args: Record<string, unknown> }>;
    says: string;
}

/** A model that makes its calls one a turn, whatever they answer, and then says its line. */
function scripted(calls: ScriptedAsk['calls'], says: string): Conversation {
    let turn = 0;
    return {
        say: () => {},
        answer: () => {},
        next: async () => {
            const call = calls[turn++];
            return call ? { text: '', calls: [{ id: `call-${turn}`, ...call }] } : { text: says, calls: [] };
        },
    };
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
        ask: async ({ words, calls, says }) => {
            _talkWith(async () => scripted(calls, says));
            useAccount.setState({ account: { service: 'own', url: 'http://script.test', key: '', model: 'script' } });
            const id = await useAskStore.getState().ask({ words });
            return new Promise((resolve) => {
                const look = () => {
                    const ask = useAskStore.getState().asks.find((one) => one.id === id);
                    if (ask?.phase === 'working') return;
                    off();
                    resolve(ask?.text ?? '');
                };
                const off = useAskStore.subscribe(look);
                look();
            });
        },
        agentTool: async (name, args) => clone(await runAskTool(name, args)),
        door: () => import('../ai/door'),
        noteEvents: () => clone(noteEvents),
        resetNoteEvents: () => { noteEvents.length = 0; },
    };
    (window as unknown as { __openjammerE2E: E2EBridge }).__openjammerE2E = bridge;
}
