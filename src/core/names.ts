/**
 * What a person calls a card or a track. An instrument and the one track it is
 * played by are one thing under the hand: while they are called the same they
 * are renamed together, as one step of undo. A track of sound is its card.
 */

import { nodeName } from '../engine/registry';
import type { GraphNode } from '../engine/types';
import { useArrangementStore } from '../store/arrangementStore';
import { useGraphStore } from '../store/graphStore';
import { useHistoryStore } from '../store/historyStore';
import { splitStoreId } from './coreGroups';
import { songId } from './coreSongNotes';
import { useCoreRuntime } from './coreRuntime';
import { VOICE_FAMILIES, voiceFamilyOf } from './liveFaces';
import { chosenName } from './projection';
import { splitRef } from './protocol';

/** Each instrument on the canvas that a track's notes go to, with the track's node. */
const led = (): Array<{ track: string; instrument: string }> =>
    [...useCoreRuntime.getState().binding?.session.patch.wires ?? []].flatMap(([to, from]) => (from.endsWith('.notes') ? [{ track: splitRef(from)[0], instrument: splitRef(to)[0] }] : []));

const tracks = () => (useArrangementStore.getState().arrangement?.tracks ?? []).map((track) => ({ id: track.id ?? track.ref, node: songId(track.id ?? track.ref), name: track.name }));

/** The one track that plays an instrument, if it is called the same. */
function playerOf(node: GraphNode) {
    const players = led().filter(({ instrument }) => instrument === node.id);
    return players.length === 1 ? tracks().find((track) => track.node === players[0]!.track && track.name === nodeName(node)) : undefined;
}

/** `sets`: what the card holds from then on, in the same step. */
async function call({ card, track }: { card?: string; track?: string }, name: string, sets?: Readonly<Record<string, number>>): Promise<void> {
    const binding = useCoreRuntime.getState().binding;
    const edit = card && binding ? await binding.rename(card, name, !track, sets) : undefined;
    if (edit && !edit.ok) return;
    if (track) {
        const history = useHistoryStore.getState();
        history.begin('Rename', edit ? 'graph' : 'arrangement');
        if (edit) history.record([{ domain: 'core', verb: { lines: edit.lines } }], [{ domain: 'core', verb: { lines: edit.undo } }]);
        useArrangementStore.getState().apply({ kind: 'setTrackName', trackId: track, name });
        history.commit();
    }
    await binding?.idle();
}

/** Call the card `nodeId` by `name`, or, by none, what it is called by itself. Resolves once it is. */
export async function renameCard(nodeId: string, name: string): Promise<void> {
    const node = useGraphStore.getState().nodes.get(nodeId);
    if (!node || name === nodeName(node)) return;
    const own = tracks().find((track) => track.node === nodeId);
    // A track always has a name.
    if (own) return name ? call({ track: own.id }, name) : undefined;
    await call({ card: nodeId, track: name ? playerOf(node)?.id : undefined }, name);
}

export async function renameTrack(trackId: string, name: string): Promise<void> {
    const track = tracks().find(({ id }) => id === trackId);
    if (!track || !name || name === track.name) return;
    const cards = led().filter((lead) => lead.track === track.node);
    const card = cards.length === 1 ? useGraphStore.getState().nodes.get(cards[0]!.instrument) : undefined;
    await call({ track: trackId, card: card && nodeName(card) === track.name ? card.id : undefined }, name);
}

/**
 * Have the voice `nodeId` play the family `family`. A card that is called like
 * what it plays goes on being called so, and with it the one track that plays
 * it. Resolves once it does.
 */
export async function playVoice(nodeId: string, family: number): Promise<void> {
    const graph = useGraphStore.getState();
    const node = graph.nodes.get(nodeId);
    if (!node) return;
    const label = VOICE_FAMILIES[voiceFamilyOf(Number((node.data as { family?: unknown }).family ?? 0))];
    const player = playerOf(node);
    const kinds = useCoreRuntime.getState().binding?.session.kinds;
    // One that has no name is called by what it plays anyway.
    const named = node.named || (kinds && chosenName(kinds, kinds.get('audio.voice'), splitStoreId(nodeId).local));
    if (nodeName(node) === label && (named || player)) await call({ card: nodeId, track: player?.id }, VOICE_FAMILIES[family]!, { family });
    else graph.updateNodeData(nodeId, { family });
}
