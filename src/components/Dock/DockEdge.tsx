/**
 * The dock's edge: the one thing that opens, sizes and closes it. Shut, it is a
 * strip at the bottom of the window with the whole song drawn small in it, and
 * the playhead running through; pull it up, or press it. Open, it is the line
 * on top of the dock.
 */

import { useEffect, useRef } from 'react';
import { useArrangementStore } from '../../store/arrangementStore';
import { useUiViewStore } from '../../store/uiViewStore';
import { arrangementLengthTicks } from '../../song/time';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';
import { trackTint } from '../Arrangement/trackTint';
import { Hint } from '@openjammer/oj-ui';
import { HINTS } from '../../hints';
import { holdDock, peekDock, useFollowsDock } from './dockMotion';
import './Dock.css';

/** Moved less than this, a press is a press. */
const SLOP = 4;

function SmallSong() {
    const arrangement = useArrangementStore((state) => state.arrangement);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const playheadTick = useArrangementStore((state) => state.playheadTick);
    const headRef = useRef<HTMLSpanElement>(null);
    const length = arrangement ? Math.max(1, arrangementLengthTicks(arrangement)) : 1;
    useEffect(() => {
        const put = () => {
            const at = Math.min(1, useArrangementStore.getState().currentTick() / length);
            if (headRef.current) headRef.current.style.left = `${(at * 100).toFixed(3)}%`;
        };
        if (isPlaying) return registerTimelineFrameWriter(put);
        put();
        return undefined;
    }, [isPlaying, playheadTick, length]);
    if (!arrangement) return null;
    const rows = Math.max(1, arrangement.tracks.length);
    return (
        <div className="oj-dock-song" aria-hidden="true">
            {arrangement.tracks.flatMap((track, row) => track.clips.map((clip, index) => (
                <span
                    key={clip.id ?? `${row}:${index}`}
                    className="oj-dock-song__clip"
                    style={{
                        left: `${(clip.startTick / length) * 100}%`,
                        width: `${(clip.lengthTick / length) * 100}%`,
                        top: `${(row / rows) * 100}%`,
                        height: `calc(${100 / rows}% - 1px)`,
                        background: trackTint(track),
                    }}
                />
            )))}
            <span ref={headRef} className="oj-dock-song__head" />
        </div>
    );
}

export function DockEdge() {
    const open = useUiViewStore((state) => state.dockOpen);
    const follow = useFollowsDock<HTMLDivElement>();

    const grab = (event: React.PointerEvent<HTMLButtonElement>) => {
        if (event.button !== 0) return;
        const element = event.currentTarget;
        const startY = event.clientY;
        const hold = holdDock();
        let moved = false;
        // The last moments of the drag, for the speed it is let go with.
        let trail: Array<{ y: number; at: number }> = [{ y: startY, at: event.timeStamp }];
        element.setPointerCapture(event.pointerId);
        const move = (next: PointerEvent) => {
            if (!moved && Math.abs(next.clientY - startY) < SLOP) return;
            moved = true;
            trail = [...trail.filter((point) => next.timeStamp - point.at < 80), { y: next.clientY, at: next.timeStamp }];
            hold.move(hold.from + startY - next.clientY);
        };
        const done = (end: PointerEvent) => {
            element.removeEventListener('pointermove', move);
            element.removeEventListener('pointerup', done);
            element.removeEventListener('pointercancel', done);
            const first = trail.find((point) => end.timeStamp - point.at < 80);
            const seconds = first ? (end.timeStamp - first.at) / 1000 : 0;
            const velocity = moved && first && seconds > 0.004 ? (first.y - end.clientY) / seconds : 0;
            if (moved) hold.release(velocity);
            else {
                hold.release(0);
                useUiViewStore.getState().setDockOpen(!open);
            }
        };
        element.addEventListener('pointermove', move);
        element.addEventListener('pointerup', done);
        element.addEventListener('pointercancel', done);
    };

    return (
        <div ref={follow} className="oj-dock-edge" data-open={open || undefined}>
            <Hint {...HINTS.dock}>
                <button
                    type="button"
                    className="oj-dock-edge__grip"
                    aria-label="Timeline"
                    aria-expanded={open}
                    onPointerDown={grab}
                    onPointerEnter={() => peekDock(true)}
                    onPointerLeave={() => peekDock(false)}
                    // The pointer has answered already; this is Enter and Space.
                    onClick={(event) => { if (event.detail === 0) useUiViewStore.getState().toggleDock(); }}
                >
                    <SmallSong />
                </button>
            </Hint>
        </div>
    );
}
