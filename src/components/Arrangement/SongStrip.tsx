import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { timebase } from '../../song/time';
import type { Arrangement } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { asCloseAs, useEditingContextStore } from '../../store/editingContextStore';
import { ownPointerGesture } from './pointerGestureLifetime';
import { trackTint } from './trackTint';
import type { TimeView } from './useTimelineView';
import { usePlayheadTransform } from './usePlayheadTransform';

/** As near to an end of the frame the hand pulls that end, and not the whole. */
const END_PX = 7;
/** The frame is never narrower: a hand has to find it. */
const LEAST_PX = 16;
/** A song of fewer tracks has rows as low as one of these many. */
const LEAST_ROWS = 4;

/** The clips of a track, as one shape: a tick wide and a track high is one by one. */
function clipsOf(track: Arrangement['tracks'][number], row: number, least: number): string {
    return track.clips.map((clip) => `M${clip.startTick} ${row + 0.15}h${Math.max(least, clip.lengthTick)}v.7h${-Math.max(least, clip.lengthTick)}z`).join('');
}

/**
 * The whole song at the foot of the timeline, where a scrollbar would be: thin,
 * and taller under the hand. A frame stands round what the timeline shows. It is
 * pulled along, its ends are pulled for more or less of the song, and a press
 * beside it goes there. It is there while some of the song is out of sight.
 */
export const SongStrip = memo(function SongStrip({ arrangement, lengthTicks, field, left, hasClips, goTo, showNow }: {
    arrangement: Arrangement;
    lengthTicks: number;
    /** How wide it is, as wide as what it is about, and where that begins. */
    field: number;
    left: number;
    /** There is something to show, where some of the song is out of sight. */
    hasClips: boolean;
    /** Go there and be seen going, or be there with the hand. */
    goTo: (view: TimeView) => void;
    showNow: (view: TimeView) => void;
}) {
    // It follows the view by itself: what else there is does not render for a step along.
    const view = useEditingContextStore(useShallow(({ viewports: { arrangement: { leftTick, pxPerTick } } }): TimeView => ({ leftTick, pxPerTick })));
    const shown = hasClips && (view.leftTick > 0.5 || (lengthTicks - view.leftTick) * view.pxPerTick > field + 1);
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const playhead = useRef<HTMLSpanElement>(null);
    const [held, setHeld] = useState(false);
    const release = useRef<(() => void) | null>(null);
    useEffect(() => () => release.current?.(), []);
    const scale = field / lengthTicks;
    usePlayheadTransform(playhead, scale, isPlaying);

    const rows = Math.max(LEAST_ROWS, arrangement.tracks.length);
    const clips = useMemo(
        () => arrangement.tracks.map((track, row) => track.clips.length > 0 && <path key={track.id ?? track.ref} d={clipsOf(track, row, lengthTicks / 700)} fill={trackTint(track)} opacity={track.mute ? 0.3 : undefined} />),
        [arrangement.tracks, lengthTicks],
    );

    const from = Math.max(0, view.leftTick);
    const span = field / view.pxPerTick;
    const width = Math.max(LEAST_PX, (Math.min(lengthTicks, from + span) - from) * scale);
    const x = Math.min(field - width, from * scale);

    const take = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const pressed = event.clientX - box.left;
        const zone = Math.min(END_PX, width / 4);
        const end = Math.abs(pressed - x) <= zone ? 'start' : Math.abs(pressed - x - width) <= zone ? 'end' : undefined;
        const beside = !end && (pressed < x || pressed > x + width);
        const within = (tick: number) => Math.max(0, Math.min(Math.max(0, lengthTicks - span), tick));
        /** Pressed beside the frame, it comes to stand round that place, and goes on with the hand from there. */
        const start = beside ? within(pressed / scale - span / 2) : from;
        useEditingContextStore.setState({ followPlayhead: false });
        if (beside) goTo({ leftTick: start, pxPerTick: view.pxPerTick });
        const { ticksPerBar } = timebase(arrangement);
        const until = from + span;
        const move = ({ clientX }: { clientX: number }) => {
            const by = (clientX - event.clientX) / scale;
            if (!by) return;
            if (!end) return showNow({ leftTick: within(start + by), pxPerTick: view.pxPerTick });
            const asked = end === 'end' ? span + by : span - by;
            const pxPerTick = asCloseAs(field / Math.max(1, end === 'end' ? asked : Math.min(asked, until)), ticksPerBar);
            showNow({ pxPerTick, leftTick: end === 'end' ? from : Math.max(0, until - field / pxPerTick) });
        };
        const done = () => { release.current?.(); release.current = null; setHeld(false); };
        release.current = ownPointerGesture(event.pointerId, { move, commit: (last) => { move(last); done(); }, abort: () => { done(); goTo(view); } });
        setHeld(true);
    };

    return (
        <div
            className={`song-strip${shown || held ? ' is-shown' : ''}${held ? ' is-held' : ''}`}
            role="scrollbar" aria-label="Where in the song" aria-orientation="horizontal" aria-controls="arrangement-field"
            aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round((from / Math.max(1, lengthTicks - span)) * 100)} aria-hidden={!shown}
            style={{ left, width: field }}
            onPointerDown={take}
        >
            <svg className="song-strip__clips" viewBox={`0 0 ${lengthTicks} ${rows}`} preserveAspectRatio="none" aria-hidden="true">{clips}</svg>
            <span ref={playhead} className={`song-strip__playhead${isPlaying ? ' is-rolling' : ''}`} />
            <span className="song-strip__frame" style={{ width, transform: `translate3d(${x}px,0,0)` }} />
        </div>
    );
});
