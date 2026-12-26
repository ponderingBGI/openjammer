/**
 * Everything that was played, in a line under the steps of the project: each
 * take a small picture of its notes or its wave, oldest first. What is not in
 * the song is drawn as open as it is wet in its lane. A press has it back
 * there, at the playhead, to be heard with Play and kept or dropped again.
 */

import { memo, useLayoutEffect, useRef, useState } from 'react';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { usePlayed, type Played } from '../../song/played';
import { useUiViewStore } from '../../store/uiViewStore';
import './PlayedLine.css';

const HEIGHT = 30;
/** As wide as it is long, but nothing too small to press nor longer than its picture says. */
const widthOf = ({ ms, notes, sound }: Played): number => (!sound && notes.length < 3 ? 22 : Math.round(Math.min(168, 34 + Math.sqrt(ms / 1000) * 17)));
/** The time is said again after so long. */
const PAUSE_MS = 5 * 60_000;

const time = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' });
const said = (at: number) => (new Date(at).toDateString() === new Date().toDateString() ? time : day).format(at);
const long = (ms: number) => (ms < 60_000 ? `${Math.max(1, Math.round(ms / 1000))} s` : `${Math.floor(ms / 60_000)} min ${Math.round((ms % 60_000) / 1000)} s`);

const Picture = memo(function Picture({ take, width }: { take: Played; width: number }) {
    const inner = width - 8;
    if (take.sound) {
        const { peaks } = take.sound;
        const most = Math.max(0.05, ...peaks);
        const count = Math.min(peaks.length, Math.floor(inner / 3));
        return (
            <svg width={inner} height={HEIGHT - 8} aria-hidden="true">
                {Array.from({ length: count }, (_, i) => {
                    const tall = Math.max(1, (Math.max(...peaks.slice(Math.floor((i * peaks.length) / count), Math.floor(((i + 1) * peaks.length) / count))) / most) * (HEIGHT - 8));
                    return <rect key={i} x={(i * inner) / count} y={(HEIGHT - 8 - tall) / 2} width={2} height={tall} />;
                })}
            </svg>
        );
    }
    const [low, high] = [Math.min(...take.notes.map(({ pitch }) => pitch)), Math.max(...take.notes.map(({ pitch }) => pitch))];
    const end = Math.max(1, ...take.notes.map(({ tick, durTick }) => tick + durTick));
    const row = (HEIGHT - 11) / Math.max(6, high - low);
    return (
        <svg width={inner} height={HEIGHT - 8} aria-hidden="true">
            {take.notes.map(({ tick, durTick, pitch }, i) => (
                <rect key={i} x={(tick / end) * inner} y={(HEIGHT - 11) / 2 + ((high + low) / 2 - pitch) * row} width={Math.max(2, (durTick / end) * inner)} height={3} />
            ))}
        </svg>
    );
});

export function PlayedLine() {
    const takes = usePlayed((state) => state.takes);
    const bring = usePlayed((state) => state.bring);
    const line = useRef<HTMLDivElement>(null);
    const [gone, setGone] = useState<Played | null>(null);

    // The latest is in sight.
    useLayoutEffect(() => { if (line.current) line.current.scrollLeft = line.current.scrollWidth; }, [takes.length]);

    if (!takes.length) return null;
    const back = async (take: Played) => {
        const there = await bring(take);
        setGone(there ? null : take);
        if (there) useUiViewStore.getState().setDockOpen(true);
    };
    return (
        <div ref={line} className="oj-played" role="group" aria-label="Everything you played" onWheel={(event) => { event.currentTarget.scrollLeft += event.deltaX || event.deltaY; }}>
            {takes.map((take, i) => {
                const width = widthOf(take);
                const before = takes[i - 1];
                const words = `${take.name}, ${said(take.at)}, ${long(take.ms)}`;
                return (
                    <Hint key={`${take.at} ${take.on}`} {...HINTS.played} hint={gone === take ? 'Its sound is gone' : `${take.name}, ${long(take.ms)}`}>
                        <button type="button" className={`oj-played__take${take.kept ? ' is-kept' : ''}`} style={{ width }} aria-label={`Get back ${words}`} onClick={() => void back(take)}>
                            {(!before || take.at - before.at > PAUSE_MS) && <span className="oj-played__time">{said(take.at)}</span>}
                            <Picture take={take} width={width} />
                        </button>
                    </Hint>
                );
            })}
        </div>
    );
}
