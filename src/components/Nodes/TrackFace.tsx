/**
 * The card of a track of sound: all its clips as one wave, on the colour the
 * track has in the timeline, with the playhead running through. A press or a
 * drag on it moves the song there.
 */

import { useContext, useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { WaveformCanvas } from '@openjammer/oj-ui';
import { SightContext, whileSeen } from '../../core/inSight';
import { meterAt, timebase } from '../../song/time';
import { reach, trackPeaks } from '../../song/trackPeaks';
import type { Arrangement, ArrangementTrack } from '../../song/types';
import { useArrangementStore } from '../../store/arrangementStore';
import { songId } from '../../core/coreSongNotes';
import { registerTimelineFrameWriter } from '../Arrangement/sharedAnimationFrame';
import { trackTint } from '../Arrangement/trackTint';
import './TrackFace.css';

const WIDTH = 216;
const HEIGHT = 44;

export function TrackFace({ id, sockets }: { id: string; sockets: ReactNode }) {
    const arrangement = useArrangementStore((state) => state.arrangement);
    const track = arrangement?.tracks.find((one) => songId(one.id ?? one.ref) === id);
    return (
        <div className="track-face" style={track && ({ '--track-tint': trackTint(track) } as React.CSSProperties)}>
            {arrangement && track?.clips.length ? <Wave arrangement={arrangement} track={track} /> : <span className="track-face__wave" style={{ width: WIDTH, height: HEIGHT }} />}
            {sockets}
        </div>
    );
}

function Wave({ arrangement, track }: { arrangement: Arrangement; track: ArrangementTrack }) {
    const isPlaying = useArrangementStore((state) => state.isPlaying);
    const playheadTick = useArrangementStore((state) => state.playheadTick);
    const head = useRef<HTMLSpanElement>(null);
    const sight = useContext(SightContext);
    const { sources, tempoBpm, tempos, ppq } = arrangement;
    const peaks = useMemo(() => trackPeaks({ sources, tempoBpm, tempos, ppq }, track, WIDTH), [sources, tempoBpm, tempos, ppq, track]);
    const { start, end } = reach(track);
    const heard = !track.mute && (track.solo || !arrangement.tracks.some((other) => other.solo));

    useEffect(() => {
        const put = () => {
            const at = (useArrangementStore.getState().currentTick() - start) / (end - start);
            if (!head.current) return;
            head.current.style.transform = `translateX(${(at * WIDTH).toFixed(2)}px)`;
            head.current.hidden = at < 0 || at > 1;
        };
        if (isPlaying) return whileSeen(sight, () => registerTimelineFrameWriter(put));
        put();
        return undefined;
    }, [isPlaying, playheadTick, start, end, sight]);

    const seek = (tick: number) => useArrangementStore.getState().seek(Math.round(Math.min(end, Math.max(start, tick))));
    const seekTo = (event: ReactPointerEvent<HTMLDivElement>) => {
        const box = event.currentTarget.getBoundingClientRect();
        seek(start + ((event.clientX - box.left) / box.width) * (end - start));
    };
    const press = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (event.button !== 0) return;
        event.stopPropagation();
        event.currentTarget.setPointerCapture?.(event.pointerId);
        seekTo(event);
    };
    const step = (event: KeyboardEvent) => {
        const way = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!way) return;
        event.preventDefault();
        event.stopPropagation();
        const at = useArrangementStore.getState().currentTick();
        seek(at + way * meterAt(timebase(arrangement), at).ticksPerBeat);
    };

    return (
        <div
            className="track-face__wave"
            data-heard={heard}
            style={{ width: WIDTH, height: HEIGHT }}
            role="slider"
            tabIndex={0}
            aria-label={`${track.name ?? 'Track'}: where the song is`}
            aria-valuemin={start}
            aria-valuemax={end}
            aria-valuenow={Math.min(end, Math.max(start, playheadTick))}
            onPointerDown={press}
            onPointerMove={(event) => { if (event.currentTarget.hasPointerCapture?.(event.pointerId)) seekTo(event); }}
            onMouseDown={(event) => event.stopPropagation()}
            onKeyDown={step}
        >
            <WaveformCanvas peaks={peaks} width={WIDTH} height={HEIGHT} label={`${track.name ?? 'Track'}, its sound`} />
            <span ref={head} className="track-face__head" />
        </div>
    );
}
