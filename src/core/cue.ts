/**
 * Hearing a card in the headphones before the room does: the next song, a loop
 * that is not in yet. What goes there is taken right behind the card, before
 * any fader, so a song that is still turned down is heard too.
 *
 * A song's card has an output of its own for this (`ears`): it is listened to
 * in time with what the room hears, while the one for the room stands at its
 * cue. When that comes in, the headphones let go of it.
 */

import type { GraphNode } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import type { CoreGraphBinding } from './coreGraph';
import { CORE_KIND_KEY } from './nodeKeys';
import { EARS, kindOf, outForEars } from './passes';
import type { CoreModel } from './projection';
import { splitRef, type CoreDoc } from './protocol';

export const CUE_KIND = 'audio.cue';
const TALKBACK = 'audio.talkback';

/** The headphones of the patch. */
const phonesIn = ({ nodes }: CoreDoc) => [...nodes].find(([, { kind }]) => kind === CUE_KIND)?.[0];

/** Where the headphones take what is listened to: under the voice of the assistant, where that speaks in them (`audio.talkback`). */
function listenedAt(patch: CoreDoc, card: string): string | undefined {
    const { nodes, wires } = patch;
    const phones = phonesIn(patch);
    if (phones === undefined) return undefined;
    const heard = wires.get(`${phones}.audio`);
    const from = heard && splitRef(heard)[0];
    return from && from !== card && nodes.get(from)?.kind === TALKBACK ? `${from}.mix` : `${phones}.audio`;
}

let seen: { nodes: ReadonlyMap<string, GraphNode>; there: boolean } | null = null;
/** Whether there are headphones among these cards. Every song's card asks at every change, so it is looked up once. */
export function hasPhones(nodes: ReadonlyMap<string, GraphNode>): boolean {
    if (seen?.nodes !== nodes) seen = { nodes, there: [...nodes.values()].some(({ parentId, data }) => !parentId && (data as Record<string, unknown>)[CORE_KIND_KEY] === CUE_KIND) };
    return seen.there;
}

/** The lines that send the sound of `card` to the headphones, in place of what they hear, or take it off again; the cable of a song stays. Null when nothing is to do, or either is not there. */
export function cueLines(model: CoreModel, card: string): string[] | null {
    const [out, input] = [outForEars(kindOf(model, card)), listenedAt(model.patch, card)];
    if (!out || input === undefined) return null;
    const from = `${card}.${out}`;
    const now = model.patch.wires.get(input);
    if (now === from && out === EARS) return null;
    return [...(now ? [`unwire ${input}`] : []), ...(now === from ? [] : [`wire ${from} -> ${input}`])];
}

/** Hear `card` in the headphones, or no more, as one step of undo. The first time they come beside it, joined, and the card stays the chosen one. */
export async function cue(binding: Pick<CoreGraphBinding, 'applyEdit' | 'addWanted' | 'session'>, card: GraphNode): Promise<void> {
    const { session } = binding;
    let there = true;
    await binding.applyEdit((model) => {
        there = phonesIn(model.patch) !== undefined;
        return cueLines(model, card.id);
    }, 'Headphones');
    if (!there) {
        if (!(await binding.addWanted(CUE_KIND, { node: card, selectedIds: [card.id], targetKinds: ['node'] }))) return;
        useGraphStore.setState({ selectedNodeIds: new Set([card.id]), selectedConnectionIds: new Set() });
    }
    // One that no headphones take any more stops by itself.
    if (session.patch.nodes.get(card.id)?.kind !== TALKBACK && session.patch.wires.get(listenedAt(session.patch, card.id) ?? '') === `${card.id}.${EARS}`) await session.fire(`${card.id}.listen`);
}
