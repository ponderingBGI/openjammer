/**
 * The graph store filled the way the app fills it: a small core patch, on a
 * fake engine or only projected. For tests of cards and gestures.
 *
 * - {@link openPatch} attaches the store to a real `CoreSession` on the
 *   {@link FakeEngine}, so what a hand does goes out as the engine's lines and
 *   comes back as a projection, with its step of undo. Await {@link settled}
 *   after a gesture: the engine answers later, never at once.
 * - {@link showPatch} projects a patch into the store at once, with no engine:
 *   for a card that is only looked at.
 *
 * The kinds are the shipped ones (`fixtures/kinds.json`).
 */

import { act } from '@testing-library/react';
import { useCanvasNavigationStore } from '../../store/canvasNavigationStore';
import { useGraphStore } from '../../store/graphStore';
import { useHistoryStore } from '../../store/historyStore';
import type { GraphNode } from '../../engine/types';
import { attachCoreGraph, type CoreGraphBinding } from '../coreGraph';
import { projectAll } from '../coreGroups';
import { CoreSession } from '../CoreSession';
import { emptyOverlay } from '../projection';
import { docFromLines, type CoreDoc, type Kind } from '../protocol';
import { FakeEngine } from './fakeEngine';
import shipped from './fixtures/kinds.json';

const KINDS = shipped as unknown as Kind[];

export interface OpenPatch {
    engine: FakeEngine;
    session: CoreSession;
    binding: CoreGraphBinding;
}

let open: OpenPatch | null = null;

/** Serve these lines (`node lp audio.filter`, `wire lp.audio -> out.audio`, `layout node lp place x=0 y=0`) and attach the store. */
export async function openPatch(lines: readonly string[] = []): Promise<OpenPatch> {
    closePatch();
    const engine = new FakeEngine(lines.filter((line) => !line.startsWith('layout ')));
    engine.layout = docFromLines(lines.filter((line) => line.startsWith('layout ')).map((line) => line.slice('layout '.length)));
    engine.kinds = KINDS.map((kind) => JSON.stringify(kind));
    const session = new CoreSession({ url: 'ws://127.0.0.1:1', word: 'w', socket: engine.connect, reconnect: false });
    const binding = attachCoreGraph(session);
    open = { engine, session, binding };
    useHistoryStore.getState().clear();
    await session.connect();
    await binding.idle();
    return open;
}

/** Every edit asked for is answered, and the store and the cards show it. */
export async function settled(): Promise<void> {
    await act(async () => void (await open?.binding.idle()));
}

/** Let go of the engine, as the app does when it opens another patch, and leave no history. */
export function closePatch(): void {
    open?.binding.detach();
    open?.session.close();
    open = null;
    clearStore();
}

function clearStore(): void {
    useGraphStore.setState({
        nodes: new Map(), connections: new Map(), connectionsByNode: new Map(), rootNodeIds: [],
        selectedNodeIds: new Set(), selectedConnectionIds: new Set(), version: 0,
    });
    useHistoryStore.getState().clear();
    useCanvasNavigationStore.setState({ currentViewNodeId: null });
}

/** What is inside a kind made of a patch, for {@link showPatch}. */
export interface Inside {
    kind: Kind;
    lines: readonly string[];
}

/** A group to show: a filter inside, its sound handed in and out, and its cutoff as a port. Its node is of the kind `group.1`. */
export const GROUP: Inside = {
    kind: {
        id: 'group.1', dir: null, patch: true,
        in: [{ name: 'audio', flow: 'stream', type: 'audio', inside: ['lp.audio'] }, { name: 'tone', flow: 'value', type: 'number', inside: ['lp.cutoff'] }],
        out: [{ name: 'audio', flow: 'stream', type: 'audio', inside: ['lp.audio'] }],
    },
    lines: ['node lp audio.filter', 'layout node lp place x=100 y=100'],
};

/** Show these lines in the store, with no engine: nothing can be edited. */
export function showPatch(lines: readonly string[], groups: readonly Inside[] = []): void {
    clearStore();
    const layoutOf = (all: readonly string[]): CoreDoc => docFromLines(all.filter((line) => line.startsWith('layout ')).map((line) => line.slice('layout '.length)));
    const patchOf = (all: readonly string[]): CoreDoc => docFromLines(all.filter((line) => !line.startsWith('layout ')));
    const kinds = new Map([...KINDS, ...groups.map((group) => group.kind)].map((kind) => [kind.id, kind]));
    const insides = new Map(groups.map((group) => [group.kind.id, { patch: patchOf(group.lines), layout: layoutOf(group.lines) }]));
    const slice = projectAll({ kinds, patch: patchOf(lines), layout: layoutOf(lines) }, { insides, overlay: () => emptyOverlay(), panels: new Map() });
    useGraphStore.setState({ ...slice, connectionsByNode: useGraphStore.getState()._rebuildConnectionIndex(slice.connections) });
}

/** A node as the store holds it now. */
export function shown(id: string): GraphNode {
    const node = useGraphStore.getState().nodes.get(id);
    if (!node) throw new Error(`the patch shows no node '${id}': it has ${[...useGraphStore.getState().nodes.keys()].join(', ') || 'none'}`);
    return node;
}
