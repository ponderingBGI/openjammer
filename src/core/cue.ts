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
import type { CoreSession } from './CoreSession';
import { EARS, kindOf, outForEars } from './passes';
import type { CoreModel } from './projection';
import { splitRef, type CoreDoc } from './protocol';

export const CUE_KIND = 'audio.cue';

/** The headphones of the patch. */
export const phonesIn = ({ nodes }: CoreDoc) => [...nodes].find(([, { kind }]) => kind === CUE_KIND)?.[0];

/** The lines that send the sound of `card` to the headphones, in place of what they hear, or take it off again; the cable of a song stays. Null when nothing is to do, or either is not there. */
export function cueLines(model: CoreModel, card: string): string[] | null {
    const [out, phones] = [outForEars(kindOf(model, card)), phonesIn(model.patch)];
    if (!out || phones === undefined) return null;
    const [from, input] = [`${card}.${out}`, `${phones}.audio`];
    const now = model.patch.wires.get(input);
    if (now === from && out === EARS) return null;
    return [...(now ? [`unwire ${input}`] : []), ...(now === from ? [] : [`wire ${from} -> ${input}`])];
}

/** The song the headphones are on. */
function songIn({ patch }: CoreSession): string | undefined {
    const from = patch.wires.get(`${phonesIn(patch)}.audio`);
    const [node, out] = from ? splitRef(from) : [];
    return out === EARS ? node : undefined;
}

/** Listen to a song no more. */
async function letGo(session: CoreSession, song: string): Promise<void> {
    const ref = `${song}.listening`;
    if ((await session.watch(ref)).lines.some(({ rest }) => rest === `${ref} 1`)) await session.fire(`${song}.listen`);
}

/** Hear `card` in the headphones, or no more, as one step of undo. The first time they come beside it, joined, and the card stays the chosen one. */
export async function cue(binding: Pick<CoreGraphBinding, 'applyEdit' | 'addWanted' | 'session'>, card: GraphNode): Promise<void> {
    const { session } = binding;
    const before = songIn(session);
    let there = true;
    await binding.applyEdit((model) => {
        there = phonesIn(model.patch) !== undefined;
        return cueLines(model, card.id);
    }, 'Headphones');
    if (!there) {
        if (!(await binding.addWanted(CUE_KIND, { node: card, selectedIds: [card.id], targetKinds: ['node'] }))) return;
        useGraphStore.setState({ selectedNodeIds: new Set([card.id]), selectedConnectionIds: new Set() });
    }
    const now = songIn(session);
    if (before && before !== now && session.patch.nodes.has(before)) await letGo(session, before);
    if (now === card.id) await session.fire(`${now}.listen`);
}
