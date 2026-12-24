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
import { instrumentName } from './coreInstruments';
import { CORE_KIND_KEY } from './nodeKeys';
import { chosenName } from './projection';
import type { Choice } from './recorded';
import { splitRef } from './protocol';

/** Each instrument on the canvas that a track's notes go to, with the track's node. */
const led = (): Array<{ track: string; instrument: string }> =>
    [...useCoreRuntime.getState().binding?.session.patch.wires ?? []].flatMap(([to, from]) => (from.endsWith('.notes') ? [{ track: splitRef(from)[0], instrument: splitRef(to)[0] }] : []));

const tracks = () => (useArrangementStore.getState().arrangement?.tracks ?? []).map((track) => ({ id: track.id ?? track.ref, node: songId(track.id ?? track.ref), name: track.name }));

/** The one track that plays an instrument, if it is called the same. */
export function playerOf(node: GraphNode) {
    const players = led().filter(({ instrument }) => instrument === node.id);
    return players.length === 1 ? tracks().find((track) => track.node === players[0]!.track && track.name === nodeName(node)) : undefined;
}

/** `as`: what the card plays from then on, in the same step. */
async function call({ card, track }: { card?: string; track?: string }, name: string, as?: Choice): Promise<void> {
    const binding = useCoreRuntime.getState().binding;
    const edit = card && binding ? await binding.rename(card, name, !track, as) : undefined;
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
 * Have the instrument `nodeId` be another: a kind, and what is set on it. Its
 * place and its cables stay. A card that is called like what it plays goes on
 * being called so, and with it the one track that plays it. One step of undo;
 * resolves once it does.
 */
export async function playInstrument(nodeId: string, choice: Choice): Promise<void> {
    const node = useGraphStore.getState().nodes.get(nodeId);
    const binding = useCoreRuntime.getState().binding;
    if (!node || !binding) return;
    const { family } = node.data as { family?: number };
    const kind = String(node.data[CORE_KIND_KEY]);
    const player = playerOf(node);
    const { kinds } = binding.session;
    // One that has no name is called by what it plays anyway, unless its id reads as one.
    const { local } = splitStoreId(nodeId);
    const named = node.named || [kind, choice.kind].some((one) => chosenName(kinds, kinds.get(one), local));
    if (nodeName(node) === instrumentName(kind, family) && (named || player)) await call({ card: nodeId, track: player?.id }, choice.name, choice);
    else await binding.become(nodeId, choice);
}
