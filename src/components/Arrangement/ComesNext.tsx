import { useState } from 'react';
import { tickToSeconds } from '../../song/time';
import { songClock, useArrangementStore } from '../../store/arrangementStore';
import './ComesNext.css';

/** Over the name of the part that comes next: it fills until the song is there. */
export function ComesNext({ startTick }: { startTick: number }) {
    const at = useArrangementStore(({ comesNext }) => (comesNext?.toTick === startTick ? comesNext.atTick : null));
    return at === null ? null : <Filling key={at} until={at} />;
}

/** Over a track's M: it fills until the track comes in or goes out. */
export function ComesIn({ trackId }: { trackId: string }) {
    const at = useArrangementStore(({ comesIn }) => (comesIn?.tracks[trackId] === undefined ? null : comesIn.atTick));
    return at === null ? null : <Filling key={at} until={at} />;
}

function Filling({ until }: { until: number }) {
    const [seconds] = useState(() => {
        const { arrangement, currentTick } = useArrangementStore.getState();
        return arrangement ? Math.max(0, tickToSeconds({ ...arrangement, ...songClock() }, until - currentTick())) : 0;
    });
    return <span className="arrangement-comes-next" aria-hidden="true" style={{ animationDuration: `${seconds}s` }} />;
}
