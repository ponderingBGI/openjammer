/**
 * Hearing a card in the headphones before the room does: the next song, a loop
 * that is not in yet. What goes there is taken right behind the card, before
 * any fader, so a song that is still turned down is heard too.
 */

import type { GraphNode } from '../engine/types';
import { useGraphStore } from '../store/graphStore';
import type { CoreGraphBinding } from './coreGraph';
import { isSound, kindOf } from './passes';
import type { CoreModel } from './projection';

export const CUE_KIND = 'audio.cue';

/** The headphones of the patch. */
const phonesIn = ({ patch }: CoreModel) => [...patch.nodes].find(([, { kind }]) => kind === CUE_KIND)?.[0];

/** The lines that send the sound of `card` to the headphones, in place of what they hear, or take it off again. Null when either is not there. */
export function cueLines(model: CoreModel, card: string): string[] | null {
    const [out, phones] = [kindOf(model, card)?.out.find(isSound), phonesIn(model)];
    if (!out || phones === undefined) return null;
    const [from, input] = [`${card}.${out.name}`, `${phones}.audio`];
    const now = model.patch.wires.get(input);
    return [...(now ? [`unwire ${input}`] : []), ...(now === from ? [] : [`wire ${from} -> ${input}`])];
}

/** Hear `card` in the headphones, or no more, as one step of undo. The first time they come beside it, joined, and the card stays the chosen one. */
export async function cue(binding: Pick<CoreGraphBinding, 'applyEdit' | 'addWanted'>, card: GraphNode): Promise<void> {
    let there = true;
    await binding.applyEdit((model) => {
        there = phonesIn(model) !== undefined;
        return cueLines(model, card.id);
    }, 'Headphones');
    if (there || !(await binding.addWanted(CUE_KIND, { node: card, selectedIds: [card.id], targetKinds: ['node'] }))) return;
    useGraphStore.setState({ selectedNodeIds: new Set([card.id]), selectedConnectionIds: new Set() });
}
