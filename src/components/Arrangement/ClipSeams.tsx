import type { CSSProperties } from 'react';
import { roundsOf } from '../../song/rounds';
import type { ArrangementClip } from '../../song/types';

/** Rounds narrower than this are not told apart. */
const LEAST_ROUND_PX = 7;

/** Where a clip begins again: its rounds hang together like tickets on a strip, and those after the first are paler. */
export function ClipSeams({ clip, pxPerTick, pulling = false }: { clip: ArrangementClip; pxPerTick: number; pulling?: boolean }) {
    if (!clip.round) return null;
    const rounds = roundsOf(clip);
    const at = (tick: number) => (tick - clip.startTick) * pxPerTick;
    const newest = rounds.at(-1)!;
    return (
        <span className="clip-seams" aria-hidden="true" style={{ '--first': `${at(rounds[0]!.to)}px`, '--round': `${clip.round * pxPerTick}px` } as CSSProperties}>
            <i className="clip-seams__again" />
            {clip.round * pxPerTick >= LEAST_ROUND_PX && <i className="clip-seams__line" />}
            {pulling && rounds.length > 1 && <i key={rounds.length} className="clip-seams__newest" style={{ left: at(newest.origin) }} />}
        </span>
    );
}
