import { formatBarBeat, inMeterAt, tickToBarBeat, type Timebase } from '../../song/time';

/** Where a hand holds the song open: at `at`, with `by` ticks of room, or as many fewer as are folded away. */
export interface Opening {
    at: number;
    by: number;
    /** It was let go. */
    gone?: boolean;
}

/** `2 bars`, `3 beats`, `1.2.0`: how much time that is. */
function lengthInWords(tb: Timebase, ticks: number): string {
    const { bar, beat, tickInBeat } = tickToBarBeat(tb, ticks);
    const [bars, beats] = [bar - 1, beat - 1];
    const count = (many: number, what: string) => `${many} ${what}${many === 1 ? '' : 's'}`;
    if (tickInBeat || (bars && beats)) return `${bars}.${beats}${tickInBeat ? `.${tickInBeat}` : ''}`;
    return bars || !beats ? count(bars, 'bar') : count(beats, 'beat');
}

/**
 * The paper of the song, cut under a hand on the ruler. A gap while there is
 * room in it, and where it folds the one side lies on the other.
 */
export function Seam({ opening: { at, by, gone }, left, pxPerTick, height, timebase, onGone }: {
    opening: Opening;
    left: number;
    pxPerTick: number;
    height: number;
    timebase: Timebase;
    onGone: () => void;
}) {
    const long = lengthInWords(inMeterAt(timebase, at), Math.abs(by));
    return (
        <div
            className={`arrangement-seam${by < 0 ? ' is-fold' : ''}${gone ? ' is-gone' : ''}`}
            role="status"
            aria-label={by ? `${long} ${by < 0 ? 'less from' : 'more at'} ${formatBarBeat(timebase, at + Math.min(0, by))}` : undefined}
            style={{ left: left + (at + Math.min(0, by)) * pxPerTick, width: Math.max(0, by) * pxPerTick, height }}
            onAnimationEnd={() => { if (gone) onGone(); }}
        >
            {by !== 0 && <span>{by < 0 ? '−' : '+'}{long}</span>}
        </div>
    );
}
