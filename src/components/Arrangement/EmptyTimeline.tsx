/**
 * The lane of an instrument that has no track yet. A clip a bar long floats
 * under the pointer; press, and it is there; drag, and it is as long as the
 * drag. That makes the track, and the song if there is none, on the same lane
 * at the same scale.
 */

import { useEffect, useRef, useState } from 'react';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { createClip } from '../../song/ops';
import { laneTrack, type OpenLane } from '../../song/beginSong';
import { useTrackLaneViewStore } from '../../store/trackLaneViewStore';
import { ownPointerGesture, POINTER_DRAG_THRESHOLD_PX } from './pointerGestureLifetime';

/** How soon a second press is one of two. */
const SECOND_PRESS_MS = 400;

/**
 * The second press of two goes into the clip the first one made. Its track may
 * have come up in the lanes since, so that the hand is over another one.
 */
function enterOnSecondPress(first: PointerEvent, trackId: string, clipId: string | undefined): void {
    if (clipId === undefined) return;
    const over = new AbortController();
    const mine = (event: Event) => { event.preventDefault(); event.stopPropagation(); };
    const end = setTimeout(() => over.abort(), SECOND_PRESS_MS);
    const { signal } = over;
    window.addEventListener('pointerdown', (event) => {
        clearTimeout(end);
        if (event.button !== 0 || Math.hypot(event.clientX - first.clientX, event.clientY - first.clientY) > POINTER_DRAG_THRESHOLD_PX) return over.abort();
        mine(event);
        for (const type of ['click', 'dblclick']) window.addEventListener(type, mine, { signal, capture: true });
        // Its click and double click come right after the hand lets go.
        window.addEventListener('pointerup', () => setTimeout(() => over.abort(), 50), { signal });
        useTrackLaneViewStore.getState().enterClip(trackId, clipId);
    }, { signal, capture: true, once: true });
}

export function EmptyTimeline({ lane, pxPerTick, ticksPerBar }: { lane?: OpenLane; pxPerTick: number; ticksPerBar: number }) {
    const barWidth = pxPerTick * ticksPerBar;
    const [ghost, setGhost] = useState<{ from: number; to: number } | null>(null);
    /** Lets the drag go, while there is one. */
    const release = useRef<(() => void) | null>(null);
    useEffect(() => () => release.current?.(), []);

    const paper = useRef<HTMLDivElement>(null);

    const barAt = (event: { clientX: number }) => Math.max(0, Math.floor((event.clientX - (paper.current?.getBoundingClientRect().left ?? 0)) / barWidth));
    const span = (from: number, to: number) => ({ from: Math.min(from, to), to: Math.max(from, to) + 1 });

    const commit = (up: PointerEvent, from: number, to: number) => {
        const { mintId } = useArrangementStore.getState();
        const { song, trackId, verbs } = laneTrack(lane, mintId);
        const made = createClip(song, trackId, from * ticksPerBar, (to - from) * ticksPerBar, mintId);
        useArrangementStore.getState().apply([{ kind: 'compound', verbs: [...verbs, ...made.verbs] }]);
        useEditingContextStore.getState().setSelection('arrangement', { clipIds: made.selectedClipIds ?? [] });
        enterOnSecondPress(up, trackId, made.selectedClipIds?.[0]);
    };

    return (
        <div
            className="arrangement-paper"
            data-testid="empty-timeline"
            ref={paper}
            onPointerMove={(event) => { if (!release.current) setGhost(span(barAt(event), barAt(event))); }}
            onPointerLeave={() => { if (!release.current) setGhost(null); }}
            onPointerDown={(event) => {
                if (event.button !== 0 || release.current) return;
                event.stopPropagation();
                const start = barAt(event);
                const end = () => {
                    release.current?.();
                    release.current = null;
                    setGhost(null);
                };
                release.current = ownPointerGesture(event.pointerId, {
                    move: (moved) => setGhost(span(start, barAt(moved))),
                    commit: (up) => {
                        end();
                        const { from, to } = span(start, barAt(up));
                        commit(up, from, to);
                    },
                    abort: end,
                });
                setGhost(span(start, start));
            }}
        >
            {ghost && <div className="arrangement-paper__ghost" aria-hidden="true" style={{ transform: `translateX(${ghost.from * barWidth}px)`, width: (ghost.to - ghost.from) * barWidth }} />}
        </div>
    );
}
