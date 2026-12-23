/**
 * The timeline before there is a song: ruled paper, and nothing on it to read.
 * A clip a bar long floats under the pointer; press, and it is there; drag, and
 * it is as long as the drag. That starts the song.
 */

import { useRef, useState } from 'react';
import { useArrangementStore } from '../../store/arrangementStore';
import { useEditingContextStore } from '../../store/editingContextStore';
import { createClip } from '../../song/ops';
import { emptySong } from '../../song/emptySong';

const BARS = 16;
const TICKS_PER_BAR = 960 * 4;
const LANE = 72;

export function EmptyTimeline({ width, headerWidth }: { width: number; headerWidth: number }) {
    const field = Math.max(1, width - headerWidth);
    const barWidth = field / BARS;
    const [ghost, setGhost] = useState<{ from: number; to: number } | null>(null);
    const anchor = useRef<number | null>(null);

    const barAt = (event: React.PointerEvent<HTMLElement>) =>
        Math.max(0, Math.min(BARS - 1, Math.floor((event.clientX - event.currentTarget.getBoundingClientRect().left) / barWidth)));

    const commit = (from: number, to: number) => {
        const store = useArrangementStore.getState();
        store.setArrangement(emptySong());
        const song = useArrangementStore.getState().arrangement!;
        const made = createClip(song, song.tracks[0]!.id!, from * TICKS_PER_BAR, (to - from) * TICKS_PER_BAR, store.mintId);
        // Drawn where it was drawn: the song opens at the paper's own scale.
        const editing = useEditingContextStore.getState();
        editing.setViewport('arrangement', { leftTick: 0, pxPerTick: barWidth / TICKS_PER_BAR });
        store.apply(made.verbs);
        editing.setSelection('arrangement', { clipIds: made.selectedClipIds ?? [] });
    };

    return (
        <div className="arrangement-paper">
            <div className="arrangement-paper__ruler" aria-hidden="true" style={{ paddingLeft: headerWidth }}>
                {Array.from({ length: BARS }, (_, bar) => <span key={bar} style={{ width: barWidth }}>{bar + 1}</span>)}
            </div>
            <div
                className="arrangement-paper__field"
                data-testid="empty-timeline"
                style={{ left: headerWidth, backgroundSize: `${barWidth}px 100%, ${barWidth / 4}px 100%, 100% ${LANE}px` }}
                onPointerMove={(event) => {
                    const bar = barAt(event);
                    const start = anchor.current ?? bar;
                    setGhost({ from: Math.min(start, bar), to: Math.max(start, bar) + 1 });
                }}
                onPointerLeave={() => { if (anchor.current === null) setGhost(null); }}
                onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    event.currentTarget.setPointerCapture(event.pointerId);
                    anchor.current = barAt(event);
                    setGhost({ from: anchor.current, to: anchor.current + 1 });
                }}
                onPointerUp={(event) => {
                    if (anchor.current === null) return;
                    const bar = barAt(event);
                    const start = anchor.current;
                    anchor.current = null;
                    setGhost(null);
                    commit(Math.min(start, bar), Math.max(start, bar) + 1);
                }}
                onPointerCancel={() => { anchor.current = null; setGhost(null); }}
            >
                {ghost && <div className="arrangement-paper__ghost" aria-hidden="true" style={{ transform: `translateX(${ghost.from * barWidth}px)`, width: (ghost.to - ghost.from) * barWidth, height: LANE - 8 }} />}
            </div>
        </div>
    );
}
