/**
 * What is played on its own card, with no keyboard: a drum kit, and a sampler
 * whose sounds are pads. A controller stays with what it plays when it is added
 * and when it is chosen (`keyboardInHand.ts`).
 */

import { padsOf, zonesOf, type Zone } from './coreSampler';
import { KEYS_KIND } from './keysModes';
import { PLAYED_BY_HAND } from './liveFaces';
import type { CoreDoc, CoreNode } from './protocol';

/** What is written on a sampler's card, as its zones and the pads among them. */
export function padsIn(sets: ReadonlyMap<string, string>): { zones: Zone[]; pads: Zone[] } {
    const zones = zonesOf(Object.fromEntries([...sets].map(([port, value]) => [port, value.startsWith('blob:') ? value : Number(value)])));
    return { zones, pads: padsOf(zones, Number(sets.get('pedal'))) };
}

export const playedByHand = ({ kind, sets }: CoreNode): boolean => PLAYED_BY_HAND.has(kind) || (kind === 'audio.sampler' && padsIn(sets).pads.length > 0);

/**
 * Whether the card `id` is hit rather than played, and so leaves `player` to
 * what that plays: a controller, whose keys go on with the tune while a hand is
 * on the drums. The keys of the computer hit whatever is in hand
 * (`keysOnDrums.ts`).
 */
export const leavesKeys = ({ nodes }: CoreDoc, id: string, player: string | undefined): boolean =>
    playedByHand(nodes.get(id)!) && (player === undefined || nodes.get(player)?.kind !== KEYS_KIND);
