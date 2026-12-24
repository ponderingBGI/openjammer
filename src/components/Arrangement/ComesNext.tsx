import { useState } from 'react';
import { tickToSeconds } from '../../song/time';
import { songClock, useArrangementStore } from '../../store/arrangementStore';
import './ComesNext.css';

/** Over the name of the part that comes next: it fills until the song is there. */
export function ComesNext({ startTick }: { startTick: number }) {
    const at = useArrangementStore(({ comesNext }) => (comesNext?.toTick === startTick ? comesNext.atTick : null));
    return at === null ? null : <Filling key={at} until={at} className="arrangement-comes-next" />;
}

/** Under a track's name: its colour comes over the whole head until the track comes in or plays something else, or leaves it until the track goes out. */
export function ComesIn({ trackId }: { trackId: string }) {
    const waits = useArrangementStore(({ comesIn }) => comesIn.find(({ tracks }) => tracks[trackId] !== undefined));
    if (!waits) return null;
    const { atTick, tracks } = waits;
    return <Filling key={`${atTick} ${tracks[trackId]}`} until={atTick} className={`arrangement-comes-in${tracks[trackId] ? '' : ' is-going'}`} />;
}

function Filling({ until, className }: { until: number; className: string }) {
    const [seconds] = useState(() => {
        const { arrangement, currentTick } = useArrangementStore.getState();
        if (!arrangement) return 0;
        const song = { ...arrangement, ...songClock() };
        return Math.max(0, tickToSeconds(song, until) - tickToSeconds(song, currentTick()));
    });
    return <span className={className} aria-hidden="true" style={{ animationDuration: `${seconds}s` }} />;
}
