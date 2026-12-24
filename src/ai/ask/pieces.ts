/** What an agent is told of the pieces of an `audio.slicer`, to play them by their keys. */

import { cutsOf } from '../../core/slices';
import type { FoundSong } from '../../core/coreSongs';
import { unquoteText } from '../../core/protocol';

const BANDS = ['low', 'mid', 'high'] as const;
/** What a piece begins with is heard in so many seconds. */
const BEGINS = 0.06;

/** Each piece with its key, when it begins in the sample, and what of the sound is strong as it begins: low for a kick, mid for a snare, high for a hat. */
export function piecesSaid({ seconds, bands }: FoundSong, sets: ReadonlyMap<string, string>): string {
    const number = (port: string, fallback: number) => Number(sets.get(port) ?? fallback);
    const hits = number('even', 0) >= 0.5 ? [] : unquoteText(sets.get('hits') ?? '""').split(' ').filter(Boolean).map(Number);
    const cuts = cutsOf({ start: number('start', 0), end: number('end', 1) }, number('slices', 8), hits, seconds);
    const columns = bands.length / 3;
    const most = [0, 1, 2].map((band) => {
        let loud = 1;
        for (let at = band; at < bands.length; at += 3) loud = Math.max(loud, bands[at]!);
        return loud;
    });
    const strong = (cut: number) => {
        const from = Math.floor(cut * columns);
        const heard = bands.subarray(from * 3, Math.min(columns, from + Math.ceil((BEGINS / seconds) * columns)) * 3);
        const share = most.map((loud, band) => heard.reduce((peak, one, at) => (at % 3 === band ? Math.max(peak, one) : peak), 0) / loud);
        return Math.max(...share) < 0.05 ? 'silent' : BANDS[share.indexOf(Math.max(...share))]!;
    };
    const first = Math.round(number('first', 36));
    return cuts.slice(0, -1).map((cut, piece) => `${first + piece} ${strong(cut)} ${(cut * seconds).toFixed(2)}`).join(', ');
}
