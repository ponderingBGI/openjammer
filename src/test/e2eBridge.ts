import { buildDenseEdit, buildFirstLight, buildHundredTracks, buildPathological } from '../song/fixtures';
import { buildPaperSketchForCore } from '../song/songs/paperSketch';
import type { Arrangement } from '../song/types';
import { useArrangementStore } from '../store/arrangementStore';
import { useCoreLibraryPanel } from '../core/coreLibraryPanel';
import { useFolderStore, type Folder, type Said } from '../store/folderStore';
import { useHistoryStore, type EditVerb } from '../store/historyStore';
import { useGraphStore } from '../store/graphStore';
import { useEditingContextStore } from '../store/editingContextStore';
import { useAccount } from '../ai/ask/account';
import { runAskTool, type ToolAnswer } from '../ai/ask/runTool';
import type { Conversation } from '../ai/ask/talk';
import { _talkWith, useAskStore } from '../store/askStore';

type FixtureName = 'denseEdit' | 'firstLight' | 'hundredTracks' | 'paperSketch' | 'pathological';

interface E2EBridge {
    setFixture(name: FixtureName): void;
    setArrangement(arrangement: Arrangement): void;
    setLibraryFolders(folders: Record<string, Folder>, said?: Record<string, Said>): void;
    openLibrary(): void;
    snapshot(): Arrangement | null;
    verbLog(): EditVerb[];
    history(): { cursor: number; entries: number; scopes: string[] };
    selection(): unknown;
    graphSnapshot(): { nodes: unknown[]; connections: unknown[] };
    /** Ask the assistant, with a model that makes these calls and then says this. Resolves once it is done, to what its slip says. */
    ask(asked: ScriptedAsk): Promise<string>;
    /** What an agent hears back for one call of a tool. */
    agentTool(name: string, args: unknown): Promise<ToolAnswer>;
    /** The page's side of the door for outside agents (`src/ai/door.ts`): start it, answer its question, read its state. */
    door(): Promise<typeof import('../ai/door')>;
}

interface ScriptedAsk {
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

export function installE2EBridge(): void {
    if (typeof window === 'undefined' || !navigator.webdriver) return;
    const fixtures = { denseEdit: buildDenseEdit, firstLight: buildFirstLight, hundredTracks: buildHundredTracks, paperSketch: buildPaperSketchForCore, pathological: buildPathological };
    const bridge: E2EBridge = {
        setFixture(name) {
            useArrangementStore.getState().setArrangement(fixtures[name]());
        },
        setArrangement(arrangement) {
            useArrangementStore.getState().setArrangement(arrangement);
        },
        setLibraryFolders(folders, said) {
            useFolderStore.setState({ folders, ...(said ? { said } : {}) });
        },
        openLibrary() {
            useCoreLibraryPanel.getState().show();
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
    };
    (window as unknown as { __openjammerE2E: E2EBridge }).__openjammerE2E = bridge;
}
