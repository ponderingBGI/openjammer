/**
 * The keys of the computer on what is hit rather than played: a drum kit, or
 * sounds that are pads. A piano has no use for them there, so each column of
 * letters is one drum, the kick first, on all three rows: two fingers can roll
 * on it. The card shows the letters on its drums (`useStruckBy`).
 */

import { TRACK_KIND } from './backstage';
import { capOf, useKeyCaps } from './keyCaps';
import { ROW_CODES, useCoreKeys, type OnDrums } from './coreKeys';
import { notesReach, only, wiresOut, type Wired } from './passes';
import { padsIn, playedByHand } from './playedByHand';

/** Kick, snare, hi-hat closed and open, clap, the toms from low to high, crash and ride. */
const DRUMS: readonly number[] = [36, 38, 42, 46, 39, 41, 45, 48, 49, 51];

/** What the keyboard `keys` hits, when that is all it plays: with nothing between them but a track, that would make other notes of it. */
export function drumsUnder({ patch }: Pick<Wired, 'patch'>, keys: string): OnDrums | undefined {
    const { on, ends } = notesReach(wiresOut(patch), keys);
    const card = only([...ends]);
    const node = card === undefined ? undefined : patch.nodes.get(card);
    if (!node || !playedByHand(node) || [...on].some((id) => patch.nodes.get(id)?.kind !== TRACK_KIND)) return undefined;
    const transpose = Number(node.sets.get('transpose') ?? 0);
    return { card: card!, keys: node.kind === 'audio.sampler' ? padsIn(node.sets).pads.map(({ root }) => Math.round(root) - transpose) : DRUMS };
}

/** The letter on each drum of `card`, by its key, while the keys of the computer hit it. */
export function useStruckBy(card: string): ReadonlyMap<number, string> | null {
    useKeyCaps();
    const on = useCoreKeys(({ played, drums }) => (played === null ? undefined : drums.get(played)));
    const rows = useCoreKeys(({ played, rows: chosen }) => (played === null ? undefined : chosen.get(played)));
    if (on?.card !== card) return null;
    // The lowest row that sounds: the hand lies on it.
    const row = ROW_CODES[Number((rows || '3').at(-1)) - 1]!;
    return new Map(on.keys.flatMap((key, at) => (row[at] === undefined ? [] : [[key, capOf(row[at])] as const])));
}
